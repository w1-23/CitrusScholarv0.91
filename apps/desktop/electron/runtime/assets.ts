import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";

async function download(url: string, file: string, expectedHash: string, externalSignal?: AbortSignal): Promise<void> {
  const timeout = AbortSignal.timeout(180_000);
  const signal = externalSignal ? AbortSignal.any([externalSignal, timeout]) : timeout;
  const trustedHosts = new Set(["gh-proxy.com", "github.com", "api.github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"]);
  let response: Response | undefined;
  for (let i = 0; i < 4; i++) {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port || !trustedHosts.has(parsed.hostname)) {
      throw new Error("运行时下载使用了未经验证的地址。");
    }
    for (let attempt = 0; ; attempt++) {
      try { response = await fetch(parsed, { signal, redirect: "manual", headers: { Accept: "application/octet-stream", "Cache-Control": "no-cache" } }); break; }
      catch (error) {
        if (signal.aborted || attempt >= 2) throw error;
      }
    }
    if (response.status < 300 || response.status >= 400) break;
    const next = response.headers.get("location");
    await response.body?.cancel();
    if (!next) throw new Error("运行时下载重定向无效。");
    url = new URL(next, parsed).href;
  }
  if (!response?.ok || !response.body) throw new Error(`无法下载运行时（HTTP ${response?.status ?? "未知"}）。`);
  const reader = response.body.getReader();
  const hash = createHash("sha256");
  let size = 0;
  async function* content() {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 100 * 1024 * 1024) throw new Error("运行时下载大小超过安全上限。");
        hash.update(value);
        yield value;
      }
    } finally { await reader.cancel().catch(() => undefined); }
  }
  await pipeline(content(), createWriteStream(file, { flags: "wx", mode: 0o600 }));
  if (hash.digest("hex") !== expectedHash) throw new Error("运行时下载校验失败（SHA-256 不匹配）。");
}

export interface PinnedAsset { sha256: string; assetUrl: string; url: string; }

export async function downloadPinnedAsset(asset: PinnedAsset, destination: string, signal?: AbortSignal): Promise<void> {
  const official = new URL(asset.url);
  if (official.origin !== "https://github.com" || !/^\/(?:astral-sh\/python-build-standalone|mamba-org\/micromamba-releases)\/releases\/download\//.test(official.pathname) || official.search || official.hash) {
    throw new Error("运行时下载使用了未经验证的地址。");
  }
  // The mirror receives only public release asset URLs, never credentials or user data.
  try { await download(`https://gh-proxy.com/${official.href}`, destination, asset.sha256, signal); return; }
  catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "EEXIST") throw error;
    await rm(destination, { force: true });
    signal?.throwIfAborted();
  }
  try { await download(asset.assetUrl, destination, asset.sha256, signal); }
  catch (error) {
    signal?.throwIfAborted();
    if (!(error instanceof TypeError) && !(error instanceof Error && /HTTP (?:403|404|429|5\d\d)/.test(error.message))) throw error;
    await rm(destination, { force: true });
    await download(asset.url, destination, asset.sha256, signal);
  }
}

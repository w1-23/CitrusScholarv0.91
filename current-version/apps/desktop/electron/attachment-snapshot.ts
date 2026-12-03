import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fingerprint, statUnder } from "./artifact-scan.js";

/** Stage an exact, content-addressed copy without following a staged symlink or overwriting another file. */
export function stageAttachment(root: string, source: string, name: string, expected: fs.BigIntStats,
  openRead: (file: string) => number, hashFile: (file: string, expected?: string) => string
): { target: string; sha: string; stat: fs.BigIntStats } {
  const inputs = path.join(root, "inputs");
  try { fs.mkdirSync(inputs, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  if (!statUnder(root, inputs)?.isDirectory()) throw new Error("会话的附件目录无效");
  const temporary = path.join(inputs, `.${crypto.randomUUID()}.tmp`);
  const sourceFd = openRead(source);
  let temporaryCreated = false;
  try {
    const signature = fingerprint(expected);
    if (signature !== fingerprint(fs.fstatSync(sourceFd, { bigint: true }))) throw new Error("附件已被更改，请重试");
    const out = fs.openSync(temporary, "wx", 0o600);
    temporaryCreated = true;
    const digest = crypto.createHash("sha256");
    try {
      const chunk = Buffer.allocUnsafe(256 * 1024);
      let remaining = expected.size;
      while (remaining > 0n) {
        const count = fs.readSync(sourceFd, chunk, 0, Math.min(chunk.length, Number(remaining)), null);
        if (!count) throw new Error("附件已被更改，请重试");
        digest.update(chunk.subarray(0, count));
        for (let offset = 0; offset < count;) offset += fs.writeSync(out, chunk, offset, count - offset);
        remaining -= BigInt(count);
      }
      if (signature !== fingerprint(fs.fstatSync(sourceFd, { bigint: true }))) throw new Error("附件已被更改，请重试");
      if (process.platform !== "win32") fs.fchmodSync(out, 0o400);
    } finally { fs.closeSync(out); }
    const sha = digest.digest("hex");
    const nameDigest = crypto.createHash("sha256").update(name).digest("hex").slice(0, 12);
    const extension = path.extname(name);
    const target = path.join(inputs, `${sha}-${nameDigest}${/^\.[a-z0-9]{1,16}$/i.test(extension) ? extension : ""}`);
    try { fs.linkSync(temporary, target); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    fs.unlinkSync(temporary);
    temporaryCreated = false;
    const stat = statUnder(root, target);
    if (!stat?.isFile() || stat.size !== expected.size || hashFile(target, fingerprint(stat)) !== sha) throw new Error("会话附件副本已被更改");
    return { target, sha, stat };
  } finally {
    fs.closeSync(sourceFd);
    if (temporaryCreated) fs.rmSync(temporary, { force: true });
  }
}

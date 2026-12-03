import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { thinkingOrbit } from "./thinking-orbit.js";
import "./research-process.css";
import { useLocale, type Translate } from "../lib/locale.js";

export type ResearchProcessState = "running" | "paused" | "completed" | "terminated" | "failed";
export type ResearchProcessPhase = "thinking" | "executing" | "organizing";
export type ResearchProcessToolStatus = ResearchProcessState | "pending";
export type ResearchProcessFile = string | { label?: string; path?: string; href?: string };

export interface ResearchProcessTool {
  kind: "tool";
  id: string;
  name: string;
  status: ResearchProcessToolStatus;
  args?: unknown;
  output?: unknown;
  durationMs?: number;
  files?: readonly ResearchProcessFile[];
}

export type ResearchProcessItem = ResearchProcessTool | {
  kind: "phase" | "assistant";
  id: string;
  label?: string;
};

export interface ResearchProcessProps {
  items: readonly ResearchProcessItem[];
  state: ResearchProcessState;
  phase?: ResearchProcessPhase;
  providerReasoning?: string;
}

type Labels = readonly [string, string];
const toolLabels = new Map<string, Labels>(Object.entries({
  knowledge_search: ["检索科研知识库", "Search the research knowledge base"],
  source_read: ["读取原文", "Read source text"],
  web_search: ["联网搜索", "Search the web"],
  web_browse: ["读取网页", "Read a web page"],
  academic_search: ["学术文献检索", "Find academic literature"],
  bash: ["执行命令", "Run command"],
  read: ["读取文件", "Read file"],
  write: ["写入文件", "Write file"],
  edit: ["编辑文件", "Edit file"],
  grep: ["搜索文件", "Search file contents"],
  find: ["查找文件", "Find files"],
  ls: ["列出目录", "List directory"],
}));

const statusLabels: Record<ResearchProcessToolStatus, Labels> = {
  pending: ["待执行", "Pending"],
  running: ["正在执行", "Running"],
  paused: ["等待确认", "Waiting for confirmation"],
  completed: ["已完成", "Completed"],
  terminated: ["已停止", "Stopped"],
  failed: ["执行失败", "Failed"],
};

const phaseLabels: Record<ResearchProcessPhase, Labels> = {
  thinking: ["思考中", "Thinking"],
  executing: ["正在执行", "Running"],
  organizing: ["整理结果", "Preparing the response"],
};

function toolLabel(name: string, t: Translate) {
  const labels = toolLabels.get(name);
  return labels ? t(...labels) : name;
}

function phaseNotice(text: string, t: Translate) {
  if (text === '成果自动收录失败，可在资料库手动同步。') return t(text, 'Results could not be indexed automatically. You can sync them from the library.');
  const retry = /^模型请求重试 (\d+\/\d+)$/.exec(text);
  if (retry) return t(text, `Retrying the model request (${retry[1]})`);
  const blocked = /^Blocked by workspace policy: ([A-Za-z0-9_-]+)$/.exec(text);
  if (blocked) return t(`工作区权限已阻止：${toolLabel(blocked[1], t)}`, `Blocked by workspace permissions: ${toolLabel(blocked[1], t)}`);
  return text;
}

type ProcessRow = { kind: "tools"; tools: ResearchProcessTool[] } | Exclude<ResearchProcessItem, ResearchProcessTool>;

function groupAdjacentTools(items: readonly ResearchProcessItem[]): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const item of items) {
    const previous = rows.at(-1);
    if (item.kind !== "tool") {
      rows.push(item);
    } else if (previous?.kind === "tools" && previous.tools[0].name === item.name) {
      previous.tools.push(item);
    } else {
      rows.push({ kind: "tools", tools: [item] });
    }
  }
  return rows;
}

const previewLimit = 8_000;
const sensitiveField = /(?:^|[-_])(?:authorization|cookie|password|passwd|secret|token|api[-_]?key|credentials?|private[-_]?key)(?:$|[-_])|^(?:apiKey|accessToken|refreshToken|clientSecret|privateKey|sessionToken|authToken|csrfToken|setCookie)$/i;

function previewText(input: string, t: Translate, limit = previewLimit): string {
  const prefix = input.slice(0, limit);
  const hidden = t("[已隐藏]", "[Redacted]");
  const safe = prefix
    .replace(/^([ \t]*(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key)\s*:)[^\r\n]*/gim, `$1 ${hidden}`)
    .replace(/\b(Bearer|Basic)\s+[^\s"',;<>]+/gi, `$1 ${hidden}`)
    .replace(/((?:["']?)(?:authorization|(?:set[-_])?cookie|password|passwd|secret|token|api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret)(?:["']?)\s*[:=]\s*)(?:"(?:[^"\\\n]|\\.)*(?:"|$)|'(?:[^'\\\n]|\\.)*(?:'|$)|[^\s&,;<>}]+)/gi, `$1${hidden}`);
  return input.length > limit ? `${safe}\n${t("…（预览已截断）", "… (preview truncated)")}` : safe;
}

function previewValue(value: unknown, t: Translate): string {
  if (typeof value === "string") return previewText(value, t);
  try {
    const serialized = JSON.stringify(value, (key, entry: unknown) => {
      if (sensitiveField.test(key)) return t("[已隐藏]", "[Redacted]");
      if (typeof entry === "string" && entry.length > previewLimit) return previewText(entry, t);
      return entry;
    }, 2);
    return serialized ? previewText(serialized, t) : t("无法预览此内容", "Preview unavailable");
  } catch {
    return t("无法预览此内容", "Preview unavailable");
  }
}

function formatDuration(t: Translate, language: string, ms?: number): string | undefined {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return undefined;
  const elapsed = (ms < 1_000 ? Math.round(ms) : ms / 1_000).toLocaleString(language, { maximumFractionDigits: 1 });
  return ms < 1_000 ? t(`${elapsed} 毫秒`, `${elapsed} ms`) : t(`${elapsed} 秒`, `${elapsed} s`);
}

function displayedStatus(status: ResearchProcessToolStatus, state: ResearchProcessState): ResearchProcessToolStatus {
  if (status !== "running" && status !== "paused") return status;
  if (state === "running") return status;
  if (state === "paused" || state === "failed") return state;
  // Without an individual result event, never mark an unfinished call successful.
  return "terminated";
}

function ToolDetails({ tool }: { tool: ResearchProcessTool }) {
  const { t } = useLocale();
  const files = tool.files?.slice(0, 50).map((file) => typeof file === "string" ? file : file.path ?? file.label ?? file.href).filter(Boolean);
  return (
    <div className="rp-tool-details">
      {tool.args !== undefined && <><div className="rp-detail-label">{t("参数", "Arguments")}</div><pre>{previewValue(tool.args, t)}</pre></>}
      {tool.output !== undefined && <><div className="rp-detail-label">{t("输出", "Output")}</div><pre>{previewValue(tool.output, t)}</pre></>}
      {!!files?.length && <><div className="rp-detail-label">{t("文件", "Files")}</div><ul className="rp-files">
        {files.map((file, index) => <li key={index}>{previewText(file ?? "", t, 1_000)}</li>)}
        {(tool.files?.length ?? 0) > files.length && <li>{t("…（其余文件未显示）", "… (more files not shown)")}</li>}
      </ul></>}
      {tool.args === undefined && tool.output === undefined && !files?.length && <div>{t("暂无可显示的参数、输出或文件", "No arguments, output, or files to display.")}</div>}
    </div>
  );
}

function ToolInvocation({ tool, state, ordinal }: { tool: ResearchProcessTool; state: ResearchProcessState; ordinal?: number }) {
  const [open, setOpen] = useState(false);
  const status = displayedStatus(tool.status, state);
  const { t, language } = useLocale();
  const duration = formatDuration(t, language, tool.durationMs);
  return (
    <details className="rp-item rp-invocation" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="rp-line">
        <span className="rp-chevron" aria-hidden="true" />
        <span className="rp-text">{ordinal === undefined ? toolLabel(tool.name, t) : t(`第 ${ordinal} 次调用`, `Call ${ordinal}`)}</span>
        <span className="rp-status" data-status={status}>{t(...statusLabels[status])}</span>
        {duration && <span className="rp-elapsed">{duration}</span>}
      </summary>
      {open && <ToolDetails tool={tool} />}
    </details>
  );
}

function ToolRow({ tools, state }: { tools: ResearchProcessTool[]; state: ResearchProcessState }) {
  const { t } = useLocale();
  const name = tools[0].name;
  const counts = new Map<ResearchProcessToolStatus, number>();
  for (const { status } of tools) {
    const shown = displayedStatus(status, state);
    counts.set(shown, (counts.get(shown) ?? 0) + 1);
  }
  const status = (["running", "paused", "failed", "terminated", "pending", "completed"] as const)
    .find((value) => counts.has(value)) ?? "pending";
  return (
    <details className="rp-item rp-group">
      <summary className="rp-line">
        <span className="rp-chevron" aria-hidden="true" />
        <span className="rp-text">{toolLabel(name, t)}</span>
        <span className="rp-count">{t(`${tools.length} 次`, `${tools.length} ${tools.length === 1 ? "call" : "calls"}`)}</span>
        <span className="rp-status" data-status={status}>{t(...statusLabels[status])}{counts.size > 1 ? t(` ${counts.get(status)} 次`, ` (${counts.get(status)})`) : ""}</span>
      </summary>
      <div className="rp-invocations">
        {tools.map((tool, index) => <ToolInvocation key={tool.id} tool={tool} state={state} ordinal={index + 1} />)}
      </div>
    </details>
  );
}

function Orbit({ active }: { active: boolean }) {
  const host = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (!active || !host.current) return;
    const dots = Array.from(host.current.querySelectorAll<HTMLElement>(".rp-dot"));
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame: number | undefined;
    const start = performance.now();
    const paint = (now: number) => {
      const points = thinkingOrbit(now - start);
      for (const [index, dot] of dots.entries()) {
        const point = points[index];
        dot.style.transform = `translate(${point.x}px,${point.y}px) scale(${point.scale})`;
        dot.style.opacity = String(point.opacity);
        dot.style.zIndex = String(100 + Math.round(point.z * 10));
      }
      frame = window.requestAnimationFrame(paint);
    };
    const stop = () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      frame = undefined;
      for (const dot of dots) {
        dot.style.removeProperty("transform");
        dot.style.removeProperty("opacity");
        dot.style.removeProperty("z-index");
      }
    };
    const syncMotion = () => {
      stop();
      if (!motion.matches) paint(performance.now());
    };
    syncMotion();
    motion.addEventListener("change", syncMotion);
    return () => { motion.removeEventListener("change", syncMotion); stop(); };
  }, [active]);
  return (
    <span className="rp-orbit" ref={host} data-active={active} aria-hidden="true">
      <i className="rp-dot rp-dot-green" />
      <i className="rp-dot rp-dot-orange" />
      <i className="rp-dot rp-dot-amber" />
    </span>
  );
}

function ProviderReasoning({ text }: { text: string }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  return (
    <details className="rp-reasoning" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="rp-line">
        <span className="rp-chevron" aria-hidden="true" />
        <span className="rp-text">{t("模型推理", "Model reasoning")}</span>
        <span className="rp-status">{t("模型服务返回", "From the model provider")}</span>
      </summary>
      {open && <pre>{previewText(text, t, 24_000)}</pre>}
    </details>
  );
}

export function ResearchProcess({ items, state, phase, providerReasoning }: ResearchProcessProps) {
  const { t } = useLocale();
  const rows = useMemo(() => groupAdjacentTools(items), [items]);
  const active = state === "running";
  const toolCount = items.reduce((count, item) => count + Number(item.kind === "tool"), 0);
  const label = t(...(active ? phaseLabels[phase ?? (items.some((item) => item.kind === "tool" && item.status === "running") ? "executing" : "thinking")] : statusLabels[state]));
  const showProcess = active || state !== "completed" || rows.some((row) => row.kind === "tools" || row.label?.trim());
  const showReasoning = Boolean(providerReasoning?.trim());
  if (!showProcess && !showReasoning) return null;
  return (
    <div className="research-process">
      {showProcess && <details className="rp-process" data-state={state}>
        <summary className="rp-line rp-overview">
          <span className="rp-chevron" aria-hidden="true" />
          <Orbit active={active} />
          <span className="rp-text">{t("科研过程", "Research process")}</span>
          <span className="rp-state" role="status">{label}</span>
          {toolCount > 0 && <span className="rp-count">{t(`${toolCount} 次调用`, `${toolCount} ${toolCount === 1 ? "call" : "calls"}`)}</span>}
        </summary>
        <div className="rp-rows">
          {rows.map((row) => row.kind === "tools"
            ? <ToolRow key={`tools:${row.tools[0].id}`} tools={row.tools} state={state} />
            : row.label && <div key={`${row.kind}:${row.id}`} className="rp-boundary">{phaseNotice(row.label, t)}</div>)}
          {!toolCount && !rows.some((row) => row.kind !== "tools" && row.label) && <div className="rp-empty">{t("暂无工具调用", "No tool calls yet.")}</div>}
        </div>
      </details>}
      {showReasoning && providerReasoning && <ProviderReasoning text={providerReasoning} />}
    </div>
  );
}

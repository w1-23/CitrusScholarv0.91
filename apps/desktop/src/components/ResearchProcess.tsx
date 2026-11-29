import { useMemo, useState } from "react";
import "./research-process.css";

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

const toolLabels = new Map(Object.entries({
  knowledge_search: "检索科研知识库",
  source_read: "读取原文",
  web_search: "联网搜索",
  web_browse: "读取网页",
  academic_search: "学术文献检索",
  bash: "执行命令",
  read: "读取文件",
  write: "写入文件",
  edit: "编辑文件",
  grep: "搜索文件",
}));

const statusLabels: Record<ResearchProcessToolStatus, string> = {
  pending: "待执行",
  running: "正在执行",
  paused: "等待确认",
  completed: "已完成",
  terminated: "已停止",
  failed: "执行失败",
};

const phaseLabels: Record<ResearchProcessPhase, string> = {
  thinking: "思考中",
  executing: "正在执行",
  organizing: "整理结果",
};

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

function previewText(input: string, limit = previewLimit): string {
  const prefix = input.slice(0, limit);
  const safe = prefix
    .replace(/^([ \t]*(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key)\s*:)[^\r\n]*/gim, "$1 [已隐藏]")
    .replace(/\b(Bearer|Basic)\s+[^\s"',;<>]+/gi, "$1 [已隐藏]")
    .replace(/((?:["']?)(?:authorization|(?:set[-_])?cookie|password|passwd|secret|token|api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret)(?:["']?)\s*[:=]\s*)(?:"(?:[^"\\\n]|\\.)*(?:"|$)|'(?:[^'\\\n]|\\.)*(?:'|$)|[^\s&,;<>}]+)/gi, "$1[已隐藏]");
  return input.length > limit ? `${safe}\n…（预览已截断）` : safe;
}

function previewValue(value: unknown): string {
  if (typeof value === "string") return previewText(value);
  try {
    const serialized = JSON.stringify(value, (key, entry: unknown) => {
      if (sensitiveField.test(key)) return "[已隐藏]";
      if (typeof entry === "string" && entry.length > previewLimit) return previewText(entry);
      return entry;
    }, 2);
    return serialized ? previewText(serialized) : "无法预览此内容";
  } catch {
    return "无法预览此内容";
  }
}

function formatDuration(ms?: number): string | undefined {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return undefined;
  return ms < 1_000 ? `${Math.round(ms)} 毫秒` : `${(ms / 1_000).toFixed(1)} 秒`;
}

function displayedStatus(status: ResearchProcessToolStatus, state: ResearchProcessState): ResearchProcessToolStatus {
  if (status !== "running" && status !== "paused") return status;
  if (state === "running") return status;
  if (state === "paused" || state === "failed") return state;
  // Without an individual result event, never mark an unfinished call successful.
  return "terminated";
}

function ToolDetails({ tool }: { tool: ResearchProcessTool }) {
  const files = tool.files?.slice(0, 50).map((file) => typeof file === "string" ? file : file.path ?? file.label ?? file.href).filter(Boolean);
  return (
    <div className="rp-tool-details">
      {tool.args !== undefined && <><div className="rp-detail-label">参数</div><pre>{previewValue(tool.args)}</pre></>}
      {tool.output !== undefined && <><div className="rp-detail-label">输出</div><pre>{previewValue(tool.output)}</pre></>}
      {!!files?.length && <><div className="rp-detail-label">文件</div><ul className="rp-files">
        {files.map((file, index) => <li key={index}>{previewText(file ?? "", 1_000)}</li>)}
        {(tool.files?.length ?? 0) > files.length && <li>…（其余文件未显示）</li>}
      </ul></>}
      {tool.args === undefined && tool.output === undefined && !files?.length && <div>暂无可显示的参数、输出或文件</div>}
    </div>
  );
}

function ToolInvocation({ tool, state, ordinal }: { tool: ResearchProcessTool; state: ResearchProcessState; ordinal?: number }) {
  const [open, setOpen] = useState(false);
  const status = displayedStatus(tool.status, state);
  const duration = formatDuration(tool.durationMs);
  return (
    <details className="rp-item rp-invocation" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="rp-line">
        <span className="rp-chevron" aria-hidden="true" />
        <span className="rp-text">{ordinal === undefined ? toolLabels.get(tool.name) ?? tool.name : `第 ${ordinal} 次调用`}</span>
        <span className="rp-status" data-status={status}>{statusLabels[status]}</span>
        {duration && <span className="rp-elapsed">{duration}</span>}
      </summary>
      {open && <ToolDetails tool={tool} />}
    </details>
  );
}

function ToolRow({ tools, state }: { tools: ResearchProcessTool[]; state: ResearchProcessState }) {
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
        <span className="rp-text">{toolLabels.get(name) ?? name}</span>
        <span className="rp-count">{tools.length} 次</span>
        <span className="rp-status" data-status={status}>{statusLabels[status]}{counts.size > 1 ? ` ${counts.get(status)} 次` : ""}</span>
      </summary>
      <div className="rp-invocations">
        {tools.map((tool, index) => <ToolInvocation key={tool.id} tool={tool} state={state} ordinal={index + 1} />)}
      </div>
    </details>
  );
}

function Orbit({ active }: { active: boolean }) {
  return (
    <span className="rp-orbit" data-active={active} aria-hidden="true">
      <i className="rp-dot rp-dot-green" />
      <i className="rp-dot rp-dot-orange" />
      <i className="rp-dot rp-dot-amber" />
    </span>
  );
}

function ProviderReasoning({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="rp-reasoning" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="rp-line">
        <span className="rp-chevron" aria-hidden="true" />
        <span className="rp-text">模型推理</span>
        <span className="rp-status">模型服务返回</span>
      </summary>
      {open && <pre>{previewText(text, 24_000)}</pre>}
    </details>
  );
}

export function ResearchProcess({ items, state, phase, providerReasoning }: ResearchProcessProps) {
  const rows = useMemo(() => groupAdjacentTools(items), [items]);
  const active = state === "running";
  const toolCount = items.reduce((count, item) => count + Number(item.kind === "tool"), 0);
  const label = active ? phaseLabels[phase ?? (items.some((item) => item.kind === "tool" && item.status === "running") ? "executing" : "thinking")] : statusLabels[state];
  const showProcess = active || state !== "completed" || rows.some((row) => row.kind === "tools" || row.label?.trim());
  const showReasoning = Boolean(providerReasoning?.trim());
  if (!showProcess && !showReasoning) return null;
  return (
    <div className="research-process">
      {showProcess && <details className="rp-process" data-state={state}>
        <summary className="rp-line rp-overview">
          <span className="rp-chevron" aria-hidden="true" />
          <Orbit active={active} />
          <span className="rp-text">科研过程</span>
          <span className="rp-state" role="status">{label}</span>
          {toolCount > 0 && <span className="rp-count">{toolCount} 次调用</span>}
        </summary>
        <div className="rp-rows">
          {rows.map((row) => row.kind === "tools"
            ? <ToolRow key={`tools:${row.tools[0].id}`} tools={row.tools} state={state} />
            : row.label && <div key={`${row.kind}:${row.id}`} className="rp-boundary">{row.label}</div>)}
          {!toolCount && !rows.some((row) => row.kind !== "tools" && row.label) && <div className="rp-empty">暂无工具调用</div>}
        </div>
      </details>}
      {showReasoning && providerReasoning && <ProviderReasoning text={providerReasoning} />}
    </div>
  );
}

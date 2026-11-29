import path from "node:path";
import { isToolCallEventType, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * Local safety gate for Pi's built-in tools.
 *
 * Rules:
 *  - file tools may only touch the session workspace, the library and the skills dir;
 *  - shell commands may not escalate privileges, delete system paths, or reach outside
 *    the workspace with absolute write targets.
 *
 * A blocked call returns a reason to the model instead of executing. Nothing here is
 * a substitute for OS sandboxing, and the app documents that limit.
 */
export function citrusPermissions(allowedRoots: string[], onBlock?: (tool: string, reason: string) => void) {
  const roots = allowedRoots.map((root) => path.resolve(root));
  return (pi: ExtensionAPI): void => {
    pi.on("tool_call", async (event) => {
      if (isToolCallEventType("bash", event)) {
        const command = String((event.input as any)?.command ?? "");
        const reason = inspectCommand(command, roots);
        if (reason) {
          onBlock?.("bash", reason);
          return { block: true, reason };
        }
        return;
      }
      if (isToolCallEventType("write", event) || isToolCallEventType("edit", event)) {
        const target = String((event.input as any)?.path ?? "");
        if (target && !within(target, roots)) {
          const reason = `写入目标不在会话工作区内: ${target}`;
          onBlock?.("write", reason);
          return { block: true, reason };
        }
        return;
      }
      if (isToolCallEventType("read", event)) {
        const target = String((event.input as any)?.path ?? "");
        if (target && !within(target, roots) && looksSensitive(target)) {
          const reason = `该路径不属于本会话授权范围: ${target}`;
          onBlock?.("read", reason);
          return { block: true, reason };
        }
      }
      return;
    });
  };
}

const DANGEROUS = [
  /(^|\s)sudo(\s|$)/,
  /rm\s+(-[a-zA-Z]*\s+)*\/(\s|$)/,
  /rm\s+-[a-zA-Z]*r[a-zA-Z]*f?\s+(~|\$HOME)(\s|$)/,
  /mkfs(\.|\s)/,
  /dd\s+if=\/dev\//,
  /chmod\s+-R\s+777\s+\//,
  /:\(\)\s*\{.*\};\s*:/,
  /\b(shutdown|reboot|halt|poweroff)\b/,
  /systemctl\s+(stop|disable|mask)\s+(citrusscholar|docker|ssh)/,
  /curl[^|]*\|\s*(bash|sh)\b/,
  /wget[^|]*\|\s*(bash|sh)\b/,
  />\s*\/etc\//,
];

const SENSITIVE = [
  /(^|\/)\.ssh(\/|$)/,
  /(^|\/)\.aws(\/|$)/,
  /(^|\/)\.config\/gcloud(\/|$)/,
  /(^|\/)id_rsa(\.|$)/,
  /(^|\/)\.env(\.|$)/,
  /(^|\/)CitrusScholarData\/.*session\.bin$/,
];

export function inspectCommand(command: string, roots: string[]): string {
  for (const pattern of DANGEROUS) {
    if (pattern.test(command)) return `该命令被安全策略拦截: ${command.slice(0, 120)}`;
  }
  // Absolute paths used as write/delete targets must stay inside the workspace.
  const targets = [...command.matchAll(/(?:>|>>|rm\s+|mkdir\s+|mv\s+\S+\s+|cp\s+\S+\s+)([^\s;|&]+)/g)]
    .map((m) => m[1])
    .filter((value) => value.startsWith("/") || value.startsWith("./") || !value.startsWith("-"))
    .filter((value) => !/^\/dev\/(null|stdout|stderr)$/.test(value));
  for (const target of targets) {
    if (!within(target, roots)) return `命令写入范围超出会话工作区: ${target}`;
  }
  return "";
}

export function within(target: string, roots: string[]): boolean {
  // Relative paths belong to the session workspace (roots[0]), not to the app's cwd.
  const base = roots[0] ?? process.cwd();
  const expanded = target.startsWith("~") ? target.replace("~", process.env.HOME ?? "") : target;
  const resolved = path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(base, expanded);
  return roots.some((root) => resolved === root || resolved.startsWith(path.resolve(root) + path.sep));
}

export function looksSensitive(target: string): boolean {
  const normalized = target.replace(/\\/g, "/");
  return SENSITIVE.some((pattern) => pattern.test(normalized));
}

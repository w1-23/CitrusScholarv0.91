import fs from 'node:fs';
import { createEditToolDefinition, createLsToolDefinition, createReadToolDefinition, createWriteToolDefinition, type ExtensionAPI, isToolCallEventType } from '@earendil-works/pi-coding-agent';
import { allowedProjectName, ProjectFileGuard, type ProjectPolicy } from './project-file-guard.js';
import { deniedProjectShell } from './project-shell.js';
export type { ProjectPolicy } from './project-file-guard.js';

const GATEWAY = new Set(['knowledge_search','source_read','web_search','web_browse','academic_search']);
const LOCAL = new Set(['read','write','edit','ls','deliver_artifacts']);

/** Project paths are resolved by the host, never by a requested shell or MCP tool. */
export function projectTools(policy: ProjectPolicy, _environment: (env: NodeJS.ProcessEnv) => NodeJS.ProcessEnv | undefined, onBlock?: (tool: string, reason: string) => void) {
  const guard = new ProjectFileGuard(policy);
  const cwd = policy.projectRoot;
  return (pi: ExtensionAPI): void => {
    pi.registerTool(createReadToolDefinition(cwd, { operations: {
      readFile: async target => guard.read(target),
      access: async target => { guard.check(target, 'read'); },
    } }));
    pi.registerTool(createWriteToolDefinition(cwd, { operations: {
      mkdir: async target => { guard.mkdir(target); },
      writeFile: async (target, value) => { guard.write(target, value); },
    } }));
    pi.registerTool(createEditToolDefinition(cwd, { operations: {
      readFile: async target => { guard.check(target, 'write'); return guard.read(target); },
      writeFile: async (target, value) => { guard.write(target, value); },
      access: async target => { guard.check(target, 'write'); },
    } }));
    pi.registerTool(createLsToolDefinition(cwd, { operations: {
      exists: target => { guard.check(target, 'list'); return true; },
      stat: target => guard.check(target, 'list').info!,
      readdir: target => {
        const directory = fs.opendirSync(guard.check(target, 'list').target);
        try {
          const out: string[] = [];
          for (let scanned = 0; scanned < 8_192 && out.length < 2_000; scanned++) {
            const row = directory.readSync();
            if (!row) break;
            if ((row.isFile() || row.isDirectory()) && allowedProjectName(row.name)) out.push(row.name);
          }
          return out;
        } finally { directory.closeSync(); }
      },
    } }));
    const shell = deniedProjectShell(cwd);
    pi.registerTool({ ...shell, name: 'bash', description: 'Unavailable for projects until platform isolation is validated. Use the controlled file tools instead.' });
    pi.on('tool_call', event => {
      const name = event.toolName;
      if (GATEWAY.has(name)) return; // Separate explicit gateway capability/preferences.
      let reason = '';
      if (name === 'bash' || name === 'powershell') reason = '项目 Shell 未启用：当前平台没有通过验证的系统隔离。';
      else if (!LOCAL.has(name)) reason = '工具不在项目授权范围内。';
      else if (policy.mode === 'read-only' && (isToolCallEventType('write', event) || isToolCallEventType('edit', event))) reason = '只读工作区不能修改文件。';
      if (reason) { onBlock?.(name, reason); return { block: true, reason }; }
    });
  };
}

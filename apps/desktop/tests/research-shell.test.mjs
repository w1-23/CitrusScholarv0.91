import assert from 'node:assert/strict';
import { test } from 'node:test';
import os from 'node:os';
import { researchShell } from '../dist-electron/pi/research-shell.js';

test('native command runner resolves prepared environment at execution time', async () => {
  let tool;
  let ready = false;
  researchShell(os.tmpdir(), env => ready ? { ...env, CITRUS_PYTHON: 'verified-runtime-probe' } : undefined)({ registerTool: candidate => { tool = candidate; } });
  assert.equal(tool.name, 'bash');
  const command = process.platform === 'win32' ? 'Write-Output $env:CITRUS_PYTHON' : 'printf "%s" "$CITRUS_PYTHON"';
  await assert.rejects(tool.execute('unready', { command, timeout: 5 }), /科研环境未就绪/);
  ready = true;
  const result = await tool.execute('ready', { command, timeout: 5 });
  assert.match(result.content[0].text, /verified-runtime-probe/);
});

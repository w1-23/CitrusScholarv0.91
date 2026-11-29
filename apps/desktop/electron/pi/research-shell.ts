import { createBashToolDefinition, createPowerShellToolDefinition, type ExtensionAPI } from '@earendil-works/pi-coding-agent';

/** Bind the research shell at invocation time so open sessions see completed setup. */
export function researchShell(cwd: string, environment: (env: NodeJS.ProcessEnv) => NodeJS.ProcessEnv | undefined) {
  return (extension: ExtensionAPI) => {
    const options = {
      exposeSessionEnvironment: false,
      spawnHook: (context: { env: NodeJS.ProcessEnv; cwd: string; command: string }) => {
        const env = environment(context.env);
        if (!env) throw new Error('科研环境未就绪。请在使用指南中准备科研环境后重试。');
        return { ...context, env };
      },
    };
    const windows = process.platform === 'win32';
    const tool = windows ? createPowerShellToolDefinition(cwd, options) : createBashToolDefinition(cwd, options);
    extension.registerTool({ ...tool, name: 'bash', label: '执行命令',
      description: `${tool.description}\nUse the provided environment for local research. Invoke the configured interpreter, not another Python or WSL. Do not install packages during tasks. ${windows ? 'Use native PowerShell syntax; the verified interpreter is & $env:CITRUS_PYTHON and R, when ready, is & $env:CITRUS_RSCRIPT.' : 'Use "$CITRUS_PYTHON" and, when available, "$CITRUS_RSCRIPT".'}`,
    });
  };
}

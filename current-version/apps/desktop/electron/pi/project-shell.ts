import { createBashToolDefinition } from '@earendil-works/pi-coding-agent';

/** No validated file/process/network isolation backend is available in this build. */
export function projectShellStatus() {
  return { available: false, reason: 'unverified-os-isolation' } as const;
}

/** Never fall back to a native host shell for an explicitly authorized project. */
export function deniedProjectShell(cwd: string) {
  const unavailable = async (): Promise<never> => {
    throw new Error('此版本尚无通过验证的项目系统隔离，不能执行 Shell 命令。可以使用受控文件工具。');
  };
  return createBashToolDefinition(cwd, { exposeSessionEnvironment: false, operations: { exec: unavailable } });
}

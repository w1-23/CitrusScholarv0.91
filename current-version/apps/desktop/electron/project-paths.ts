import fs from 'node:fs';
import path from 'node:path';

export const projectOverlap = (left: string, right: string) => isInside(left, right) || isInside(right, left);
export function isInside(directory: string, candidate: string): boolean {
  const relative = path.relative(directory, candidate);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
}

export function directoryIdentity(directory: string) {
  const stat = fs.lstatSync(directory, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink() || !stat.ino) throw new Error('工作区必须是本地普通目录。');
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

export function validateProjectDirectory(selected: string, dataDirectory: string) {
  if (typeof selected !== 'string' || !path.isAbsolute(selected) || (process.platform === 'win32' && selected.startsWith('\\\\'))) throw new Error('请选择本地项目目录。');
  const directory = fs.realpathSync.native(selected);
  if (directory === path.parse(directory).root || projectOverlap(fs.realpathSync.native(dataDirectory), directory)) throw new Error('工作区不能是磁盘根目录，也不能与应用数据目录重叠。');
  return { directory, identity: directoryIdentity(directory) };
}

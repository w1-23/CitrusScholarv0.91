import fs from 'node:fs';
import type { Library, LibraryFile, OutputSnapshot } from './library.js';
import type { KernelEvent } from './pi/event-projection.js';

/** Keep desktop-specific file metadata outside Pi's session protocol. */
export class TurnArtifacts {
  private before = new Map<string, OutputSnapshot>();
  constructor(private readonly library: Library, private readonly file: string) {}

  accept(event: KernelEvent, cwd: string): LibraryFile[] {
    if (!event.turnId) return [];
    const key = `${event.conversationId}:${event.turnId}`;
    if (event.type === 'turn_start') {
      this.before.set(key, this.library.snapshotOutputs(cwd));
      return [];
    }
    if (event.type !== 'turn_end') return [];
    const snapshot = this.before.get(key);
    this.before.delete(key);
    if (!snapshot) return [];
    const files = this.library.syncOutputs(cwd, snapshot);
    if (!files.length) return files;
    const records = this.read();
    records[key] = files.map(file => file.id);
    const temporary = `${this.file}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(records), { mode: 0o600 });
    fs.renameSync(temporary, this.file);
    return files;
  }

  history(conversationId: string): Map<string, LibraryFile[]> {
    const prefix = `${conversationId}:`;
    return new Map(Object.entries(this.read()).filter(([key]) => key.startsWith(prefix)).map(([key, ids]) => [key.slice(prefix.length), ids.flatMap(id => { const file = this.library.get(id); return file ? [file] : []; })]));
  }

  private read(): Record<string, string[]> {
    try { return JSON.parse(fs.readFileSync(this.file, 'utf8')); }
    catch (cause) { if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw cause; }
  }
}

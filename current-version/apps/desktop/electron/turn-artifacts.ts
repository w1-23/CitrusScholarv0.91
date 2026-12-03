import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Library, LibraryFile, OutputSnapshot } from './library.js';
import type { DeliveryItem } from './pi/delivery-tool.js';
import type { KernelEvent } from './pi/event-projection.js';

export type TurnArtifact = LibraryFile & { artifactRole?: 'delivery' | 'process'; artifactLabel?: string; artifactTurnId?: string };
type TurnRecord = string[] | { ids: string[]; marked: Record<string, { role: 'delivery'|'process'; label?: string; manual?: boolean }> };
type Capture = { key: string; cwd: string; turn: OutputSnapshot; user: OutputSnapshot };

/** Keep desktop-specific file metadata outside Pi's session protocol. */
export class TurnArtifacts {
  private captures = new Map<string, Capture>();
  private userBaseline = new Map<string, OutputSnapshot>();
  constructor(private readonly library: Library, private readonly file: string) {}

  accept(event: KernelEvent, cwd: string): TurnArtifact[] {
    const id = event.conversationId;
    if (event.type === 'done') { this.captures.delete(id); this.userBaseline.delete(id); return []; }
    const capture = this.captures.get(id);
    if (event.type === 'message_start' && (event.detail as {role?: string} | undefined)?.role === 'user' && capture) {
      this.userBaseline.set(id, capture.turn); capture.user = capture.turn;
    }
    if (!event.turnId) return [];
    const key = `${id}:${event.turnId}`;
    if (event.type === 'turn_start') {
      const turn = this.library.snapshotOutputs(cwd);
      this.captures.set(id, {key,cwd,turn,user:this.userBaseline.get(id) ?? turn});
      return [];
    }
    if (event.type !== 'turn_end' || capture?.key !== key) return [];
    this.captures.delete(id);
    const files = this.library.syncOutputs(cwd, capture.turn);
    const records = this.read();
    const row = this.record(records[key]);
    row.ids = [...new Set([...row.ids, ...files.map(file => file.id)])];
    if (!row.ids.length) return [];
    records[key] = row;
    this.save(records);
    return this.rows(row, event.turnId);
  }

  declare(conversationId: string, items: DeliveryItem[]): number {
    const capture = this.captures.get(conversationId);
    if (!capture) throw new Error('No active turn for artifact delivery');
    if (!Array.isArray(items) || !items.length || items.length > 20) throw new Error('Invalid delivery list');
    const root = fs.realpathSync(capture.cwd);
    const candidates = new Map<string, string | undefined>();
    for (const item of items) {
      const raw = item?.path;
      if (typeof raw !== 'string' || !raw || raw.length > 512 || path.isAbsolute(raw) || /[:\0]/.test(raw)) throw new Error('Use an output path relative to the session');
      const parts = raw.split(/[\\/]/u).filter(part=>part !== '.');
      if (parts.some(part=>!part || part === '..' || part.startsWith('.')) || ['inputs','scratch'].includes(parts[0]?.toLowerCase())) throw new Error('Only generated handoff files may be delivered');
      const target = path.join(root, ...parts);
      if (!fs.lstatSync(target).isFile() || fs.realpathSync(target) !== target) throw new Error('Delivery file must exist without links');
      candidates.set(target, typeof item.label === 'string' ? item.label.replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0,80) : undefined);
    }
    const changed = this.library.syncOutputs(root, capture.user, [...candidates.keys()]);
    const matched = changed.filter(file => candidates.has(file.path));
    if (matched.length !== candidates.size) throw new Error('Delivery files must be generated or updated in this user turn');
    const records = this.read(), row = this.record(records[capture.key]);
    for (const file of matched) {
      if (!row.ids.includes(file.id)) row.ids.push(file.id);
      if (!row.marked[file.id]?.manual) row.marked[file.id] = {role:'delivery',label:candidates.get(file.path)};
    }
    records[capture.key] = row;
    this.save(records);
    return matched.length;
  }

  mark(conversationId: string, turnId: string, fileId: string, delivery: boolean): TurnArtifact {
    const records = this.read(), key = `${conversationId}:${turnId}`;
    const row = this.record(records[key]);
    if (!row.ids.includes(fileId)) throw new Error('File is not part of this turn');
    row.marked[fileId] = { ...row.marked[fileId], role: delivery ? 'delivery' : 'process', manual: true };
    records[key] = row;
    this.save(records);
    const result = this.rows(row,turnId).find(file=>file.id===fileId);
    if (!result) throw new Error('File is unavailable');
    return result;
  }

  history(conversationId: string): Map<string, TurnArtifact[]> {
    const prefix = `${conversationId}:`;
    return new Map(Object.entries(this.read()).filter(([key]) => key.startsWith(prefix)).map(([key, row]) => {
      const turnId = key.slice(prefix.length);
      return [turnId, this.rows(this.record(row), turnId)];
    }));
  }

  private rows(row: Exclude<TurnRecord,string[]>, turnId: string): TurnArtifact[] {
    return row.ids.flatMap(id => {
      const file = this.library.get(id);
      return file ? [{...file, artifactTurnId: turnId, artifactRole:row.marked[id]?.role, artifactLabel:row.marked[id]?.label}] : [];
    });
  }
  private record(row?: TurnRecord): Exclude<TurnRecord,string[]> {
    return Array.isArray(row) ? { ids: row, marked: {} } : row ?? { ids: [], marked: {} };
  }
  private save(records: Record<string, TurnRecord>): void {
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify(records), { mode: 0o600, flag: 'wx' });
      fs.renameSync(temporary, this.file);
    } finally { fs.rmSync(temporary,{force:true}); }
  }
  private read(): Record<string, TurnRecord> {
    try { return JSON.parse(fs.readFileSync(this.file, 'utf8')); }
    catch (cause) { if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw cause; }
  }
}

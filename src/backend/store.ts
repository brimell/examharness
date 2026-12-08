import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { emptyState, migrateState } from '../core/state.ts';
import type { ExamHarnessState } from '../core/types.ts';

export function atomicWrite(file: string, content: string): void {
  const temporary = `${file}.${randomUUID()}.tmp`;
  let fd: number | undefined;
  try {
    fd = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(fd, content); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
    fs.renameSync(temporary, file);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    try { fs.unlinkSync(temporary); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface Store {
  get(): ExamHarnessState;
  change<T>(update: (draft: ExamHarnessState) => T): T;
  writeDocument(id: string, markdown: string): void;
  readDocument(id: string): string | null;
  removeDocument(id: string): void;
}

/**
 * Single-file JSON store under the plugin's data directory, written atomically (temp file + fsync + rename).
 * Every change is applied to a clone and only published after a successful write, so a failed write never
 * leaves memory and disk disagreeing. Document Markdown lives in separate files under documents/.
 */
export function openStore(directory: string): Store {
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, 'examharness.json');
  let state: ExamHarnessState;
  let raw: unknown = null;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`Could not read ExamHarness data: ${(error as Error).message}. No data was changed.`);
  }
  if (raw === null) state = emptyState();
  else {
    const result = migrateState(raw);
    state = result.state;
    if (result.migrated) {
      atomicWrite(`${file}.v${(raw as { version?: number }).version ?? 0}.bak`, JSON.stringify(raw));
      state.revision++;
      atomicWrite(file, JSON.stringify(state));
    }
  }
  // Upgrade the former standalone coverage cache without deleting its backup.
  const legacyFile = path.join(directory, 'syllabus-coverage.json');
  if (fs.existsSync(legacyFile)) {
    const legacy = JSON.parse(fs.readFileSync(legacyFile, 'utf8')) as Record<string, { report: import('../core/syllabus-coverage.ts').SyllabusCoverageReport }>;
    let imported = false;
    for (const { report } of Object.values(legacy)) {
      for (const subjectId of new Set(report.items.map(item => item.subjectId))) {
        if (!state.subjects.some(subject => subject.id === subjectId) || state.syllabusCoverage[subjectId]) continue;
        const candidates = Object.values(legacy).map(entry => entry.report).filter(value => value.items.some(item => item.subjectId === subjectId));
        const latest = candidates.sort((a, b) => b.checkedAt - a.checkedAt)[0]!;
        state.syllabusCoverage[subjectId] = { ...latest, items: latest.items.filter(item => item.subjectId === subjectId) };
        imported = true;
      }
    }
    if (imported) { state.revision++; atomicWrite(file, JSON.stringify(state)); }
    fs.renameSync(legacyFile, `${legacyFile}.bak`);
  }
  const docFile = (id: string) => { if (!UUID.test(id)) throw new Error('Invalid document ID.'); return path.join(directory, 'documents', `${id}.md`); };
  return {
    get: () => state,
    change(update) {
      const next = structuredClone(state);
      const result = update(next);
      next.revision++;
      atomicWrite(file, JSON.stringify(next));
      state = next;
      return result;
    },
    writeDocument(id, markdown) { const f = docFile(id); fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 }); atomicWrite(f, markdown); },
    readDocument(id) { try { return fs.readFileSync(docFile(id), 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; } },
    removeDocument(id) { try { fs.unlinkSync(docFile(id)); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; } },
  };
}

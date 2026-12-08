import { DATA_FORMAT_VERSION, EXPORT_FORMAT } from './types.ts';
import type { ExamHarnessState, PluginSettings, ExamConditions, Subject, SourceDocument, Exam, ExamAttempt, AssessmentEvidence } from './types.ts';

export function defaultSettings(): PluginSettings {
  return {
    defaultDurationMinutes: 90,
    defaultQuestionCount: 20,
    defaultTargetGrade: '',
    markingBehaviour: 'ai-when-needed',
    numericalRelativeTolerance: 0.01,
    defaultNegativeMarking: { enabled: false, penaltyFraction: 0.25, allowNegativeTotal: false },
    modelOverride: null,
    feedbackVerbosity: 'standard',
    autoSaveSeconds: 2,
    evidenceHalfLifeDays: 30,
    minEvidence: 3,
  };
}

export function defaultConditions(settings: PluginSettings): ExamConditions {
  return { durationMinutes: settings.defaultDurationMinutes, negativeMarking: structuredClone(settings.defaultNegativeMarking), permittedResources: '' };
}

export function emptyState(): ExamHarnessState {
  return {
    version: DATA_FORMAT_VERSION,
    revision: 0,
    settings: defaultSettings(),
    subjects: [],
    documents: [],
    exams: [],
    attempts: [],
    evidence: [],
    jobs: [],
    chatMessages: [],
    syllabusCoverage: {},
  };
}

export class UnsupportedDataError extends Error {}

type Raw = Record<string, unknown>;

/**
 * Ordered migrations: MIGRATIONS[n] upgrades format n to n+1. Version 0 is the unreleased prototype
 * format (no `evidence`/`jobs`, settings named `defaults`, attempts without `markingJobs`).
 */
const MIGRATIONS: Record<number, (state: Raw) => Raw> = {
  0: state => {
    const next: Raw = { ...state, version: 1 };
    next.settings = { ...defaultSettings(), ...(state.defaults as object ?? {}), ...(state.settings as object ?? {}) };
    delete next.defaults;
    next.evidence = Array.isArray(state.evidence) ? state.evidence : [];
    next.jobs = Array.isArray(state.jobs) ? state.jobs : [];
    next.documents = Array.isArray(state.documents) ? state.documents : [];
    next.chatMessages = Array.isArray(state.chatMessages) ? state.chatMessages : [];
    next.attempts = (Array.isArray(state.attempts) ? state.attempts : []).map((a: Raw) => ({ markingJobs: [], autoSubmitted: false, practice: null, conceptIds: [], ...a }));
    return next;
  },
};

/** Migrate any supported stored format to the current one. Refuses newer or malformed data without modifying it. */
export function migrateState(input: unknown): { state: ExamHarnessState; migrated: boolean } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new UnsupportedDataError('ExamHarness data is not an object. No data was changed.');
  let state = input as Raw;
  const version = typeof state.version === 'number' ? state.version : 0;
  if (!Number.isInteger(version) || version < 0) throw new UnsupportedDataError('ExamHarness data has an invalid version. No data was changed.');
  if (version > DATA_FORMAT_VERSION) throw new UnsupportedDataError(`ExamHarness data format ${version} is newer than this plugin supports (${DATA_FORMAT_VERSION}). Update the plugin. No data was changed.`);
  let migrated = false;
  for (let v = version; v < DATA_FORMAT_VERSION; v++) {
    const step = MIGRATIONS[v];
    if (!step) throw new UnsupportedDataError(`No migration from format ${v}.`);
    state = step(state); migrated = true;
  }
  for (const key of ['subjects', 'documents', 'exams', 'attempts', 'evidence', 'jobs']) {
    if (!Array.isArray(state[key])) throw new UnsupportedDataError(`ExamHarness data is missing "${key}". No data was changed.`);
  }
  state = {
    ...state,
    revision: Number.isSafeInteger(state.revision) ? state.revision : 0,
    settings: { ...defaultSettings(), ...(state.settings as object ?? {}) },
    chatMessages: Array.isArray(state.chatMessages) ? state.chatMessages : [],
    syllabusCoverage: state.syllabusCoverage ?? {},
  };
  return { state: state as unknown as ExamHarnessState, migrated };
}

/* ------------------------------------------------------------------------------------------------
 * Export / import (documented in docs/data-format.md)
 * ---------------------------------------------------------------------------------------------- */

export const EXPORT_FORMAT_VERSION = 1;

export interface ExportBundle {
  format: typeof EXPORT_FORMAT;
  formatVersion: number;
  exportedAt: string;
  plugin: { id: 'examharness'; version: string };
  subjects: Subject[];
  documents: (SourceDocument & { markdown?: string })[];
  exams: Exam[];
  attempts: ExamAttempt[];
  evidence: AssessmentEvidence[];
  syllabusCoverage?: ExamHarnessState['syllabusCoverage'];
}

export function buildExport(state: ExamHarnessState, pluginVersion: string, readDocument: (id: string) => string | null, subjectIds?: string[]): ExportBundle {
  const pick = <T extends { subjectId: string }>(list: T[]) => subjectIds ? list.filter(x => subjectIds.includes(x.subjectId)) : list;
  return {
    format: EXPORT_FORMAT, formatVersion: EXPORT_FORMAT_VERSION, exportedAt: new Date().toISOString(),
    plugin: { id: 'examharness', version: pluginVersion },
    subjects: subjectIds ? state.subjects.filter(s => subjectIds.includes(s.id)) : state.subjects,
    documents: pick(state.documents).map(d => { const markdown = readDocument(d.id); return markdown === null ? { ...d } : { ...d, markdown }; }),
    syllabusCoverage: Object.fromEntries(Object.entries(state.syllabusCoverage).filter(([id]) => !subjectIds || subjectIds.includes(id))),
    exams: pick(state.exams), attempts: pick(state.attempts).filter(a => a.status !== 'in-progress'), evidence: pick(state.evidence),
  };
}

export interface ImportReport { added: Record<string, number>; skipped: Record<string, number>; }

/** Validate an export bundle shape. Throws with a readable message for malformed input. */
export function parseExport(input: unknown): ExportBundle {
  if (!input || typeof input !== 'object') throw new UnsupportedDataError('The file is not an ExamHarness export.');
  const b = input as Raw;
  if (b.format !== EXPORT_FORMAT) throw new UnsupportedDataError('The file is not an ExamHarness export (missing format marker).');
  if (typeof b.formatVersion !== 'number' || b.formatVersion > EXPORT_FORMAT_VERSION || b.formatVersion < 1) throw new UnsupportedDataError(`Unsupported export format version ${String(b.formatVersion)}.`);
  for (const key of ['subjects', 'documents', 'exams', 'attempts', 'evidence']) if (!Array.isArray(b[key])) throw new UnsupportedDataError(`The export is missing "${key}".`);
  const ids = (list: unknown[]) => list.every(x => !!x && typeof x === 'object' && typeof (x as Raw).id === 'string');
  if (!ids(b.subjects as unknown[]) || !ids(b.exams as unknown[]) || !ids(b.attempts as unknown[]) || !ids(b.documents as unknown[]) || !ids(b.evidence as unknown[])) throw new UnsupportedDataError('The export contains records without identifiers.');
  for (const exam of b.exams as Raw[]) if (!Array.isArray(exam.versions) || !exam.versions.length) throw new UnsupportedDataError('An exported examination has no versions.');
  for (const attempt of b.attempts as Raw[]) if (!attempt.exam || typeof attempt.exam !== 'object') throw new UnsupportedDataError('An exported attempt has no frozen examination.');
  if (b.syllabusCoverage !== undefined) {
    if (!b.syllabusCoverage || typeof b.syllabusCoverage !== 'object' || Array.isArray(b.syllabusCoverage)) throw new UnsupportedDataError('Invalid syllabus coverage records.');
    for (const [subjectId, raw] of Object.entries(b.syllabusCoverage)) {
      const report = raw as Raw | null;
      if (!report || typeof report.checkedAt !== 'number' || !Array.isArray(report.limitations) || !report.limitations.every(x => typeof x === 'string') || !Array.isArray(report.items)) throw new UnsupportedDataError('Invalid syllabus coverage report.');
      for (const item of report.items as Raw[]) {
        if (!item || item.subjectId !== subjectId || typeof item.id !== 'string' || typeof item.topicName !== 'string' || typeof item.subjectName !== 'string' || typeof item.description !== 'string' || (item.objective !== null && typeof item.objective !== 'string') || !['covered', 'partial', 'missing', 'unknown'].includes(item.status as string) || typeof item.reason !== 'string' || typeof item.teachingPrompt !== 'string' || !Array.isArray(item.conceptIds) || !item.conceptIds.every(x => typeof x === 'string')) throw new UnsupportedDataError('Invalid syllabus coverage element.');
      }
    }
  }
  return input as ExportBundle;
}

/** Merge an export into state without overwriting existing records (by ID). */
export function mergeExport(state: ExamHarnessState, bundle: ExportBundle, writeDocument: (id: string, markdown: string) => void): ImportReport {
  const report: ImportReport = { added: {}, skipped: {} };
  const merge = <T extends { id: string }>(key: 'subjects' | 'documents' | 'exams' | 'attempts' | 'evidence', list: T[], onAdd?: (item: T) => T) => {
    const target = state[key] as unknown as T[];
    const existing = new Set(target.map(x => x.id));
    for (const item of list) {
      if (existing.has(item.id)) { report.skipped[key] = (report.skipped[key] ?? 0) + 1; continue; }
      target.push(onAdd ? onAdd(item) : item); existing.add(item.id);
      report.added[key] = (report.added[key] ?? 0) + 1;
    }
  };
  merge('subjects', bundle.subjects);
  merge('documents', bundle.documents, d => { const { markdown, ...meta } = d; if (typeof markdown === 'string') writeDocument(meta.id, markdown); return meta as typeof d; });
  merge('exams', bundle.exams);
  merge('attempts', bundle.attempts);
  merge('evidence', bundle.evidence);
  for (const [subjectId, coverage] of Object.entries(bundle.syllabusCoverage ?? {})) {
    if (!state.subjects.some(subject => subject.id === subjectId)) continue;
    const key = state.syllabusCoverage[subjectId] ? 'skipped' : 'added';
    report[key].syllabusCoverage = (report[key].syllabusCoverage ?? 0) + 1;
    if (key === 'added') state.syllabusCoverage[subjectId] = structuredClone(coverage);
  }
  return report;
}

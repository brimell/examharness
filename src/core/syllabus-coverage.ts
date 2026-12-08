import type { Subject } from './types.ts';

export type CoverageStatus = 'missing' | 'partial' | 'covered' | 'unknown';
export interface SyllabusElement {
  alreadyKnown?: boolean;
  id: string;
  subjectId: string;
  subjectName: string;
  topicName: string;
  description: string;
  objective: string | null;
}
export interface SyllabusCoverageItem extends SyllabusElement {
  status: CoverageStatus;
  reason: string;
  conceptIds: string[];
  teachingPrompt: string;
}
export interface SyllabusCoverageReport {
  checkedAt: number;
  limitations: string[];
  items: SyllabusCoverageItem[];
}

export interface SyllabusProgress {
  total: number;
  covered: number;
  partial: number;
  missing: number;
  unknown: number;
  checkedAt: number | null;
}
export interface SyllabusProgressData {
  subjects: Record<string, SyllabusProgress>;
  overall: SyllabusProgress;
}

export function summariseSyllabusCoverage(elements: SyllabusElement[], report?: SyllabusCoverageReport | null): SyllabusProgress {
  const progress: SyllabusProgress = { total: elements.length, covered: 0, partial: 0, missing: 0, unknown: 0, checkedAt: report?.checkedAt ?? null };
  const statuses = new Map(report?.items.map(item => [item.id, item.status]));
  for (const element of elements) progress[element.alreadyKnown ? 'covered' : statuses.get(element.id) ?? 'unknown']++;
  if (elements.some(element => element.alreadyKnown) && progress.checkedAt === null) progress.checkedAt = 0;
  return progress;
}

export function combineSyllabusProgress(subjects: SyllabusProgress[]): SyllabusProgress {
  return subjects.reduce<SyllabusProgress>((total, next) => ({
    total: total.total + next.total, covered: total.covered + next.covered,
    partial: total.partial + next.partial, missing: total.missing + next.missing,
    unknown: total.unknown + next.unknown,
    checkedAt: next.checkedAt === null ? total.checkedAt : Math.max(total.checkedAt ?? 0, next.checkedAt),
  }), { total: 0, covered: 0, partial: 0, missing: 0, unknown: 0, checkedAt: null });
}

export function syllabusElements(subjects: Subject[]): SyllabusElement[] {
  return subjects.flatMap(subject => subject.topics.flatMap<SyllabusElement>(topic => {
    const base = { ...(topic.alreadyKnown ? { alreadyKnown: true } : {}), subjectId: subject.id, subjectName: subject.name, topicName: topic.name, description: topic.description };
    return topic.learningObjectives.length
      ? topic.learningObjectives.map((objective, index) => ({ ...base, id: `${subject.id}:${topic.id}:objective:${index}`, objective }))
      : [{ ...base, id: `${subject.id}:${topic.id}`, objective: null }];
  }));
}

export function teachingPrompt(element: SyllabusElement, reason: string): string {
  return [
    `Teach me this part of the syllabus for ${element.subjectName}: ${element.topicName}.`,
    element.objective ? `Learning objective: ${element.objective}` : '',
    element.description ? `Syllabus context: ${element.description}` : '',
    `Coverage review: ${reason}`,
    'Start by checking my prerequisite knowledge, then teach this specific syllabus element step by step with worked examples. Ask me questions, adapt to my answers, and check that I can explain and apply it independently. Record the knowledge demonstrated through the normal LearnHarness teaching workflow.',
  ].filter(Boolean).join('\n\n');
}

export const coverageResultSchema = {
  type: 'object', additionalProperties: false, required: ['items'],
  properties: {
    items: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['elementId', 'status', 'reason', 'conceptIds'],
      properties: {
        elementId: { type: 'string' },
        status: { type: 'string', enum: ['missing', 'partial', 'covered', 'unknown'] },
        reason: { type: 'string' },
        conceptIds: { type: 'array', items: { type: 'string' } },
      },
    } },
  },
};

/** Reject invented/duplicate elements and references; omissions remain explicitly unknown. */
export function coverageReport(result: unknown, elements: SyllabusElement[], conceptIds: Set<string>, limitations: string[], checkedAt: number): SyllabusCoverageReport {
  if (!result || typeof result !== 'object' || !('items' in result) || !Array.isArray(result.items)) throw new Error('Invalid syllabus coverage result.');
  const byId = new Map<string, { status: CoverageStatus; reason: string; conceptIds: string[] }>();
  const known = new Set(elements.map(e => e.id));
  for (const raw of result.items) {
    if (!raw || typeof raw !== 'object' || !known.has(raw.elementId) || byId.has(raw.elementId)) throw new Error('Coverage result contains an unknown or duplicate syllabus element.');
    if (!['missing', 'partial', 'covered', 'unknown'].includes(raw.status) || typeof raw.reason !== 'string' || !raw.reason.trim() || !Array.isArray(raw.conceptIds) || raw.conceptIds.some((id: unknown) => typeof id !== 'string' || !conceptIds.has(id))) throw new Error('Coverage result contains an invalid status, explanation or concept reference.');
    if ((raw.status === 'covered' || raw.status === 'partial') && !raw.conceptIds.length) throw new Error('Covered elements must cite knowledge-graph evidence.');
    const status = raw.status === 'missing' && limitations.some(text => text.startsWith('Knowledge-graph evidence was truncated')) ? 'unknown' : raw.status;
    byId.set(raw.elementId, { status, reason: raw.reason.trim(), conceptIds: [...new Set<string>(raw.conceptIds)] });
  }
  return { checkedAt, limitations, items: elements.map(element => {
    const evidence = byId.get(element.id) ?? { status: 'unknown' as const, reason: 'The analysis did not return a judgement for this syllabus element.', conceptIds: [] };
    return { ...element, ...evidence, teachingPrompt: teachingPrompt(element, evidence.reason) };
  }) };
}

/** Apply learner declarations without overwriting the underlying evidence report. */
export function applyKnownTopics(report: SyllabusCoverageReport | null, subjects: Subject[]): SyllabusCoverageReport | null {
  const elements = syllabusElements(subjects);
  if (!report && !elements.some(element => element.alreadyKnown)) return null;
  const base = report ?? coverageReport({ items: [] }, elements, new Set(), [], 0);
  const known = new Set(elements.filter(element => element.alreadyKnown).map(element => element.id));
  return { ...base, items: base.items.map(item => known.has(item.id)
    ? { ...item, alreadyKnown: true, status: 'covered', reason: 'Marked as already known by you (manual override).' }
    : item.alreadyKnown ? { ...item, alreadyKnown: false } : item) };
}

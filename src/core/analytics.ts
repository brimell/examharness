import type { AssessmentEvidence, ExamAttempt, Id, Millis, QuestionType, Subject, Difficulty } from './types.ts';
import { examMaxMarks, percentOf, gradeFor } from './exam.ts';

const DAY = 86_400_000;

/**
 * Transparent mastery estimate: a Beta-Bernoulli posterior over the fraction of marks obtained,
 * with a uniform Beta(1,1) prior and exponential recency weighting of each piece of evidence.
 *
 *   w_i   = 0.5 ^ (age_i / halfLife)
 *   alpha = 1 + Σ w_i · s_i
 *   beta  = 1 + Σ w_i · (1 − s_i)
 *   mean  = alpha / (alpha + beta)
 *
 * The 90% interval uses the normal approximation to the Beta distribution, clamped to [0,1].
 * When the effective sample size Σ w_i is below `minEvidence`, the estimate is reported as
 * insufficient evidence and no point value is shown.
 */
export interface MasteryEstimate {
  key: Id;
  status: 'insufficient' | 'estimated';
  /** Posterior mean (0-1), null when insufficient. */
  mean: number | null;
  low: number | null;
  high: number | null;
  /** Unweighted mean observed score (0-1) — observed performance, not mastery. */
  observed: number | null;
  effectiveN: number;
  count: number;
  provisionalCount: number;
  lastAssessedAt: Millis | null;
}

export interface MasteryOptions {
  halfLifeDays: number;
  minEvidence: number;
  now: Millis;
}

export function estimateMastery(key: Id, evidence: AssessmentEvidence[], options: MasteryOptions): MasteryEstimate {
  let a = 1, b = 1, n = 0, raw = 0, provisional = 0, last: Millis | null = null;
  for (const e of evidence) {
    const age = Math.max(0, options.now - e.at) / DAY;
    const decayAge = Math.max(0, age - 1);
    const w = options.halfLifeDays > 0 ? Math.pow(0.5, decayAge / options.halfLifeDays) : 1;
    const s = Math.min(1, Math.max(0, e.score));
    a += w * s; b += w * (1 - s); n += w; raw += s;
    if (e.provisional) provisional++;
    if (last === null || e.at > last) last = e.at;
  }
  const count = evidence.length;
  const observed = count ? raw / count : null;
  if (n + 1e-9 < options.minEvidence || count === 0) {
    return { key, status: 'insufficient', mean: null, low: null, high: null, observed, effectiveN: n, count, provisionalCount: provisional, lastAssessedAt: last };
  }
  const mean = a / (a + b);
  const sd = Math.sqrt((mean * (1 - mean)) / (a + b + 1));
  return {
    key, status: 'estimated', mean, low: Math.max(0, mean - 1.645 * sd), high: Math.min(1, mean + 1.645 * sd),
    observed, effectiveN: n, count, provisionalCount: provisional, lastAssessedAt: last,
  };
}

function groupBy<T>(items: T[], key: (item: T) => string | null): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) { const k = key(item); if (k === null) continue; const list = map.get(k) ?? []; list.push(item); map.set(k, list); }
  return map;
}

/** Deduplicate evidence per (attempt, question) so multi-concept questions count once per aggregate. */
function uniqueQuestions(evidence: AssessmentEvidence[]): AssessmentEvidence[] {
  const seen = new Set<string>();
  return evidence.filter(e => { const k = `${e.attemptId}:${e.questionId}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

export interface AccuracyRow { key: string; observed: number | null; count: number; }

export function accuracyBy(evidence: AssessmentEvidence[], key: (e: AssessmentEvidence) => string | null): AccuracyRow[] {
  return [...groupBy(uniqueQuestions(evidence), key)].map(([k, list]) => ({
    key: k, observed: list.reduce((n, e) => n + e.score, 0) / list.length, count: list.length,
  })).sort((x, y) => x.key.localeCompare(y.key));
}

export interface MisconceptionRow { text: string; count: number; lastSeen: Millis; topicIds: Id[]; }

export function recurringMisconceptions(evidence: AssessmentEvidence[]): MisconceptionRow[] {
  const map = new Map<string, MisconceptionRow>();
  for (const e of uniqueQuestions(evidence)) for (const raw of e.misconceptions) {
    const text = raw.trim(); if (!text) continue;
    const k = text.toLowerCase();
    const row = map.get(k) ?? { text, count: 0, lastSeen: 0, topicIds: [] };
    row.count++; row.lastSeen = Math.max(row.lastSeen, e.at);
    if (e.topicId && !row.topicIds.includes(e.topicId)) row.topicIds.push(e.topicId);
    map.set(k, row);
  }
  return [...map.values()].sort((a, b) => b.count - a.count || b.lastSeen - a.lastSeen);
}

export interface AttemptSummary {
  attemptId: Id; examTitle: string; mode: ExamAttempt['mode']; submittedAt: Millis | null; startedAt: Millis;
  awarded: number; max: number; percent: number | null; grade: string | null; provisional: boolean;
  timeUsedMs: number | null; timeAllowedMs: number | null; complete: boolean;
}

export function summariseAttempt(attempt: ExamAttempt, subject: Subject | undefined): AttemptSummary {
  const results = Object.values(attempt.results);
  const max = examMaxMarks(attempt.exam);
  let awarded = results.reduce((n, r) => n + r.awarded, 0);
  if (!attempt.exam.conditions.negativeMarking.allowNegativeTotal) awarded = Math.max(0, awarded);
  awarded = Math.round(awarded * 1000) / 1000;
  const percent = attempt.status === 'marked' ? percentOf(awarded, max) : null;
  return {
    attemptId: attempt.id, examTitle: attempt.exam.title, mode: attempt.mode, submittedAt: attempt.submittedAt, startedAt: attempt.startedAt,
    awarded, max, percent, grade: percent === null ? null : gradeFor(percent, subject?.gradeBoundaries ?? []),
    provisional: results.some(r => r.provisional && r.overrides.length === 0),
    timeUsedMs: attempt.submittedAt ? attempt.submittedAt - attempt.startedAt : null,
    timeAllowedMs: attempt.deadline ? attempt.deadline - attempt.startedAt : null,
    complete: attempt.status === 'marked',
  };
}

export interface TopicInsight {
  topicId: Id; name: string; weight: number; normalisedWeight: number;
  mastery: MasteryEstimate; covered: boolean;
}

export interface Priority {
  kind: 'topic' | 'concept';
  id: Id; name: string; score: number; reasons: string[];
}

export interface SubjectAnalytics {
  subjectId: Id;
  /** Fraction of syllabus topics with at least one piece of assessment evidence. */
  coverage: { covered: number; total: number; fraction: number | null };
  /** Unweighted mean score across all marked questions (observed performance). */
  observed: number | null;
  topics: TopicInsight[];
  concepts: MasteryEstimate[];
  /** Weighted mean mastery across topics — only reported when coverage is at least 60% and every covered topic is estimated. */
  readiness: { status: 'insufficient' | 'estimated'; value: number | null; low: number | null; high: number | null; reason: string };
  /** Retention signal: change between evidence older than 21 days and recent evidence on the same topics. */
  retention: { status: 'insufficient' | 'estimated'; earlier: number | null; recent: number | null; reason: string };
  byType: AccuracyRow[];
  byDifficulty: AccuracyRow[];
  byCognitiveLevel: AccuracyRow[];
  misconceptions: MisconceptionRow[];
  attempts: AttemptSummary[];
  completionRate: number | null;
  timeManagement: { meanFractionUsed: number | null; autoSubmitted: number };
  targetGap: { targetGrade: string; targetPercent: number | null; latestPercent: number | null } | null;
  priorities: Priority[];
  daysToExam: number | null;
  provisionalShare: number | null;
}

export interface PrerequisiteEdge { from: Id; to: Id; }

export function computeAnalytics(input: {
  subject: Subject;
  evidence: AssessmentEvidence[];
  attempts: ExamAttempt[];
  conceptNames: Record<Id, string>;
  prerequisites: PrerequisiteEdge[];
  options: MasteryOptions;
}): SubjectAnalytics {
  const { subject, options } = input;
  const evidence = input.evidence.filter(e => e.subjectId === subject.id);
  const unique = uniqueQuestions(evidence);
  const totalWeight = subject.topics.reduce((n, t) => n + Math.max(0, t.weight), 0);
  const topics: TopicInsight[] = subject.topics.map(t => {
    const list = uniqueQuestions(evidence.filter(e => e.topicId === t.id));
    return {
      topicId: t.id, name: t.name, weight: t.weight,
      normalisedWeight: totalWeight > 0 ? Math.max(0, t.weight) / totalWeight : subject.topics.length ? 1 / subject.topics.length : 0,
      mastery: estimateMastery(t.id, list, options), covered: list.length > 0,
    };
  });
  const conceptGroups = groupBy(evidence, e => e.conceptId);
  const conceptIds = new Set([...subject.conceptIds, ...conceptGroups.keys()]);
  const concepts = [...conceptIds].map(id => estimateMastery(id, uniqueQuestions(conceptGroups.get(id) ?? []), options));
  const covered = topics.filter(t => t.covered).length;
  const coverageFraction = topics.length ? covered / topics.length : null;

  let readiness: SubjectAnalytics['readiness'];
  const estimated = topics.filter(t => t.mastery.status === 'estimated');
  if (!topics.length) readiness = { status: 'insufficient', value: null, low: null, high: null, reason: 'Add syllabus topics to estimate readiness.' };
  else if ((coverageFraction ?? 0) < 0.6) readiness = { status: 'insufficient', value: null, low: null, high: null, reason: `Only ${covered} of ${topics.length} topics have been assessed (60% required).` };
  else if (estimated.length < covered) readiness = { status: 'insufficient', value: null, low: null, high: null, reason: 'Some assessed topics have too little evidence for an estimate.' };
  else {
    // Untested topics contribute an uninformed prior mean (0.5) with full uncertainty bounds (0..1).
    let value = 0, low = 0, high = 0;
    for (const t of topics) {
      const m = t.mastery;
      value += t.normalisedWeight * (m.mean ?? 0.5); low += t.normalisedWeight * (m.low ?? 0); high += t.normalisedWeight * (m.high ?? 1);
    }
    readiness = { status: 'estimated', value, low, high, reason: 'Topic-weighted mastery; untested topics count as unknown (0–100%).' };
  }

  const cutoff = options.now - 21 * DAY;
  const earlierList = unique.filter(e => e.at < cutoff), recentList = unique.filter(e => e.at >= cutoff);
  const sharedTopics = new Set(earlierList.map(e => e.topicId).filter(t => t && recentList.some(r => r.topicId === t)));
  const earlier = earlierList.filter(e => sharedTopics.has(e.topicId)), recent = recentList.filter(e => sharedTopics.has(e.topicId));
  const mean = (l: AssessmentEvidence[]) => l.length ? l.reduce((n, e) => n + e.score, 0) / l.length : null;
  const retention: SubjectAnalytics['retention'] = earlier.length >= 3 && recent.length >= 3
    ? { status: 'estimated', earlier: mean(earlier), recent: mean(recent), reason: 'Same topics, evidence older than 21 days versus the last 21 days.' }
    : { status: 'insufficient', earlier: null, recent: null, reason: 'Needs at least three questions on the same topics both before and within the last 21 days.' };

  const attempts = input.attempts.filter(a => a.subjectId === subject.id).sort((a, b) => a.startedAt - b.startedAt).map(a => summariseAttempt(a, subject));
  const marked = attempts.filter(a => a.complete);
  const started = input.attempts.filter(a => a.subjectId === subject.id && a.mode === 'exam');
  const finishedExams = started.filter(a => a.status !== 'in-progress');
  const timed = marked.filter(a => a.timeUsedMs !== null && a.timeAllowedMs);
  const daysToExam = subject.examDate ? Math.ceil((Date.parse(`${subject.examDate}T23:59:59`) - options.now) / DAY) : null;
  const targetBoundary = subject.gradeBoundaries.find(b => b.grade === subject.targetGrade);
  const latest = [...marked].reverse().find(a => a.mode === 'exam') ?? marked.at(-1);

  return {
    subjectId: subject.id,
    coverage: { covered, total: topics.length, fraction: coverageFraction },
    observed: mean(unique),
    topics, concepts, readiness, retention,
    byType: accuracyBy(evidence, e => e.questionType as QuestionType),
    byDifficulty: accuracyBy(evidence, e => (e.difficulty as Difficulty | null) ?? 'unspecified'),
    byCognitiveLevel: accuracyBy(evidence, e => e.cognitiveLevel ?? 'unspecified'),
    misconceptions: recurringMisconceptions(evidence),
    attempts,
    completionRate: started.length ? finishedExams.length / started.length : null,
    timeManagement: {
      meanFractionUsed: timed.length ? timed.reduce((n, a) => n + (a.timeUsedMs as number) / (a.timeAllowedMs as number), 0) / timed.length : null,
      autoSubmitted: input.attempts.filter(a => a.subjectId === subject.id && a.autoSubmitted).length,
    },
    targetGap: subject.targetGrade ? { targetGrade: subject.targetGrade, targetPercent: targetBoundary?.minPercent ?? null, latestPercent: latest?.percent ?? null } : null,
    priorities: prioritise({ topics, concepts, conceptNames: input.conceptNames, prerequisites: input.prerequisites, daysToExam, now: options.now }),
    daysToExam,
    provisionalShare: unique.length ? unique.filter(e => e.provisional).length / unique.length : null,
  };
}

/**
 * Revision priority (higher first). Each factor is shown to the learner as a reason.
 *   weakness   = 1 − posterior mean (untested topics use 0.5)
 *   evidence   = confidence multiplier: estimated 1.0, insufficient 0.6
 *   weighting  = normalised syllabus weight (topics) or 1/N (concepts)
 *   recency    = +0.15 when not assessed in the last 14 days
 *   prerequisite = +0.25 per weak dependent concept (foundational weakness)
 *   urgency    = ×1.25 within 14 days of the exam
 */
export function prioritise(input: {
  topics: TopicInsight[]; concepts: MasteryEstimate[]; conceptNames: Record<Id, string>;
  prerequisites: PrerequisiteEdge[]; daysToExam: number | null; now: Millis;
}): Priority[] {
  const urgency = input.daysToExam !== null && input.daysToExam >= 0 && input.daysToExam <= 14 ? 1.25 : 1;
  const out: Priority[] = [];
  const stale = (m: MasteryEstimate) => m.lastAssessedAt === null || input.now - m.lastAssessedAt > 14 * DAY;
  for (const t of input.topics) {
    const m = t.mastery, reasons: string[] = [];
    const weakness = 1 - (m.mean ?? 0.5);
    let score = t.normalisedWeight * weakness * (m.status === 'estimated' ? 1 : 0.6) * 3;
    if (!t.covered) reasons.push('Not yet assessed');
    else if (m.status === 'insufficient') reasons.push(`Limited evidence (${m.count} question${m.count === 1 ? '' : 's'})`);
    else reasons.push(`Estimated mastery ${Math.round((m.mean ?? 0) * 100)}% (90% interval ${Math.round((m.low ?? 0) * 100)}–${Math.round((m.high ?? 0) * 100)}%)`);
    if (t.normalisedWeight > 0) reasons.push(`${Math.round(t.normalisedWeight * 100)}% of syllabus weighting`);
    if (stale(m) && t.covered) { score += 0.15; reasons.push('Not assessed in the last 14 days'); }
    score *= urgency; if (urgency > 1) reasons.push('Exam within 14 days');
    out.push({ kind: 'topic', id: t.topicId, name: t.name, score, reasons });
  }
  const weak = new Set(input.concepts.filter(c => c.status === 'estimated' && (c.mean ?? 1) < 0.6).map(c => c.key));
  for (const c of input.concepts) {
    if (c.status !== 'estimated' || (c.mean ?? 1) >= 0.6) continue;
    const reasons = [`Estimated mastery ${Math.round((c.mean ?? 0) * 100)}% from ${c.count} question${c.count === 1 ? '' : 's'}`];
    let score = (1 - (c.mean ?? 0)) * (input.concepts.length ? 1 / Math.sqrt(input.concepts.length) : 1);
    const dependents = input.prerequisites.filter(e => e.from === c.key && weak.has(e.to)).length;
    if (dependents) { score += 0.25 * dependents; reasons.push(`Foundational: prerequisite of ${dependents} other weak concept${dependents === 1 ? '' : 's'}`); }
    if (stale(c)) { score += 0.15; reasons.push('Not assessed in the last 14 days'); }
    score *= urgency;
    out.push({ kind: 'concept', id: c.key, name: input.conceptNames[c.key] ?? c.key, score, reasons });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** Concepts that are weak AND are prerequisites of other weak concepts. */
export function foundationalWeaknesses(concepts: MasteryEstimate[], prerequisites: PrerequisiteEdge[], threshold = 0.6): Id[] {
  const weak = new Set(concepts.filter(c => c.status === 'estimated' && (c.mean ?? 1) < threshold).map(c => c.key));
  return [...weak].filter(id => prerequisites.some(e => e.from === id && weak.has(e.to)));
}

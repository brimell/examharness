import { linkImportedTopics } from '../core/known-topic-links.ts';
import { createHash, randomUUID } from 'node:crypto';
import type { BackendContext, GraphSnapshotLite, ModelSpec, TaskSnapshot } from './host.ts';
import type { Store } from './store.ts';
import {
  COGNITIVE_LEVELS, DIFFICULTIES, DOCUMENT_KINDS, QUESTION_TYPES,
  type AnswerValue, type AssessmentEvidence, type AttemptMode, type ChatAttachmentSummary,
  type ChatCreatedExamRef, type ChatCreatedSubjectRef, type ChatImportedDocRef, type ChatMessage,
  type ChatPendingAttachment, type CognitiveLevel, type Difficulty, type DocumentKind, type Exam,
  type ExamAttempt, type ExamConditions, type ExamHarnessState, type ExamSection, type ExamVersion,
  type FeedbackVerbosity, type GenerationJob, type GradeBoundary, type Id, type MarkingBehaviour,
  type MarkingJob, type MarkingResult, type MultiPartQuestion, type PluginSettings, type PracticeOptions,
  type Question, type QuestionType, type SourceDocument, type Subject, type SyllabusTopic,
} from '../core/types.ts';
import { aggregateParts, emptyResult, isBlank, markDeterministic } from '../core/marking.ts';
import {
  deadlineFor, examMaxMarks, findQuestion, isExpired, questionMarks, questionsOf, validateBoundaries,
} from '../core/exam.ts';
import { computeAnalytics, summariseAttempt } from '../core/analytics.ts';
import {
  chatBuilderResultSchema, draftFromModel, examResultSchema, markingResultSchema,
  validateChatBuilderResult, validateExamVersion, validateMarking,
} from '../core/schemas.ts';
import { buildExport, defaultConditions, mergeExport, parseExport } from '../core/state.ts';
import {
  CHAT_BUILDER_INSTRUCTIONS, chatBuilderPrompt, EXTRACTION_INSTRUCTIONS, extractionPrompt,
  GENERATION_INSTRUCTIONS, generationPrompt, markingInstructions, markingPrompt,
} from '../core/prompts.ts';
import { createExampleFixtures } from '../core/fixtures.ts';
import {
  redactExamVersion, sanitiseAttempt,
  type AppSnapshot, type ChatMessageView, type ExamSummaryView, type JobView,
} from '../core/dto.ts';

export const WORKER_GENERATE_EXAM = 'examharness-generate-exam-v1';
export const WORKER_EXTRACT_PAPER = 'examharness-extract-paper-v1';
export const WORKER_MARK_ANSWER = 'examharness-mark-answer-v1';
export const WORKER_CHAT_BUILDER = 'examharness-chat-builder-v1';

const MAX_PROMPT_DOC_CHARS = 36_000;
const MAX_STORED_CHAT_MESSAGES = 60;
function fail(msg: string): never {
  throw new Error(msg);
}
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const reqStr = (v: unknown, label: string): string => {
  if (typeof v !== 'string' || !v.trim()) fail(`${label} must not be blank.`);
  return v.trim();
};
const optStr = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

export function answerToText(question: Question, answer: AnswerValue | null | undefined): string {
  if (!answer || isBlank(answer)) return '';
  switch (answer.kind) {
    case 'choice':
      if (question.type === 'single-choice' || question.type === 'multiple-choice' || question.type === 'true-false') {
        return answer.optionIds
          .map(id => question.options.find(o => o.id === id)?.text ?? id)
          .join('; ');
      }
      return answer.optionIds.join(', ');
    case 'number':
      return answer.raw.trim() || (answer.value !== null ? String(answer.value) : '');
    case 'text':
      return answer.text;
    case 'blanks':
      return answer.values.map((v, i) => `Blank ${i + 1}: ${v}`).join('\n');
    case 'parts':
      if (question.type === 'multi-part') {
        return question.parts.map(p => `(${p.number}) ${answerToText(p, answer.parts[p.id])}`).join('\n');
      }
      return JSON.stringify(answer.parts);
  }
}

export function validateSettingsPatch(patch: unknown, current: PluginSettings): PluginSettings {
  if (!isObj(patch)) fail('Settings update must be an object.');
  const allowed = new Set([
    'defaultDurationMinutes', 'defaultQuestionCount', 'defaultTargetGrade', 'markingBehaviour',
    'numericalRelativeTolerance', 'defaultNegativeMarking', 'modelOverride', 'feedbackVerbosity',
    'autoSaveSeconds', 'evidenceHalfLifeDays', 'minEvidence',
  ]);
  for (const k of Object.keys(patch)) if (!allowed.has(k)) fail(`Unknown setting: ${k}`);
  const next: PluginSettings = { ...structuredClone(current), ...(patch as Partial<PluginSettings>) };
  if (!Number.isFinite(next.defaultDurationMinutes) || next.defaultDurationMinutes < 1 || next.defaultDurationMinutes > 1440) {
    fail('Default duration must be between 1 and 1440 minutes.');
  }
  if (!Number.isSafeInteger(next.defaultQuestionCount) || next.defaultQuestionCount < 1 || next.defaultQuestionCount > 200) {
    fail('Default question count must be an integer between 1 and 200.');
  }
  if (typeof next.defaultTargetGrade !== 'string' || next.defaultTargetGrade.length > 60) {
    fail('Invalid default target grade.');
  }
  if (!(['ai-when-needed', 'manual-only'] as readonly MarkingBehaviour[]).includes(next.markingBehaviour)) {
    fail('Invalid marking behaviour.');
  }
  if (!Number.isFinite(next.numericalRelativeTolerance) || next.numericalRelativeTolerance < 0 || next.numericalRelativeTolerance > 1) {
    fail('Numerical relative tolerance must be between 0 and 1.');
  }
  if (!isObj(next.defaultNegativeMarking) || typeof next.defaultNegativeMarking.enabled !== 'boolean' ||
      typeof next.defaultNegativeMarking.allowNegativeTotal !== 'boolean' ||
      !Number.isFinite(next.defaultNegativeMarking.penaltyFraction) ||
      next.defaultNegativeMarking.penaltyFraction < 0 || next.defaultNegativeMarking.penaltyFraction > 1) {
    fail('Invalid negative marking configuration.');
  }
  if (next.modelOverride !== null) {
    if (!isObj(next.modelOverride) || typeof next.modelOverride.provider !== 'string' || !next.modelOverride.provider ||
        typeof next.modelOverride.id !== 'string' || !next.modelOverride.id) {
      fail('Invalid model override.');
    }
    if (next.modelOverride.thinkingLevel !== undefined &&
        !['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(next.modelOverride.thinkingLevel)) {
      fail('Invalid thinking level.');
    }
  }
  if (!(['brief', 'standard', 'detailed'] as readonly FeedbackVerbosity[]).includes(next.feedbackVerbosity)) {
    fail('Invalid feedback verbosity.');
  }
  if (!Number.isFinite(next.autoSaveSeconds) || next.autoSaveSeconds < 1 || next.autoSaveSeconds > 120) {
    fail('Auto-save interval must be between 1 and 120 seconds.');
  }
  if (!Number.isFinite(next.evidenceHalfLifeDays) || next.evidenceHalfLifeDays < 1 || next.evidenceHalfLifeDays > 3650) {
    fail('Evidence half-life must be between 1 and 3650 days.');
  }
  if (!Number.isFinite(next.minEvidence) || next.minEvidence < 1 || next.minEvidence > 50) {
    fail('Minimum evidence threshold must be between 1 and 50.');
  }
  return next;
}

/** Rebuild assessment evidence rows for one marked attempt, replacing any older rows for that attempt. */
export function buildEvidenceForAttempt(attempt: ExamAttempt): AssessmentEvidence[] {
  if (attempt.status !== 'marked') return [];
  const at = attempt.submittedAt ?? Date.now();
  const rows: AssessmentEvidence[] = [];
  const emit = (q: Question, r: MarkingResult | undefined, inheritedTopics: Id[], inheritedConcepts: Id[]) => {
    if (!r) return;
    if (q.type === 'multi-part') {
      q.parts.forEach((part, idx) => {
        const partRes = r.parts?.[idx] ?? attempt.results[part.id];
        emit(part, partRes, q.topicIds.length ? q.topicIds : inheritedTopics, q.conceptIds.length ? q.conceptIds : inheritedConcepts);
      });
      return;
    }
    const score = r.max > 0 ? Math.min(1, Math.max(0, r.awarded / r.max)) : (r.correct === true ? 1 : 0);
    const topics = q.topicIds.length ? q.topicIds : inheritedTopics;
    const concepts = [...new Set([...q.conceptIds, ...r.conceptIds, ...inheritedConcepts])];
    const pairs: { topicId: Id | null; conceptId: Id | null }[] = [];
    if (!topics.length && !concepts.length) {
      pairs.push({ topicId: null, conceptId: null });
    } else {
      for (const topicId of (topics.length ? topics : [null])) {
        for (const conceptId of (concepts.length ? concepts : [null])) {
          pairs.push({ topicId, conceptId });
        }
      }
    }
    for (const pair of pairs) {
      rows.push({
        id: randomUUID(),
        attemptId: attempt.id,
        subjectId: attempt.subjectId,
        questionId: q.id,
        conceptId: pair.conceptId,
        topicId: pair.topicId,
        questionType: q.type,
        difficulty: q.difficulty,
        cognitiveLevel: q.cognitiveLevel,
        score,
        marks: r.max,
        provisional: r.provisional && r.overrides.length === 0,
        at,
        misconceptions: [...r.misconceptions],
      });
    }
  };
  for (const q of questionsOf(attempt.exam)) {
    emit(q, attempt.results[q.id], [], []);
  }
  return rows;
}

const DEFAULT_BOUNDARIES: readonly GradeBoundary[] = [
  { grade: 'A', minPercent: 70 },
  { grade: 'B', minPercent: 60 },
  { grade: 'C', minPercent: 50 },
  { grade: 'D', minPercent: 40 },
  { grade: 'F', minPercent: 0 },
];

export interface ExamHarnessService {
  snapshot(now?: number): AppSnapshot;
  safeGraph(): GraphSnapshotLite;
  hasActiveExamAttempt(subjectId?: string, examId?: string): boolean;
  resolveModel(): Promise<{ spec: ModelSpec; name: string }>;
  reconcile(now?: number): void;
  saveSettings(patch: unknown): AppSnapshot;
  saveSubject(input: unknown): AppSnapshot;
  linkKnownTopicConcepts(input: unknown): AppSnapshot;
  deleteSubject(input: unknown): AppSnapshot;
  importDocument(input: unknown): { state: AppSnapshot; document: SourceDocument; duplicate: boolean };
  readDocument(input: unknown): { id: string; markdown: string };
  deleteDocument(input: unknown): AppSnapshot;
  saveExam(input: unknown): { state: AppSnapshot; examId: string };
  archiveExam(input: unknown): AppSnapshot;
  deleteExam(input: unknown): AppSnapshot;
  startExamGeneration(input: unknown, purpose?: 'user' | 'background'): Promise<{ state: AppSnapshot; jobId?: string; examId?: string }>;
  startPaperExtraction(input: unknown): Promise<{ state: AppSnapshot; jobId: string }>;
  acceptJobDraft(input: unknown): { state: AppSnapshot; examId: string };
  cancelJob(input: unknown): AppSnapshot;
  discardJob(input: unknown): AppSnapshot;
  sendChatMessage(input: unknown): Promise<{ state: AppSnapshot; messageId: string; userMessageId: string }>;
  cancelChatMessage(input: unknown): AppSnapshot;
  clearChatHistory(): AppSnapshot;
  createTargetedExam(input: unknown): { state: AppSnapshot; examId: string };
  startAttempt(input: unknown, now?: number): { state: AppSnapshot; attemptId: string };
  saveResponse(input: unknown, now?: number): AppSnapshot;
  checkPracticeQuestion(input: unknown, now?: number): Promise<AppSnapshot>;
  submitAttempt(input: unknown, now?: number): Promise<AppSnapshot>;
  abandonAttempt(input: unknown): AppSnapshot;
  retryMarking(input: unknown): Promise<AppSnapshot>;
  overrideMark(input: unknown, now?: number): AppSnapshot;
  loadExampleFixtures(): AppSnapshot;
  exportData(input: unknown): unknown;
  importData(input: unknown): { state: AppSnapshot; added: Record<string, number>; skipped: Record<string, number> };
  dispose(): void;
}

export function createExamHarnessService(ctx: BackendContext, store: Store, clock: () => number = () => Date.now()): ExamHarnessService {
  let disposed = false;
  const observers = new Map<string, () => void>();
  const jobWarnings = new Map<string, string[]>();

  const alive = () => {
    if (disposed || ctx.signal.aborted) fail('ExamHarness is disabled.');
  };
  const notify = (topic = 'changed') => {
    if (!disposed && !ctx.signal.aborted) ctx.events.emit(topic);
  };
  const change = <T>(fn: (s: ExamHarnessState) => T, topic = 'changed'): T => {
    alive();
    const res = store.change(fn);
    notify(topic);
    return res;
  };

  function safeGraph(): GraphSnapshotLite {
    try {
      const g = ctx.learning.graph();
      if (g && Array.isArray(g.propositions)) {
        return {
          propositions: g.propositions,
          fileSources: g.fileSources ?? {},
          chains: Array.isArray(g.chains) ? g.chains : [],
          logicalEdges: Array.isArray(g.logicalEdges) ? g.logicalEdges : [],
          sessions: g.sessions ?? {},
          nodeSessions: g.nodeSessions ?? {},
        };
      }
    } catch {
      /* Graph unavailable; degrade gracefully without inventing nodes. */
    }
    return { propositions: [], logicalEdges: [], sessions: {}, nodeSessions: {} };
  }

  function knownConceptIds(graph = safeGraph()): Set<string> {
    return new Set(graph.propositions.map(p => p.id));
  }

  function requireSubject(s: ExamHarnessState, id: string): Subject {
    return s.subjects.find(sub => sub.id === id) ?? fail('Subject not found.');
  }

  function requireExam(s: ExamHarnessState, id: string): Exam {
    return s.exams.find(ex => ex.id === id) ?? fail('Examination not found.');
  }

  function requireAttempt(s: ExamHarnessState, id: string): ExamAttempt {
    return s.attempts.find(a => a.id === id) ?? fail('Examination attempt not found.');
  }

  function hasActiveExamAttempt(subjectId?: string, examId?: string): boolean {
    return store.get().attempts.some(a =>
      a.status === 'in-progress' &&
      a.mode === 'exam' &&
      (!subjectId || a.subjectId === subjectId) &&
      (!examId || a.examId === examId),
    );
  }

  async function resolveModel(): Promise<{ spec: ModelSpec; name: string }> {
    const catalog = await ctx.inference.catalog();
    alive();
    const override = store.get().settings.modelOverride;
    const pin = override
      ? { model: { provider: override.provider, id: override.id }, thinkingLevel: override.thinkingLevel }
      : (catalog.defaults ?? catalog.slots?.strong ?? catalog.slots?.cheap ?? null);
    if (!pin?.model) {
      fail('No model is configured in LearnHarness. Configure a default/slot model or choose a model override in ExamHarness Settings.');
    }
    const entry = catalog.models.find(m => m.provider === pin.model.provider && m.id === pin.model.id);
    if (!entry) {
      fail(`Configured model ${pin.model.provider}/${pin.model.id} is currently unavailable.`);
    }
    const thinkingLevel = pin.thinkingLevel && entry.supportedLevels.includes(pin.thinkingLevel)
      ? pin.thinkingLevel
      : undefined;
    return {
      spec: { provider: entry.provider, id: entry.id, ...(thinkingLevel ? { thinkingLevel } : {}) },
      name: entry.name,
    };
  }

  /* ------------------------------ Worker registration & watchers ------------------------------ */

  ctx.cleanup(ctx.workers.register({
    id: WORKER_GENERATE_EXAM,
    instructions: GENERATION_INSTRUCTIONS,
    resultSchema: examResultSchema,
    validateResult(result) {
      if (!isObj(result) || !Array.isArray(result.sections) || result.sections.length === 0) {
        throw new Error('Examination must include at least one section.');
      }
      const totalQuestions = result.sections.reduce((n: number, s: unknown) => n + (isObj(s) && Array.isArray(s.questions) ? s.questions.length : 0), 0);
      if (totalQuestions === 0) throw new Error('Generated examination must contain at least one question.');
    },
  }));

  ctx.cleanup(ctx.workers.register({
    id: WORKER_EXTRACT_PAPER,
    instructions: EXTRACTION_INSTRUCTIONS,
    resultSchema: examResultSchema,
    validateResult(result) {
      if (!isObj(result) || !Array.isArray(result.sections)) {
        throw new Error('Extracted paper must return a sections array.');
      }
    },
  }));

  ctx.cleanup(ctx.workers.register({
    id: WORKER_MARK_ANSWER,
    instructions: markingInstructions('standard'),
    resultSchema: markingResultSchema,
    validateResult(result) {
      if (!isObj(result) || typeof result.awardedMarks !== 'number' || !Number.isFinite(result.awardedMarks)) {
        throw new Error('awardedMarks must be a finite number.');
      }
    },
  }));

  ctx.cleanup(ctx.workers.register({
    id: WORKER_CHAT_BUILDER,
    instructions: CHAT_BUILDER_INSTRUCTIONS,
    resultSchema: chatBuilderResultSchema,
    validateResult(result) {
      validateChatBuilderResult(result);
    },
  }));

  function watchTask(taskId: string, onDone: (task: TaskSnapshot) => void) {
    if (observers.has(taskId)) return;
    let last = '';
    const unsub = ctx.workers.subscribe(taskId, snap => {
      const key = `${snap.status}:${snap.turns}:${snap.activity ?? ''}`;
      if (key !== last) {
        last = key;
        notify('worker-progress');
      }
    });
    observers.set(taskId, unsub);
    ctx.workers.wait(taskId, ctx.signal).then(() => {
      if (disposed || ctx.signal.aborted) return;
      observers.get(taskId)?.();
      observers.delete(taskId);
      onDone(ctx.workers.get(taskId));
    }).catch(() => {
      observers.get(taskId)?.();
      observers.delete(taskId);
    });
  }

  function applyGenerationTask(jobId: string, task: TaskSnapshot) {
    if (disposed || ctx.signal.aborted) return;
    change(s => {
      const job = s.jobs.find(j => j.id === jobId);
      if (!job || ['applied', 'succeeded', 'failed', 'cancelled', 'interrupted'].includes(job.status)) return;
      if (task.status !== 'succeeded') {
        job.status = task.status === 'cancelled' ? 'cancelled' : task.status === 'interrupted' ? 'interrupted' : 'failed';
        job.error = task.error?.message ?? `Worker ended with status ${task.status}.`;
        return;
      }
      const subject = s.subjects.find(sub => sub.id === job.subjectId);
      if (!subject) {
        job.status = 'failed';
        job.error = 'Target subject was deleted before generation finished.';
        return;
      }
      const cfg = isObj(job.config) ? job.config : {};
      try {
        const draftRes = draftFromModel(task.result, {
          subject,
          origin: job.kind === 'extract-paper' ? 'extracted' : 'generated',
          sourceDocumentId: typeof cfg.paperDocumentId === 'string' ? cfg.paperDocumentId : null,
          knownConceptIds: knownConceptIds(),
          defaultConditions: {
            ...defaultConditions(s.settings),
            ...(typeof cfg.durationMinutes === 'number' || cfg.durationMinutes === null ? { durationMinutes: cfg.durationMinutes as number | null } : {}),
            ...(isObj(cfg.negativeMarking) ? { negativeMarking: cfg.negativeMarking as unknown as ExamConditions['negativeMarking'] } : {}),
            ...(typeof cfg.permittedResources === 'string' ? { permittedResources: cfg.permittedResources } : {}),
          },
        });
        jobWarnings.set(job.id, draftRes.warnings);
        if (cfg.autoAccept === true && validateExamVersion(draftRes.exam, { forStart: true }).length === 0) {
          const now = clock();
          const examId = randomUUID();
          const ver = normaliseExamVersion(draftRes.exam, examId, 1, draftRes.exam.conditions, now);
          s.exams.push({
            id: examId,
            subjectId: job.subjectId,
            origin: job.kind === 'extract-paper' ? 'imported' : 'generated',
            createdAt: now,
            updatedAt: now,
            versions: [ver],
            archived: false,
          });
          job.draft = ver;
          job.examId = examId;
          job.status = 'applied';
          job.error = null;
        } else {
          job.draft = draftRes.exam;
          job.status = 'succeeded';
          job.error = null;
        }
      } catch (err) {
        job.status = 'failed';
        job.error = err instanceof Error ? err.message : String(err);
      }
    });
  }

  function importAttachmentForSubject(
    s: ExamHarnessState,
    subject: Subject,
    att: ChatPendingAttachment,
    now: number,
  ): ChatImportedDocRef {
    const fp = sha256(att.markdown);
    const existing = s.documents.find(d => d.subjectId === subject.id && d.fingerprint === fp);
    if (existing) {
      return { id: existing.id, subjectId: subject.id, name: existing.name, duplicate: true };
    }
    const id = randomUUID();
    const doc: SourceDocument = {
      id,
      subjectId: subject.id,
      name: att.name,
      kind: att.kind,
      fingerprint: fp,
      characters: att.markdown.length,
      notices: att.notices,
      importedAt: now,
    };
    store.writeDocument(id, att.markdown);
    s.documents.push(doc);
    if (!subject.documentIds.includes(id)) subject.documentIds.push(id);
    subject.updatedAt = now;
    return { id, subjectId: subject.id, name: doc.name, duplicate: false };
  }

  function applyChatTask(assistantMessageId: string, task: TaskSnapshot) {
    if (disposed || ctx.signal.aborted) return;
    change(s => {
      const msg = s.chatMessages.find(m => m.id === assistantMessageId);
      if (!msg || !['queued', 'running'].includes(msg.status)) return;
      const pendingAttachments = msg.pendingAttachments ? [...msg.pendingAttachments] : [];
      const saveAttachments = msg.saveAttachmentsAsDocuments !== false;
      delete msg.pendingAttachments;
      delete msg.saveAttachmentsAsDocuments;

      if (task.status !== 'succeeded') {
        msg.status = task.status === 'cancelled' ? 'cancelled' : task.status === 'interrupted' ? 'interrupted' : 'failed';
        msg.error = task.error?.message ?? `Worker ended with status ${task.status}.`;
        if (!msg.text) {
          msg.text = msg.status === 'cancelled'
            ? 'Cancelled.'
            : `Could not complete generation: ${msg.error}`;
        }
        return;
      }

      try {
        const parsed = validateChatBuilderResult(task.result);
        const now = clock();
        const knownConcepts = knownConceptIds();
        const createdSubjects: ChatCreatedSubjectRef[] = [];
        const createdExams: ChatCreatedExamRef[] = [];
        const importedDocuments: ChatImportedDocRef[] = [];
        const warnings: string[] = [];
        const turnSubjects: Subject[] = [];

        // 1. Create or update requested subjects
        for (const rawSub of parsed.subjects ?? []) {
          const name = optStr(rawSub.name).trim();
          if (!name) continue;
          const requestedExistingId = optStr(rawSub.existingSubjectId).trim();
          const existing = (requestedExistingId ? s.subjects.find(x => x.id === requestedExistingId) : undefined)
            ?? (rawSub.action === 'update'
              ? s.subjects.find(x => x.name.trim().toLowerCase() === name.toLowerCase())
              : undefined);

          const examDateRaw = optStr(rawSub.examDate).trim();
          const examDate = /^\d{4}-\d{2}-\d{2}$/.test(examDateRaw) ? examDateRaw : (existing?.examDate ?? null);
          const conceptIds = [...new Set((rawSub.conceptIds ?? []).filter((c): c is string => typeof c === 'string' && knownConcepts.has(c)))];

          const rawTopics = Array.isArray(rawSub.topics) ? rawSub.topics : [];
          const topics: SyllabusTopic[] = rawTopics
            .filter(t => isObj(t) && typeof t.name === 'string' && t.name.trim().length > 0)
            .map(t => {
              const tName = String(t.name).trim();
              const prevTopic = existing?.topics.find(et => et.name.trim().toLowerCase() === tName.toLowerCase());
              const weight = typeof t.weight === 'number' && Number.isFinite(t.weight) && t.weight >= 0 ? t.weight : (prevTopic?.weight ?? 10);
              const tConcepts = Array.isArray(t.conceptIds)
                ? [...new Set(t.conceptIds.filter((c): c is string => typeof c === 'string' && knownConcepts.has(c)))]
                : (prevTopic?.conceptIds ?? []);
              const objectives = Array.isArray(t.learningObjectives)
                ? t.learningObjectives.filter((o): o is string => typeof o === 'string' && o.trim().length > 0).map(o => o.trim())
                : (prevTopic?.learningObjectives ?? []);
              return {
                id: prevTopic?.id ?? randomUUID(),
                name: tName,
                description: optStr(t.description, prevTopic?.description ?? '').trim(),
                weight,
                conceptIds: tConcepts,
                learningObjectives: objectives,
                alreadyKnown: prevTopic?.alreadyKnown ?? false,
              };
            });

          // Topic links also belong in the subject’s associated-concepts list.
          for (const id of new Set((topics.length ? topics : existing?.topics ?? []).flatMap(t => t.conceptIds))) {
            if (knownConcepts.has(id) && !conceptIds.includes(id)) conceptIds.push(id);
          }

          let boundaries: GradeBoundary[] = existing ? structuredClone(existing.gradeBoundaries) : structuredClone(DEFAULT_BOUNDARIES) as GradeBoundary[];
          if (Array.isArray(rawSub.gradeBoundaries) && rawSub.gradeBoundaries.length > 0) {
            const candidate = rawSub.gradeBoundaries.map(b => ({
              grade: optStr(b.grade).trim(),
              minPercent: Number(b.minPercent),
            })).filter(b => b.grade.length > 0 && Number.isFinite(b.minPercent));
            if (candidate.length > 0 && validateBoundaries(candidate) === null) {
              boundaries = candidate.sort((a, b) => b.minPercent - a.minPercent);
            }
          }

          if (existing) {
            existing.name = name;
            if (optStr(rawSub.description).trim()) existing.description = optStr(rawSub.description).trim();
            existing.examDate = examDate;
            if (optStr(rawSub.targetGrade).trim()) existing.targetGrade = optStr(rawSub.targetGrade).trim();
            if (optStr(rawSub.assessmentStructure).trim()) existing.assessmentStructure = optStr(rawSub.assessmentStructure).trim();
            if (topics.length) existing.topics = topics;
            existing.gradeBoundaries = boundaries;
            if (conceptIds.length) existing.conceptIds = [...new Set([...existing.conceptIds, ...conceptIds])];
            existing.updatedAt = now;
            turnSubjects.push(existing);
            createdSubjects.push({ id: existing.id, name: existing.name, action: 'updated', topicCount: existing.topics.length });
          } else {
            const created: Subject = {
              id: randomUUID(),
              name,
              description: optStr(rawSub.description).trim(),
              examDate,
              targetGrade: optStr(rawSub.targetGrade, s.settings.defaultTargetGrade).trim(),
              topics,
              assessmentStructure: optStr(rawSub.assessmentStructure).trim(),
              gradeBoundaries: boundaries,
              conceptIds,
              documentIds: [],
              createdAt: now,
              updatedAt: now,
            };
            s.subjects.push(created);
            turnSubjects.push(created);
            createdSubjects.push({ id: created.id, name: created.name, action: 'created', topicCount: created.topics.length });
          }
        }

        const resolveExamTargetSubject = (subjectIdHint: string, subjectNameHint: string, fallbackTitle: string): Subject => {
          if (subjectIdHint) {
            const byId = s.subjects.find(x => x.id === subjectIdHint);
            if (byId) return byId;
          }
          if (subjectNameHint) {
            const lower = subjectNameHint.toLowerCase();
            const fromTurn = turnSubjects.find(x => x.name.trim().toLowerCase() === lower);
            if (fromTurn) return fromTurn;
            const fromExisting = s.subjects.find(x => x.name.trim().toLowerCase() === lower);
            if (fromExisting) return fromExisting;
          }
          if (turnSubjects[0]) return turnSubjects[0];
          const autoCreated: Subject = {
            id: randomUUID(),
            name: subjectNameHint || fallbackTitle || 'Generated Subject',
            description: '',
            examDate: null,
            targetGrade: s.settings.defaultTargetGrade,
            topics: [],
            assessmentStructure: '',
            gradeBoundaries: structuredClone(DEFAULT_BOUNDARIES) as GradeBoundary[],
            conceptIds: [],
            documentIds: [],
            createdAt: now,
            updatedAt: now,
          };
          s.subjects.push(autoCreated);
          turnSubjects.push(autoCreated);
          createdSubjects.push({ id: autoCreated.id, name: autoCreated.name, action: 'created', topicCount: 0 });
          return autoCreated;
        };

        // 2. Persist attached source documents onto the primary target/created subject when enabled
        const docIdBySubject = new Map<string, string>();
        if (saveAttachments && pendingAttachments.length > 0) {
          let docTarget: Subject | undefined = turnSubjects[0];
          if (!docTarget && (parsed.exams?.length ?? 0) > 0) {
            const firstEx = parsed.exams![0]!;
            docTarget = resolveExamTargetSubject(optStr(firstEx.subjectId).trim(), optStr(firstEx.subjectName).trim(), optStr(firstEx.title).trim());
          }
          if (docTarget) {
            for (const att of pendingAttachments) {
              const imported = importAttachmentForSubject(s, docTarget, att, now);
              importedDocuments.push(imported);
              if (!docIdBySubject.has(docTarget.id)) docIdBySubject.set(docTarget.id, imported.id);
            }
          }
        }

        // 3. Create requested examinations directly in Exam Library
        for (const rawEx of parsed.exams ?? []) {
          const targetSub = resolveExamTargetSubject(
            optStr(rawEx.subjectId).trim(),
            optStr(rawEx.subjectName).trim(),
            optStr(rawEx.title).trim(),
          );
          const draft = draftFromModel(rawEx, {
            subject: targetSub,
            origin: 'generated',
            sourceDocumentId: docIdBySubject.get(targetSub.id) ?? null,
            knownConceptIds: knownConcepts,
            defaultConditions: defaultConditions(s.settings),
          });
          warnings.push(...draft.warnings);
          const examId = randomUUID();
          const ver = normaliseExamVersion(draft.exam, examId, 1, draft.exam.conditions, now);
          const startErrs = validateExamVersion(ver, { forStart: true });
          if (startErrs.length) fail(`Generated examination "${ver.title}" is incomplete: ${startErrs.join(' ')}`);
          s.exams.push({
            id: examId,
            subjectId: targetSub.id,
            origin: 'generated',
            createdAt: now,
            updatedAt: now,
            versions: [ver],
            archived: false,
          });
          createdExams.push({
            id: examId,
            subjectId: targetSub.id,
            subjectName: targetSub.name,
            title: ver.title,
            questionCount: questionsOf(ver).length,
            totalMarks: examMaxMarks(ver),
          });
        }

        const fallbackSummary: string[] = [];
        if (createdSubjects.length) {
          fallbackSummary.push(`Subjects: ${createdSubjects.map(cs => `${cs.action} **${cs.name}** (${cs.topicCount} topics)`).join(', ')}.`);
        }
        if (createdExams.length) {
          fallbackSummary.push(`Examinations: ${createdExams.map(ce => `**${ce.title}** (${ce.questionCount} questions, ${ce.totalMarks} marks)`).join(', ')}.`);
        }

        msg.text = optStr(parsed.reply).trim() || fallbackSummary.join('\n\n') || 'Completed.';
        msg.createdSubjects = createdSubjects;
        msg.createdExams = createdExams;
        msg.importedDocuments = importedDocuments;
        msg.warnings = warnings;
        msg.status = 'succeeded';
        msg.error = null;
      } catch (err) {
        msg.status = 'failed';
        msg.error = err instanceof Error ? err.message : String(err);
        if (!msg.text) msg.text = `Could not apply generated data: ${msg.error}`;
      }
    });
  }

  function refreshParentMultiPart(attempt: ExamAttempt) {
    for (const q of questionsOf(attempt.exam)) {
      if (q.type !== 'multi-part') continue;
      const partResults = q.parts.map(p => attempt.results[p.id]);
      if (partResults.every((r): r is MarkingResult => !!r && r.method !== 'pending')) {
        attempt.results[q.id] = aggregateParts(q, partResults);
      }
    }
  }

  function finaliseAttemptIfReady(s: ExamHarnessState, attempt: ExamAttempt) {
    refreshParentMultiPart(attempt);
    if (attempt.status === 'in-progress') return;
    const activeJobs = attempt.markingJobs.some(j => j.status === 'pending' || j.status === 'running');
    if (!activeJobs) {
      attempt.status = 'marked';
      s.evidence = s.evidence.filter(e => e.attemptId !== attempt.id);
      s.evidence.push(...buildEvidenceForAttempt(attempt));
    } else {
      attempt.status = 'marking';
    }
  }

  function applyMarkingTask(attemptId: string, questionId: string, task: TaskSnapshot) {
    if (disposed || ctx.signal.aborted) return;
    change(s => {
      const attempt = s.attempts.find(a => a.id === attemptId);
      if (!attempt) return;
      const job = attempt.markingJobs.find(j => j.questionId === questionId && (j.taskId === task.id || j.requestId === task.requestId));
      if (!job || job.status === 'applied') return;
      const question = findQuestion(attempt.exam, questionId);
      if (!question) {
        job.status = 'failed';
        job.error = 'Question not found.';
        finaliseAttemptIfReady(s, attempt);
        return;
      }
      if (task.status !== 'succeeded') {
        job.status = 'failed';
        job.error = task.error?.message ?? `Marking ${task.status}.`;
        const pending = emptyResult(question, 'pending');
        pending.error = job.error;
        pending.manualReviewAdvised = true;
        pending.explanation = `AI marking did not complete (${job.error}). Retry AI marking or enter marks manually.`;
        attempt.results[questionId] = pending;
        finaliseAttemptIfReady(s, attempt);
        return;
      }
      try {
        attempt.results[questionId] = validateMarking(task.result, question, knownConceptIds());
        job.status = 'applied';
        job.error = null;
      } catch (err) {
        job.status = 'failed';
        job.error = err instanceof Error ? err.message : String(err);
        const pending = emptyResult(question, 'pending');
        pending.error = job.error;
        pending.manualReviewAdvised = true;
        pending.explanation = `Malformed marking output (${job.error}). Retry AI marking or assign marks manually.`;
        attempt.results[questionId] = pending;
      }
      finaliseAttemptIfReady(s, attempt);
    });
  }

  function leafQuestionsNeedingSemanticMarking(attempt: ExamAttempt): { question: Question; answerText: string }[] {
    const options = {
      negativeMarking: attempt.exam.conditions.negativeMarking,
      relativeTolerance: store.get().settings.numericalRelativeTolerance,
    };
    const needed: { question: Question; answerText: string }[] = [];
    for (const q of questionsOf(attempt.exam)) {
      const resp = attempt.responses[q.id]?.answer ?? null;
      if (q.type === 'multi-part') {
        for (const part of q.parts) {
          if (attempt.results[part.id] && attempt.results[part.id]?.method !== 'pending') continue;
          const partAns = resp?.kind === 'parts' ? (resp.parts[part.id] ?? null) : null;
          const det = markDeterministic(part, partAns, options);
          if (!det) needed.push({ question: part, answerText: answerToText(part, partAns) });
        }
      } else {
        if (attempt.results[q.id] && attempt.results[q.id]?.method !== 'pending') continue;
        const det = markDeterministic(q, resp, options);
        if (!det) needed.push({ question: q, answerText: answerToText(q, resp) });
      }
    }
    return needed;
  }

  async function dispatchSemanticMarking(attemptId: string, onlyQuestionIds?: Set<string>): Promise<void> {
    const s0 = store.get();
    const attempt0 = s0.attempts.find(a => a.id === attemptId);
    if (!attempt0) return;
    if (s0.settings.markingBehaviour === 'manual-only') {
      change(s => {
        const a = requireAttempt(s, attemptId);
        for (const { question } of leafQuestionsNeedingSemanticMarking(a)) {
          if (onlyQuestionIds && !onlyQuestionIds.has(question.id)) continue;
          const r = emptyResult(question, 'pending');
          r.manualReviewAdvised = true;
          r.explanation = 'Manual-only marking is enabled in settings. Review the rubric and enter marks manually.';
          a.results[question.id] = r;
        }
        finaliseAttemptIfReady(s, a);
      });
      return;
    }

    const targets = leafQuestionsNeedingSemanticMarking(attempt0).filter(t => !onlyQuestionIds || onlyQuestionIds.has(t.question.id));
    if (!targets.length) {
      change(s => finaliseAttemptIfReady(s, requireAttempt(s, attemptId)));
      return;
    }

    let resolved: { spec: ModelSpec; name: string } | null = null;
    let modelError: string | null = null;
    try {
      resolved = await resolveModel();
    } catch (err) {
      modelError = err instanceof Error ? err.message : String(err);
    }
    if (disposed || ctx.signal.aborted) return;

    if (!resolved) {
      change(s => {
        const a = requireAttempt(s, attemptId);
        for (const { question } of targets) {
          a.markingJobs = a.markingJobs.filter(j => j.questionId !== question.id);
          a.markingJobs.push({ questionId: question.id, requestId: randomUUID(), taskId: null, status: 'failed', error: modelError });
          const r = emptyResult(question, 'pending');
          r.error = modelError;
          r.manualReviewAdvised = true;
          r.explanation = `AI marking unavailable (${modelError}). Configure a model and retry, or override marks manually.`;
          a.results[question.id] = r;
        }
        finaliseAttemptIfReady(s, a);
      });
      return;
    }

    const graph = safeGraph();
    const subject = store.get().subjects.find(sub => sub.id === attempt0.subjectId);
    const allowedConcepts = graph.propositions
      .filter(p => !subject?.conceptIds.length || subject.conceptIds.includes(p.id))
      .slice(0, 60)
      .map(p => ({ id: p.id, name: p.name }));

    const queued: { questionId: string; requestId: string; prompt: string }[] = [];
    change(s => {
      const a = requireAttempt(s, attemptId);
      for (const { question, answerText } of targets) {
        let sourceMaterial = '';
        for (const ref of question.sources) {
          const md = store.readDocument(ref.documentId);
          if (md) sourceMaterial += `\n[${ref.locator}]\n${md.slice(0, 6000)}\n`;
        }
        const requestId = randomUUID();
        const verbosityNote = `Feedback verbosity preference: ${s.settings.feedbackVerbosity}.`;
        const prompt = `${verbosityNote}\n\n${markingPrompt({
          question,
          answerText,
          instructions: a.exam.instructions,
          concepts: allowedConcepts,
          sourceMaterial: sourceMaterial.slice(0, 12_000),
        })}`;
        a.markingJobs = a.markingJobs.filter(j => j.questionId !== question.id);
        a.markingJobs.push({ questionId: question.id, requestId, taskId: null, status: 'pending', error: null });
        const placeholder = emptyResult(question, 'pending');
        placeholder.explanation = 'AI marking in progress…';
        a.results[question.id] = placeholder;
        queued.push({ questionId: question.id, requestId, prompt });
      }
      a.status = a.status === 'in-progress' ? 'in-progress' : 'marking';
    });

    for (const item of queued) {
      if (disposed || ctx.signal.aborted) return;
      try {
        const snap = ctx.workers.start(WORKER_MARK_ANSWER, {
          requestId: item.requestId,
          input: { attemptId, questionId: item.questionId },
          prompt: item.prompt,
          model: resolved.spec,
          purpose: 'user',
          maxTurns: 4,
          timeoutMs: 120_000,
          options: { timeoutMs: 90_000, maxRetries: 1 },
        });
        change(s => {
          const a = s.attempts.find(x => x.id === attemptId);
          const job = a?.markingJobs.find(j => j.requestId === item.requestId);
          if (job) { job.taskId = snap.id; job.status = 'running'; }
        });
        watchTask(snap.id, done => applyMarkingTask(attemptId, item.questionId, done));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        change(s => {
          const a = s.attempts.find(x => x.id === attemptId);
          if (!a) return;
          const job = a.markingJobs.find(j => j.requestId === item.requestId);
          if (job) { job.status = 'failed'; job.error = msg; }
          const q = findQuestion(a.exam, item.questionId);
          if (q) {
            const r = emptyResult(q, 'pending');
            r.error = msg;
            r.manualReviewAdvised = true;
            r.explanation = `AI marking could not start (${msg}). Retry or mark manually.`;
            a.results[item.questionId] = r;
          }
          finaliseAttemptIfReady(s, a);
        });
      }
    }
  }

  function runDeterministicSubmission(s: ExamHarnessState, attempt: ExamAttempt, submittedAt: number, autoSubmitted: boolean) {
    attempt.submittedAt = submittedAt;
    attempt.autoSubmitted = autoSubmitted;
    attempt.status = 'submitted';
    const options = {
      negativeMarking: attempt.exam.conditions.negativeMarking,
      relativeTolerance: s.settings.numericalRelativeTolerance,
    };
    for (const q of questionsOf(attempt.exam)) {
      const ans = attempt.responses[q.id]?.answer ?? null;
      if (q.type === 'multi-part') {
        const partResults: (MarkingResult | null)[] = q.parts.map(part => {
          const pAns = ans?.kind === 'parts' ? (ans.parts[part.id] ?? null) : null;
          const det = markDeterministic(part, pAns, options);
          if (det) attempt.results[part.id] = det;
          return det;
        });
        if (partResults.every((r): r is MarkingResult => r !== null)) {
          attempt.results[q.id] = aggregateParts(q, partResults);
        }
      } else {
        const det = markDeterministic(q, ans, options);
        if (det) attempt.results[q.id] = det;
      }
    }
  }

  function expireOverdueAttempts(now = clock()): string[] {
    const overdue = store.get().attempts.filter(a => a.mode === 'exam' && isExpired(a, now)).map(a => a.id);
    if (!overdue.length) return [];
    change(s => {
      for (const id of overdue) {
        const a = s.attempts.find(x => x.id === id);
        if (a && isExpired(a, now)) {
          runDeterministicSubmission(s, a, a.deadline ?? now, true);
          finaliseAttemptIfReady(s, a);
        }
      }
    });
    for (const id of overdue) {
      void dispatchSemanticMarking(id);
    }
    return overdue;
  }

  function reconcile(now = clock()) {
    alive();
    expireOverdueAttempts(now);
    const tasks = ctx.workers.list();
    for (const job of store.get().jobs) {
      if (!['queued', 'running'].includes(job.status)) continue;
      const t = tasks.find(x => x.id === job.taskId || x.requestId === job.requestId);
      if (!t) {
        change(s => {
          const j = s.jobs.find(x => x.id === job.id);
          if (j && ['queued', 'running'].includes(j.status)) {
            j.status = 'interrupted';
            j.error = 'Worker record not found after restart.';
          }
        });
      } else if (['succeeded', 'failed', 'cancelled', 'interrupted'].includes(t.status)) {
        applyGenerationTask(job.id, t);
      } else {
        watchTask(t.id, done => applyGenerationTask(job.id, done));
      }
    }
    for (const msg of store.get().chatMessages ?? []) {
      if (msg.role !== 'assistant' || !['queued', 'running'].includes(msg.status)) continue;
      const t = tasks.find(x => (msg.taskId && x.id === msg.taskId) || (msg.requestId && x.requestId === msg.requestId));
      if (!t) {
        change(s => {
          const m = s.chatMessages.find(x => x.id === msg.id);
          if (m && ['queued', 'running'].includes(m.status)) {
            m.status = 'interrupted';
            m.error = 'Worker record not found after restart.';
            m.text = m.text || 'Generation was interrupted by a restart.';
            delete m.pendingAttachments;
            delete m.saveAttachmentsAsDocuments;
          }
        });
      } else if (['succeeded', 'failed', 'cancelled', 'interrupted'].includes(t.status)) {
        applyChatTask(msg.id, t);
      } else {
        watchTask(t.id, done => applyChatTask(msg.id, done));
      }
    }
    for (const attempt of store.get().attempts) {
      for (const mj of attempt.markingJobs) {
        if (!['pending', 'running'].includes(mj.status)) continue;
        const t = tasks.find(x => x.id === mj.taskId || x.requestId === mj.requestId);
        if (!t) {
          change(s => {
            const a = s.attempts.find(x => x.id === attempt.id);
            const j = a?.markingJobs.find(x => x.requestId === mj.requestId);
            if (a && j) {
              j.status = 'failed';
              j.error = 'Marking interrupted before completion.';
              const q = findQuestion(a.exam, j.questionId);
              if (q) {
                const r = emptyResult(q, 'pending');
                r.error = j.error;
                r.manualReviewAdvised = true;
                r.explanation = 'AI marking was interrupted. Retry AI marking or enter marks manually.';
                a.results[j.questionId] = r;
              }
              finaliseAttemptIfReady(s, a);
            }
          });
        } else if (['succeeded', 'failed', 'cancelled', 'interrupted'].includes(t.status)) {
          applyMarkingTask(attempt.id, mj.questionId, t);
        } else {
          watchTask(t.id, done => applyMarkingTask(attempt.id, mj.questionId, done));
        }
      }
    }
  }

  /* ------------------------------ Snapshot projection ------------------------------ */

  function snapshot(now = clock()): AppSnapshot {
    alive();
    expireOverdueAttempts(now);
    const s = store.get();
    const graph = safeGraph();
    const conceptNames = Object.fromEntries(graph.propositions.map(p => [p.id, p.name]));
    const analytics: AppSnapshot['analytics'] = {};
    for (const subject of s.subjects) {
      analytics[subject.id] = computeAnalytics({
        subject,
        evidence: s.evidence,
        attempts: s.attempts,
        conceptNames,
        prerequisites: graph.logicalEdges,
        options: {
          halfLifeDays: s.settings.evidenceHalfLifeDays,
          minEvidence: s.settings.minEvidence,
          now,
        },
      });
    }
    const exams: ExamSummaryView[] = s.exams.map(ex => {
      const latest = ex.versions[ex.versions.length - 1] as ExamVersion;
      const locked = hasActiveExamAttempt(undefined, ex.id);
      return {
        id: ex.id,
        subjectId: ex.subjectId,
        origin: ex.origin,
        createdAt: ex.createdAt,
        updatedAt: ex.updatedAt,
        archived: ex.archived,
        versionCount: ex.versions.length,
        hasActiveExamAttempt: locked,
        latestVersion: locked ? redactExamVersion(latest, { keepHint: false }) : latest,
      };
    });
    const attemptSummaries: AppSnapshot['attemptSummaries'] = {};
    const attempts = s.attempts.map(a => {
      const sub = s.subjects.find(x => x.id === a.subjectId);
      attemptSummaries[a.id] = summariseAttempt(a, sub);
      return sanitiseAttempt(a);
    });
    const liveTasks = new Map(ctx.workers.list().map(t => [t.id, t]));
    const jobs: JobView[] = s.jobs.slice(-30).map(j => {
      const task = j.taskId ? liveTasks.get(j.taskId) : undefined;
      const { config: _cfg, ...rest } = j;
      return {
        ...rest,
        warnings: jobWarnings.get(j.id) ?? [],
        ...(task?.activity ? { activity: task.activity } : {}),
      };
    });
    const chatMessages: ChatMessageView[] = (s.chatMessages ?? []).slice(-MAX_STORED_CHAT_MESSAGES).map(m => {
      const task = m.taskId ? liveTasks.get(m.taskId) : undefined;
      const { pendingAttachments: _pa, saveAttachmentsAsDocuments: _sad, ...rest } = m;
      return {
        ...rest,
        ...(task?.activity ? { activity: task.activity } : {}),
      };
    });
    return {
      revision: s.revision,
      now,
      settings: s.settings,
      subjects: s.subjects,
      documents: s.documents,
      exams,
      attempts,
      attemptSummaries,
      analytics,
      evidenceCount: s.evidence.length,
      jobs,
      chatMessages,
      graph: {
        concepts: graph.propositions.map(p => ({
          id: p.id,
          name: p.name,
          statement: p.statement,
          sessionIds: graph.nodeSessions?.[p.id] ?? [],
        })),
        prerequisites: graph.logicalEdges,
        sessions: Object.entries(graph.sessions ?? {}).map(([id, title]) => ({ id, title })),
      },
    };
  }

  /* ------------------------------ Operations ------------------------------ */

  function saveSettings(patch: unknown): AppSnapshot {
    change(s => {
      s.settings = validateSettingsPatch(patch, s.settings);
    });
    return snapshot();
  }

  function parseTopics(raw: unknown): SyllabusTopic[] {
    if (!Array.isArray(raw)) return [];
    return raw.map((item, idx) => {
      if (!isObj(item)) fail(`Topic ${idx + 1} is invalid.`);
      const name = reqStr(item.name, `Topic ${idx + 1} name`);
      const weight = typeof item.weight === 'number' && Number.isFinite(item.weight) && item.weight >= 0 ? item.weight : 1;
      return {
        id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : randomUUID(),
        name,
        description: optStr(item.description).trim(),
        weight,
        alreadyKnown: item.alreadyKnown === true,
        conceptIds: Array.isArray(item.conceptIds) ? item.conceptIds.filter((x): x is string => typeof x === 'string') : [],
        learningObjectives: Array.isArray(item.learningObjectives)
          ? item.learningObjectives.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map(x => x.trim())
          : [],
      };
    });
  }

  function parseBoundaries(raw: unknown): GradeBoundary[] {
    if (!Array.isArray(raw)) return [];
    const list: GradeBoundary[] = raw.map((item, idx) => {
      if (!isObj(item)) fail(`Grade boundary ${idx + 1} is invalid.`);
      const grade = reqStr(item.grade, `Boundary ${idx + 1} grade`);
      const minPercent = Number(item.minPercent);
      return { grade, minPercent };
    });
    const err = validateBoundaries(list);
    if (err) fail(err);
    return list.sort((a, b) => b.minPercent - a.minPercent);
  }

  function saveSubject(input: unknown): AppSnapshot {
    if (!isObj(input)) fail('Subject input must be an object.');
    const now = clock();
    const name = reqStr(input.name, 'Subject name');
    const examDate = typeof input.examDate === 'string' && input.examDate.trim()
      ? (/^\d{4}-\d{2}-\d{2}$/.test(input.examDate.trim()) ? input.examDate.trim() : fail('Exam date must use YYYY-MM-DD format.'))
      : null;
    const topics = parseTopics(input.topics ?? []);
    const gradeBoundaries = input.gradeBoundaries !== undefined
      ? parseBoundaries(input.gradeBoundaries)
      : structuredClone(DEFAULT_BOUNDARIES) as GradeBoundary[];
    const conceptIds = Array.isArray(input.conceptIds) ? [...new Set(input.conceptIds.filter((x): x is string => typeof x === 'string'))] : [];
    change(s => {
      const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : null;
      if (id) {
        const existing = requireSubject(s, id);
        existing.name = name;
        existing.description = optStr(input.description).trim();
        existing.examDate = examDate;
        existing.targetGrade = optStr(input.targetGrade, s.settings.defaultTargetGrade).trim();
        existing.topics = topics;
        existing.assessmentStructure = optStr(input.assessmentStructure).trim();
        existing.gradeBoundaries = gradeBoundaries;
        existing.conceptIds = conceptIds;
        existing.updatedAt = now;
      } else {
        s.subjects.push({
          id: randomUUID(),
          name,
          description: optStr(input.description).trim(),
          examDate,
          targetGrade: optStr(input.targetGrade, s.settings.defaultTargetGrade).trim(),
          topics,
          assessmentStructure: optStr(input.assessmentStructure).trim(),
          gradeBoundaries,
          conceptIds,
          documentIds: [],
          createdAt: now,
          updatedAt: now,
        });
      }
    });
    return snapshot(now);
  }

  function linkKnownTopicConcepts(input: unknown): AppSnapshot {
    if (!isObj(input)) fail('Invalid topic link request.');
    const subjectId = reqStr(input.subjectId, 'Subject ID');
    if (!Array.isArray(input.topicIds) || input.topicIds.some(id => typeof id !== 'string')) fail('Topic IDs must be strings.');
    const topicIds = input.topicIds as string[];
    const graph = safeGraph();
    change(state => {
      const subject = requireSubject(state, subjectId);
      linkImportedTopics(subject, topicIds, graph);
      subject.updatedAt = clock();
    });
    return snapshot();
  }

  function deleteSubject(input: unknown): AppSnapshot {
    if (!isObj(input)) fail('Invalid input.');
    const id = reqStr(input.id, 'Subject ID');
    if (hasActiveExamAttempt(id)) fail('Finish or abandon the active examination attempt in this subject before deleting it.');
    const docIds = store.get().documents.filter(d => d.subjectId === id).map(d => d.id);
    change(s => {
      requireSubject(s, id);
      s.subjects = s.subjects.filter(sub => sub.id !== id);
      delete s.syllabusCoverage[id];
      s.documents = s.documents.filter(d => d.subjectId !== id);
      s.exams = s.exams.filter(e => e.subjectId !== id);
      s.attempts = s.attempts.filter(a => a.subjectId !== id);
      s.evidence = s.evidence.filter(e => e.subjectId !== id);
      s.jobs = s.jobs.filter(j => j.subjectId !== id);
    });
    for (const docId of docIds) store.removeDocument(docId);
    return snapshot();
  }

  function importDocument(input: unknown): { state: AppSnapshot; document: SourceDocument; duplicate: boolean } {
    if (!isObj(input)) fail('Invalid document input.');
    const subjectId = reqStr(input.subjectId, 'Subject ID');
    const name = reqStr(input.name, 'Document name');
    const markdown = typeof input.markdown === 'string' ? input.markdown : fail('Document text is required.');
    if (!markdown.trim()) fail('Imported document is empty.');
    const kind: DocumentKind = (DOCUMENT_KINDS as readonly string[]).includes(String(input.kind))
      ? (input.kind as DocumentKind)
      : 'other';
    const notices = Array.isArray(input.notices) ? input.notices.filter((n): n is string => typeof n === 'string') : [];
    const fp = sha256(markdown);
    const existing = store.get().documents.find(d => d.subjectId === subjectId && d.fingerprint === fp);
    if (existing) {
      return { state: snapshot(), document: existing, duplicate: true };
    }
    const id = randomUUID();
    const now = clock();
    const doc: SourceDocument = {
      id,
      subjectId,
      name,
      kind,
      fingerprint: fp,
      characters: markdown.length,
      notices,
      importedAt: now,
    };
    store.writeDocument(id, markdown);
    try {
      change(s => {
        const sub = requireSubject(s, subjectId);
        s.documents.push(doc);
        if (!sub.documentIds.includes(id)) sub.documentIds.push(id);
        sub.updatedAt = now;
      });
    } catch (err) {
      store.removeDocument(id);
      throw err;
    }
    return { state: snapshot(now), document: doc, duplicate: false };
  }

  function readDocument(input: unknown): { id: string; markdown: string } {
    if (!isObj(input)) fail('Invalid input.');
    const id = reqStr(input.id, 'Document ID');
    const doc = store.get().documents.find(d => d.id === id) ?? fail('Document not found.');
    if (doc.kind === 'mark-scheme' && hasActiveExamAttempt(doc.subjectId)) {
      fail('Mark schemes cannot be opened while an examination attempt is in progress.');
    }
    const markdown = store.readDocument(id);
    if (markdown === null) fail('Stored document content is missing.');
    return { id, markdown };
  }

  function deleteDocument(input: unknown): AppSnapshot {
    if (!isObj(input)) fail('Invalid input.');
    const id = reqStr(input.id, 'Document ID');
    change(s => {
      const doc = s.documents.find(d => d.id === id) ?? fail('Document not found.');
      s.documents = s.documents.filter(d => d.id !== id);
      const sub = s.subjects.find(x => x.id === doc.subjectId);
      if (sub) sub.documentIds = sub.documentIds.filter(x => x !== id);
    });
    store.removeDocument(id);
    return snapshot();
  }

  function normaliseExamVersion(raw: unknown, examId: string, versionNumber: number, fallbackConditions: ExamConditions, now: number): ExamVersion {
    if (!isObj(raw)) fail('Invalid examination version.');
    const condRaw = isObj(raw.conditions) ? raw.conditions : {};
    const nmRaw = isObj(condRaw.negativeMarking) ? condRaw.negativeMarking : {};
    const conditions: ExamConditions = {
      durationMinutes: condRaw.durationMinutes === null
        ? null
        : (typeof condRaw.durationMinutes === 'number' && Number.isFinite(condRaw.durationMinutes) ? condRaw.durationMinutes : fallbackConditions.durationMinutes),
      negativeMarking: {
        enabled: typeof nmRaw.enabled === 'boolean' ? nmRaw.enabled : fallbackConditions.negativeMarking.enabled,
        penaltyFraction: typeof nmRaw.penaltyFraction === 'number' ? nmRaw.penaltyFraction : fallbackConditions.negativeMarking.penaltyFraction,
        allowNegativeTotal: typeof nmRaw.allowNegativeTotal === 'boolean' ? nmRaw.allowNegativeTotal : fallbackConditions.negativeMarking.allowNegativeTotal,
      },
      permittedResources: optStr(condRaw.permittedResources, fallbackConditions.permittedResources),
    };
    const sectionsRaw = Array.isArray(raw.sections) ? raw.sections : [];
    const sections: ExamSection[] = sectionsRaw.map((sec, si) => {
      if (!isObj(sec)) fail(`Section ${si + 1} is invalid.`);
      const qs = Array.isArray(sec.questions) ? (sec.questions as Question[]) : [];
      return {
        id: typeof sec.id === 'string' && sec.id ? sec.id : randomUUID(),
        title: optStr(sec.title, `Section ${si + 1}`).trim() || `Section ${si + 1}`,
        instructions: optStr(sec.instructions),
        questions: structuredClone(qs).map((q, qi) => ({
          ...q,
          id: typeof q.id === 'string' && q.id ? q.id : randomUUID(),
          number: typeof q.number === 'string' && q.number.trim() ? q.number.trim() : `${qi + 1}`,
          marks: q.type === 'multi-part' ? q.parts.reduce((n, p) => n + p.marks, 0) : q.marks,
        })),
      };
    });
    const version: ExamVersion = {
      id: randomUUID(),
      examId,
      versionNumber,
      createdAt: now,
      title: reqStr(raw.title, 'Examination title'),
      instructions: optStr(raw.instructions),
      conditions,
      sections: sections.length ? sections : [{ id: randomUUID(), title: 'Section A', instructions: '', questions: [] }],
    };
    const errors = validateExamVersion(version, { forStart: false });
    if (errors.length) fail(errors.join(' '));
    return version;
  }

  function saveExam(input: unknown): { state: AppSnapshot; examId: string } {
    if (!isObj(input)) fail('Invalid examination input.');
    const now = clock();
    const subjectId = reqStr(input.subjectId, 'Subject ID');
    const existingId = typeof input.examId === 'string' && input.examId.trim() ? input.examId.trim() : null;
    if (existingId && hasActiveExamAttempt(undefined, existingId)) {
      fail('Cannot edit an examination while a timed examination attempt on it is in progress.');
    }
    const examId = existingId ?? randomUUID();
    change(s => {
      requireSubject(s, subjectId);
      const fallback = defaultConditions(s.settings);
      if (existingId) {
        const exam = requireExam(s, existingId);
        const prev = exam.versions[exam.versions.length - 1] as ExamVersion;
        const referencedByAttempt = s.attempts.some(a => a.examId === exam.id && a.exam.id === prev.id);
        const nextNum = referencedByAttempt ? prev.versionNumber + 1 : prev.versionNumber;
        const ver = normaliseExamVersion(input.version, exam.id, nextNum, prev.conditions, now);
        if (referencedByAttempt) {
          exam.versions.push(ver);
        } else {
          ver.id = prev.id;
          exam.versions[exam.versions.length - 1] = ver;
        }
        exam.updatedAt = now;
      } else {
        const ver = normaliseExamVersion(input.version, examId, 1, fallback, now);
        s.exams.push({
          id: examId,
          subjectId,
          origin: (['manual', 'generated', 'imported', 'targeted', 'example'] as const).includes(input.origin as Exam['origin'])
            ? (input.origin as Exam['origin'])
            : 'manual',
          createdAt: now,
          updatedAt: now,
          versions: [ver],
          archived: false,
        });
      }
    });
    return { state: snapshot(now), examId };
  }

  function archiveExam(input: unknown): AppSnapshot {
    if (!isObj(input)) fail('Invalid input.');
    const id = reqStr(input.id, 'Examination ID');
    const archived = Boolean(input.archived ?? true);
    change(s => {
      const ex = requireExam(s, id);
      ex.archived = archived;
      ex.updatedAt = clock();
    });
    return snapshot();
  }

  function deleteExam(input: unknown): AppSnapshot {
    if (!isObj(input)) fail('Invalid input.');
    const id = reqStr(input.id, 'Examination ID');
    if (hasActiveExamAttempt(undefined, id)) fail('Cannot delete an examination while an attempt is in progress.');
    change(s => {
      requireExam(s, id);
      s.exams = s.exams.filter(e => e.id !== id);
    });
    return snapshot();
  }

  function createQuestionBankExam(
    s: ExamHarnessState,
    subject: Subject,
    opts: { title: string; questionCount: number; durationMinutes: number | null; topicIds: string[]; conceptIds: string[]; origin: Exam['origin']; weakOnly?: boolean },
    now: number,
  ): string {
    const seenPrompts = new Set<string>();
    const pool: Question[] = [];
    for (const ex of s.exams.filter(e => e.subjectId === subject.id && !e.archived)) {
      const latest = ex.versions[ex.versions.length - 1];
      if (!latest) continue;
      for (const q of questionsOf(latest)) {
        const key = q.prompt.trim().toLowerCase();
        if (seenPrompts.has(key)) continue;
        if (opts.topicIds.length && !q.topicIds.some(id => opts.topicIds.includes(id))) continue;
        if (opts.conceptIds.length && !q.conceptIds.some(id => opts.conceptIds.includes(id))) continue;
        seenPrompts.add(key);
        pool.push(structuredClone(q));
      }
    }
    if (!pool.length) fail('No matching questions exist in this subject’s question bank yet.');
    // Score questions by past misses when weakOnly is requested
    const missScore = new Map<string, number>();
    if (opts.weakOnly) {
      for (const e of s.evidence.filter(ev => ev.subjectId === subject.id)) {
        const prev = missScore.get(e.questionId) ?? 0;
        missScore.set(e.questionId, Math.max(prev, 1 - e.score));
      }
      pool.sort((a, b) => (missScore.get(b.id) ?? 0.5) - (missScore.get(a.id) ?? 0.5));
    }
    const chosen = pool.slice(0, Math.max(1, opts.questionCount)).map((q, idx) => ({
      ...q,
      id: randomUUID(),
      number: String(idx + 1),
    }));
    const examId = randomUUID();
    const version: ExamVersion = {
      id: randomUUID(),
      examId,
      versionNumber: 1,
      createdAt: now,
      title: opts.title,
      instructions: 'Questions selected from your existing subject question bank.',
      conditions: { ...defaultConditions(s.settings), durationMinutes: opts.durationMinutes },
      sections: [{ id: randomUUID(), title: 'Selected Questions', instructions: '', questions: chosen }],
    };
    s.exams.push({ id: examId, subjectId: subject.id, origin: opts.origin, createdAt: now, updatedAt: now, versions: [version], archived: false });
    return examId;
  }

  async function startExamGeneration(
    input: unknown,
    purpose: 'user' | 'background' = 'user',
  ): Promise<{ state: AppSnapshot; jobId?: string; examId?: string }> {
    if (!isObj(input)) fail('Invalid generation configuration.');
    const s0 = store.get();
    const subject = requireSubject(s0, reqStr(input.subjectId, 'Subject ID'));
    const questionCount = Number.isSafeInteger(input.questionCount) ? Number(input.questionCount) : s0.settings.defaultQuestionCount;
    if (questionCount < 1 || questionCount > 100) fail('Question count must be between 1 and 100.');
    const totalMarks = typeof input.totalMarks === 'number' && Number.isFinite(input.totalMarks) && input.totalMarks > 0
      ? input.totalMarks
      : questionCount * 4;
    const durationMinutes = input.durationMinutes === null
      ? null
      : (typeof input.durationMinutes === 'number' && input.durationMinutes > 0 ? input.durationMinutes : s0.settings.defaultDurationMinutes);
    const topicIds = Array.isArray(input.topicIds) ? input.topicIds.filter((x): x is string => typeof x === 'string') : [];
    const conceptIds = Array.isArray(input.conceptIds) ? input.conceptIds.filter((x): x is string => typeof x === 'string') : [];
    const autoAccept = Boolean(input.autoAccept);

    if (input.sourcePolicy === 'bank-only') {
      const now = clock();
      const examId = change(s => createQuestionBankExam(s, requireSubject(s, subject.id), {
        title: optStr(input.title, `${subject.name} — Question Bank Paper`).trim() || `${subject.name} — Question Bank Paper`,
        questionCount,
        durationMinutes,
        topicIds,
        conceptIds,
        origin: 'generated',
      }, now));
      return { state: snapshot(now), examId };
    }

    const resolved = await resolveModel();
    const sNow = store.get();
    const subNow = requireSubject(sNow, subject.id);
    const graph = safeGraph();
    const selectedConceptSet = new Set([
      ...subNow.conceptIds,
      ...subNow.topics.flatMap(t => t.conceptIds),
      ...conceptIds,
    ]);
    const concepts = graph.propositions
      .filter(p => selectedConceptSet.has(p.id))
      .slice(0, 60)
      .map(p => ({ id: p.id, name: p.name, statement: p.statement }));

    const docIds = Array.isArray(input.documentIds)
      ? input.documentIds.filter((x): x is string => typeof x === 'string')
      : subNow.documentIds;
    const docs: { name: string; kind: string; markdown: string }[] = [];
    let budget = MAX_PROMPT_DOC_CHARS;
    const activeSubjectExam = hasActiveExamAttempt(subNow.id);
    for (const docId of docIds) {
      if (budget <= 0) break;
      const meta = sNow.documents.find(d => d.id === docId && d.subjectId === subNow.id);
      if (!meta) continue;
      if (meta.kind === 'mark-scheme' && activeSubjectExam) continue;
      const md = store.readDocument(meta.id);
      if (!md) continue;
      const slice = md.slice(0, Math.min(12_000, budget));
      budget -= slice.length;
      docs.push({ name: meta.name, kind: meta.kind, markdown: slice });
    }

    const questionTypes: QuestionType[] = Array.isArray(input.questionTypes) && input.questionTypes.length
      ? input.questionTypes.filter((q): q is QuestionType => (QUESTION_TYPES as readonly string[]).includes(String(q)))
      : ['single-choice', 'numerical', 'short-text', 'extended-text'];
    if (!questionTypes.length) fail('Select at least one valid question type.');

    const cognitiveLevels: CognitiveLevel[] = Array.isArray(input.cognitiveLevels)
      ? input.cognitiveLevels.filter((c): c is CognitiveLevel => (COGNITIVE_LEVELS as readonly string[]).includes(String(c)))
      : ['comprehension', 'application', 'analysis'];
    const difficulty: Difficulty | 'mixed' = (DIFFICULTIES as readonly string[]).includes(String(input.difficulty))
      ? (input.difficulty as Difficulty)
      : 'mixed';

    const weaknesses: string[] = [];
    if (input.focusWeaknesses) {
      const snap = snapshot();
      const an = snap.analytics[subNow.id];
      if (an) {
        for (const p of an.priorities.slice(0, 6)) weaknesses.push(`${p.name}: ${p.reasons.join(', ')}`);
        for (const m of an.misconceptions.slice(0, 6)) weaknesses.push(`Recurring misconception: ${m.text}`);
      }
    }

    const avoid: string[] = input.novelOnly === false
      ? []
      : sNow.exams
          .filter(e => e.subjectId === subNow.id)
          .flatMap(e => questionsOf(e.versions[e.versions.length - 1] as ExamVersion).map(q => q.prompt))
          .slice(-40);

    const negativeMarking = isObj(input.negativeMarking)
      ? {
          enabled: Boolean(input.negativeMarking.enabled),
          penaltyFraction: typeof input.negativeMarking.penaltyFraction === 'number' ? input.negativeMarking.penaltyFraction : sNow.settings.defaultNegativeMarking.penaltyFraction,
          allowNegativeTotal: Boolean(input.negativeMarking.allowNegativeTotal),
        }
      : structuredClone(sNow.settings.defaultNegativeMarking);
    const permittedResources = optStr(input.permittedResources);

    const prompt = generationPrompt({
      subject: subNow,
      questionCount,
      totalMarks,
      durationMinutes,
      difficulty,
      questionTypes,
      cognitiveLevels,
      topicIds,
      style: optStr(input.style),
      permittedResources,
      instructions: optStr(input.instructions),
      concepts,
      documents: docs,
      weaknesses,
      avoid,
    });

    const jobId = randomUUID();
    const requestId = typeof input.requestId === 'string' && input.requestId.trim() ? input.requestId.trim() : randomUUID();
    const now = clock();
    change(s => {
      s.jobs.push({
        id: jobId,
        kind: 'generate-exam',
        subjectId: subNow.id,
        requestId,
        taskId: null,
        status: 'queued',
        createdAt: now,
        error: null,
        config: { durationMinutes, negativeMarking, permittedResources, questionCount, totalMarks, autoAccept },
        draft: null,
        examId: null,
      });
    });

    const task = ctx.workers.start(WORKER_GENERATE_EXAM, {
      requestId,
      input: { jobId, subjectId: subNow.id },
      prompt,
      model: resolved.spec,
      purpose,
      maxTurns: 5,
      timeoutMs: 240_000,
      options: { timeoutMs: 180_000, maxRetries: 1 },
    });
    change(s => {
      const j = s.jobs.find(x => x.id === jobId);
      if (j) { j.taskId = task.id; j.status = task.status === 'queued' ? 'queued' : 'running'; }
    });
    watchTask(task.id, done => applyGenerationTask(jobId, done));
    return { state: snapshot(now), jobId };
  }

  async function startPaperExtraction(input: unknown): Promise<{ state: AppSnapshot; jobId: string }> {
    if (!isObj(input)) fail('Invalid extraction request.');
    const subjectId = reqStr(input.subjectId, 'Subject ID');
    const paperDocumentId = reqStr(input.paperDocumentId, 'Examination paper document ID');
    const markSchemeDocumentId = typeof input.markSchemeDocumentId === 'string' && input.markSchemeDocumentId.trim()
      ? input.markSchemeDocumentId.trim()
      : null;

    const s0 = store.get();
    const subject = requireSubject(s0, subjectId);
    const paperDoc = s0.documents.find(d => d.id === paperDocumentId && d.subjectId === subjectId) ?? fail('Paper document not found.');
    const paperMd = store.readDocument(paperDoc.id) ?? fail('Paper document content is missing.');
    let scheme: { name: string; markdown: string } | null = null;
    if (markSchemeDocumentId) {
      const schemeDoc = s0.documents.find(d => d.id === markSchemeDocumentId && d.subjectId === subjectId) ?? fail('Mark scheme document not found.');
      const schemeMd = store.readDocument(schemeDoc.id) ?? fail('Mark scheme content is missing.');
      scheme = { name: schemeDoc.name, markdown: schemeMd.slice(0, MAX_PROMPT_DOC_CHARS) };
    }

    const resolved = await resolveModel();
    const prompt = extractionPrompt({
      subject,
      paper: { name: paperDoc.name, markdown: paperMd.slice(0, MAX_PROMPT_DOC_CHARS) },
      markScheme: scheme,
    });

    const jobId = randomUUID();
    const requestId = typeof input.requestId === 'string' && input.requestId.trim() ? input.requestId.trim() : randomUUID();
    const now = clock();
    change(s => {
      s.jobs.push({
        id: jobId,
        kind: 'extract-paper',
        subjectId,
        requestId,
        taskId: null,
        status: 'queued',
        createdAt: now,
        error: null,
        config: { paperDocumentId, markSchemeDocumentId },
        draft: null,
        examId: null,
      });
    });

    const task = ctx.workers.start(WORKER_EXTRACT_PAPER, {
      requestId,
      input: { jobId, subjectId, paperDocumentId },
      prompt,
      model: resolved.spec,
      purpose: 'user',
      maxTurns: 5,
      timeoutMs: 240_000,
      options: { timeoutMs: 180_000, maxRetries: 1 },
    });
    change(s => {
      const j = s.jobs.find(x => x.id === jobId);
      if (j) { j.taskId = task.id; j.status = task.status === 'queued' ? 'queued' : 'running'; }
    });
    watchTask(task.id, done => applyGenerationTask(jobId, done));
    return { state: snapshot(now), jobId };
  }

  function acceptJobDraft(input: unknown): { state: AppSnapshot; examId: string } {
    if (!isObj(input)) fail('Invalid input.');
    const jobId = reqStr(input.jobId, 'Job ID');
    const now = clock();
    const examId = randomUUID();
    change(s => {
      const job = s.jobs.find(j => j.id === jobId) ?? fail('Job not found.');
      if (!job.draft && !input.version) fail('No draft available to save.');
      const rawVersion = input.version ?? job.draft;
      const ver = normaliseExamVersion(rawVersion, examId, 1, defaultConditions(s.settings), now);
      const errors = validateExamVersion(ver, { forStart: true });
      if (errors.length) fail(`Please resolve review issues before saving: ${errors.join(' ')}`);
      s.exams.push({
        id: examId,
        subjectId: job.subjectId,
        origin: job.kind === 'extract-paper' ? 'imported' : 'generated',
        createdAt: now,
        updatedAt: now,
        versions: [ver],
        archived: false,
      });
      job.status = 'applied';
      job.examId = examId;
      job.draft = ver;
    });
    return { state: snapshot(now), examId };
  }

  function cancelJob(input: unknown): AppSnapshot {
    if (!isObj(input)) fail('Invalid input.');
    const jobId = reqStr(input.jobId, 'Job ID');
    const job = store.get().jobs.find(j => j.id === jobId) ?? fail('Job not found.');
    if (job.taskId) {
      try { ctx.workers.cancel(job.taskId); } catch { /* already terminal */ }
    }
    change(s => {
      const j = s.jobs.find(x => x.id === jobId);
      if (j && ['queued', 'running'].includes(j.status)) j.status = 'cancelled';
    });
    return snapshot();
  }

  function discardJob(input: unknown): AppSnapshot {
    if (!isObj(input)) fail('Invalid input.');
    const jobId = reqStr(input.jobId, 'Job ID');
    const job = store.get().jobs.find(j => j.id === jobId);
    if (job?.taskId && ['queued', 'running'].includes(job.status)) {
      try { ctx.workers.cancel(job.taskId); } catch { /* ignore */ }
    }
    jobWarnings.delete(jobId);
    change(s => {
      s.jobs = s.jobs.filter(j => j.id !== jobId);
    });
    return snapshot();
  }

  /* ------------------------------ Embedded Chatbot Operations ------------------------------ */

  async function sendChatMessage(input: unknown): Promise<{ state: AppSnapshot; messageId: string; userMessageId: string }> {
    if (!isObj(input)) fail('Invalid chat message.');
    const text = optStr(input.text).trim();
    const rawAttachments = Array.isArray(input.attachments) ? input.attachments : [];
    const attachments: ChatPendingAttachment[] = [];
    for (const rawAtt of rawAttachments.slice(0, 8)) {
      if (!isObj(rawAtt)) continue;
      const md = optStr(rawAtt.markdown);
      if (!md.trim()) continue;
      const name = optStr(rawAtt.name, 'Attachment').trim() || 'Attachment';
      const kind: DocumentKind = (DOCUMENT_KINDS as readonly string[]).includes(String(rawAtt.kind))
        ? (rawAtt.kind as DocumentKind)
        : 'other';
      const notices = Array.isArray(rawAtt.notices) ? rawAtt.notices.filter((n): n is string => typeof n === 'string') : [];
      attachments.push({ name, kind, characters: md.length, markdown: md, notices });
    }
    if (!text && !attachments.length) {
      fail('Type instructions or paste/attach data before sending.');
    }

    const includeSubjectDocs = input.includeSubjectDocuments !== false;
    const saveAttachmentsAsDocuments = input.saveAttachmentsAsDocuments !== false;

    const resolved = await resolveModel();
    const sNow = store.get();
    const graph = safeGraph();
    const concepts = (input.includeAllGraphConcepts === true ? graph.propositions : graph.propositions.slice(0, 80))
      .map(p => ({ id: p.id, name: p.name, statement: p.statement }));

    // Gather bounded grounding documents (attached documents first, then documents across all subjects)
    let budget = MAX_PROMPT_DOC_CHARS;
    const attachedDocsForPrompt: { name: string; kind: string; markdown: string }[] = [];
    for (const att of attachments) {
      if (budget <= 0) break;
      const slice = att.markdown.slice(0, Math.min(14_000, budget));
      budget -= slice.length;
      attachedDocsForPrompt.push({ name: att.name, kind: att.kind, markdown: slice });
    }

    const subjectDocsForPrompt: { name: string; kind: string; markdown: string }[] = [];
    if (includeSubjectDocs) {
      for (const meta of sNow.documents) {
        if (budget <= 0) break;
        if (meta.kind === 'mark-scheme' && hasActiveExamAttempt(meta.subjectId)) continue;
        const md = store.readDocument(meta.id);
        if (!md) continue;
        const slice = md.slice(0, Math.min(10_000, budget));
        budget -= slice.length;
        const subjectName = sNow.subjects.find(sub => sub.id === meta.subjectId)?.name ?? meta.subjectId;
        subjectDocsForPrompt.push({ name: `${subjectName}: ${meta.name}`, kind: meta.kind, markdown: slice });
      }
    }

    const history = (sNow.chatMessages ?? [])
      .filter(m => m.status === 'succeeded' && m.text.trim().length > 0)
      .slice(-8)
      .map(m => ({ role: m.role, text: m.text }));

    const prompt = chatBuilderPrompt({
      userText: text,
      existingSubjects: sNow.subjects,
      defaultQuestionCount: sNow.settings.defaultQuestionCount,
      defaultDurationMinutes: sNow.settings.defaultDurationMinutes,
      defaultTargetGrade: sNow.settings.defaultTargetGrade,
      concepts,
      history,
      subjectDocuments: subjectDocsForPrompt,
      attachedDocuments: attachedDocsForPrompt,
      hasActiveExamAttempt: hasActiveExamAttempt(),
    });

    const userMessageId = randomUUID();
    const messageId = randomUUID();
    const requestId = typeof input.requestId === 'string' && input.requestId.trim() ? input.requestId.trim() : randomUUID();
    const now = clock();
    const attachmentSummaries: ChatAttachmentSummary[] = attachments.map(a => ({
      name: a.name,
      kind: a.kind,
      characters: a.characters,
    }));

    change(s => {
      const userMsg: ChatMessage = {
        id: userMessageId,
        role: 'user',
        text,
        createdAt: now,
        subjectId: null,
        attachments: attachmentSummaries,
        status: 'succeeded',
        requestId: null,
        taskId: null,
        error: null,
        createdSubjects: [],
        createdExams: [],
        importedDocuments: [],
        warnings: [],
      };
      const assistantMsg: ChatMessage = {
        id: messageId,
        role: 'assistant',
        text: '',
        createdAt: now + 1,
        subjectId: null,
        attachments: [],
        ...(attachments.length ? { pendingAttachments: attachments, saveAttachmentsAsDocuments } : {}),
        status: 'queued',
        requestId,
        taskId: null,
        error: null,
        createdSubjects: [],
        createdExams: [],
        importedDocuments: [],
        warnings: [],
      };
      s.chatMessages.push(userMsg, assistantMsg);
      if (s.chatMessages.length > MAX_STORED_CHAT_MESSAGES) {
        s.chatMessages = s.chatMessages.slice(-MAX_STORED_CHAT_MESSAGES);
      }
    });

    const task = ctx.workers.start(WORKER_CHAT_BUILDER, {
      requestId,
      input: { messageId },
      prompt,
      model: resolved.spec,
      purpose: 'user',
      maxTurns: 5,
      timeoutMs: 240_000,
      options: { timeoutMs: 180_000, maxRetries: 1 },
    });

    change(s => {
      const m = s.chatMessages.find(x => x.id === messageId);
      if (m && ['queued', 'running'].includes(m.status)) {
        m.taskId = task.id;
        m.status = task.status === 'queued' ? 'queued' : 'running';
      }
    });
    watchTask(task.id, done => applyChatTask(messageId, done));
    return { state: snapshot(now), messageId, userMessageId };
  }

  function cancelChatMessage(input: unknown): AppSnapshot {
    if (!isObj(input)) fail('Invalid input.');
    const messageId = reqStr(input.messageId, 'Message ID');
    const msg = store.get().chatMessages.find(m => m.id === messageId) ?? fail('Chat message not found.');
    if (msg.taskId) {
      try { ctx.workers.cancel(msg.taskId); } catch { /* already terminal */ }
    }
    change(s => {
      const m = s.chatMessages.find(x => x.id === messageId);
      if (m && ['queued', 'running'].includes(m.status)) {
        m.status = 'cancelled';
        m.text = m.text || 'Cancelled.';
        delete m.pendingAttachments;
        delete m.saveAttachmentsAsDocuments;
      }
    });
    return snapshot();
  }

  function clearChatHistory(): AppSnapshot {
    for (const m of store.get().chatMessages ?? []) {
      if (m.taskId && ['queued', 'running'].includes(m.status)) {
        try { ctx.workers.cancel(m.taskId); } catch { /* ignore */ }
      }
    }
    change(s => {
      s.chatMessages = [];
    });
    return snapshot();
  }

  function createTargetedExam(input: unknown): { state: AppSnapshot; examId: string } {
    if (!isObj(input)) fail('Invalid targeted revision input.');
    const now = clock();
    const subjectId = reqStr(input.subjectId, 'Subject ID');
    // Mode A: retry incorrect questions from a specific past attempt
    if (typeof input.fromAttemptId === 'string' && input.fromAttemptId.trim()) {
      const examId = change(s => {
        const attempt = requireAttempt(s, input.fromAttemptId as string);
        if (attempt.status === 'in-progress') fail('Submit the attempt before building a retry set from it.');
        const missed = questionsOf(attempt.exam).filter(q => {
          const r = attempt.results[q.id];
          return !r || r.correct !== true || r.awarded < r.max;
        }).map((q, i) => ({ ...structuredClone(q), id: randomUUID(), number: String(i + 1) }));
        if (!missed.length) fail('Every question in that attempt obtained full marks.');
        const id = randomUUID();
        const ver: ExamVersion = {
          id: randomUUID(),
          examId: id,
          versionNumber: 1,
          createdAt: now,
          title: optStr(input.title, `Retry Missed Questions — ${attempt.exam.title}`).trim(),
          instructions: 'Targeted revision of questions missed in an earlier attempt.',
          conditions: { ...structuredClone(attempt.exam.conditions), durationMinutes: null },
          sections: [{ id: randomUUID(), title: 'Missed Questions', instructions: '', questions: missed }],
        };
        s.exams.push({ id, subjectId, origin: 'targeted', createdAt: now, updatedAt: now, versions: [ver], archived: false });
        return id;
      });
      return { state: snapshot(now), examId };
    }

    // Mode B: prioritise weak topics/concepts and previously missed bank questions
    const snap = snapshot(now);
    const an = snap.analytics[subjectId];
    const autoTopics = an?.priorities.filter(p => p.kind === 'topic').slice(0, 3).map(p => p.id) ?? [];
    const topicIds = Array.isArray(input.topicIds) && input.topicIds.length
      ? input.topicIds.filter((x): x is string => typeof x === 'string')
      : autoTopics;
    const conceptIds = Array.isArray(input.conceptIds)
      ? input.conceptIds.filter((x): x is string => typeof x === 'string')
      : [];
    const count = Number.isSafeInteger(input.questionCount) ? Number(input.questionCount) : 10;

    const examId = change(s => {
      const sub = requireSubject(s, subjectId);
      try {
        return createQuestionBankExam(s, sub, {
          title: optStr(input.title, `${sub.name} — Targeted Revision`).trim(),
          questionCount: count,
          durationMinutes: null,
          topicIds,
          conceptIds,
          origin: 'targeted',
          weakOnly: true,
        }, now);
      } catch {
        // Fall back to all topics in subject bank if the prioritised topic slice has no bank items yet
        return createQuestionBankExam(s, sub, {
          title: optStr(input.title, `${sub.name} — Targeted Revision`).trim(),
          questionCount: count,
          durationMinutes: null,
          topicIds: [],
          conceptIds: [],
          origin: 'targeted',
          weakOnly: true,
        }, now);
      }
    });
    return { state: snapshot(now), examId };
  }

  function startAttempt(input: unknown, now = clock()): { state: AppSnapshot; attemptId: string } {
    if (!isObj(input)) fail('Invalid attempt request.');
    const examId = reqStr(input.examId, 'Examination ID');
    const mode: AttemptMode = (['exam', 'practice', 'targeted'] as const).includes(input.mode as AttemptMode)
      ? (input.mode as AttemptMode)
      : 'exam';
    const attemptId = randomUUID();
    change(s => {
      const exam = requireExam(s, examId);
      const latest = exam.versions[exam.versions.length - 1] ?? fail('Examination has no versions.');
      const errors = validateExamVersion(latest, { forStart: true });
      if (errors.length) fail(`Cannot start examination: ${errors.join(' ')}`);

      // Freeze a deep copy of the examination and its rubrics at attempt start.
      const frozen = structuredClone(latest);
      if (input.durationMinutes !== undefined) {
        frozen.conditions.durationMinutes = input.durationMinutes === null ? null : Number(input.durationMinutes);
      }
      if (isObj(input.negativeMarking)) {
        frozen.conditions.negativeMarking = {
          enabled: Boolean(input.negativeMarking.enabled),
          penaltyFraction: typeof input.negativeMarking.penaltyFraction === 'number'
            ? input.negativeMarking.penaltyFraction
            : frozen.conditions.negativeMarking.penaltyFraction,
          allowNegativeTotal: Boolean(input.negativeMarking.allowNegativeTotal),
        };
      }

      const practice: PracticeOptions | null = mode === 'exam'
        ? null
        : {
            timed: Boolean(isObj(input.practice) ? input.practice.timed : false),
            showHints: isObj(input.practice) && typeof input.practice.showHints === 'boolean' ? input.practice.showHints : true,
            maxRetries: isObj(input.practice) && Number.isSafeInteger(input.practice.maxRetries) ? Number(input.practice.maxRetries) : 2,
          };

      const timed = mode === 'exam' || Boolean(practice?.timed);
      const deadline = timed ? deadlineFor(now, frozen.conditions.durationMinutes) : null;
      const conceptIds = [...new Set(questionsOf(frozen).flatMap(q =>
        q.type === 'multi-part' ? [...q.conceptIds, ...q.parts.flatMap(p => p.conceptIds)] : q.conceptIds,
      ))];

      s.attempts.push({
        id: attemptId,
        examId: exam.id,
        subjectId: exam.subjectId,
        mode,
        status: 'in-progress',
        exam: frozen,
        practice,
        startedAt: now,
        deadline,
        submittedAt: null,
        autoSubmitted: false,
        responses: {},
        results: {},
        markingJobs: [],
        conceptIds,
      });
    });
    return { state: snapshot(now), attemptId };
  }

  function saveResponse(input: unknown, now = clock()): AppSnapshot {
    if (!isObj(input)) fail('Invalid response input.');
    const attemptId = reqStr(input.attemptId, 'Attempt ID');
    const questionId = reqStr(input.questionId, 'Question ID');
    let expiredNow = false;
    change(s => {
      const a = requireAttempt(s, attemptId);
      if (a.status !== 'in-progress') fail('This attempt has already been submitted.');
      if (a.mode === 'exam' && isExpired(a, now)) {
        runDeterministicSubmission(s, a, a.deadline ?? now, true);
        finaliseAttemptIfReady(s, a);
        expiredNow = true;
        return;
      }
      if (!questionsOf(a.exam).some(q => q.id === questionId)) fail('Question does not belong to this attempt.');
      const prev = a.responses[questionId] ?? {
        questionId,
        answer: null,
        flagged: false,
        updatedAt: now,
        timeSpentMs: 0,
        checks: 0,
      };
      if (input.answer !== undefined) prev.answer = (input.answer as AnswerValue | null) ?? null;
      if (typeof input.flagged === 'boolean') prev.flagged = input.flagged;
      if (typeof input.elapsedDeltaMs === 'number' && Number.isFinite(input.elapsedDeltaMs) && input.elapsedDeltaMs > 0) {
        prev.timeSpentMs += Math.min(300_000, Math.round(input.elapsedDeltaMs));
      }
      prev.updatedAt = now;
      a.responses[questionId] = prev;
    });
    if (expiredNow) void dispatchSemanticMarking(attemptId);
    return snapshot(now);
  }

  async function checkPracticeQuestion(input: unknown, now = clock()): Promise<AppSnapshot> {
    if (!isObj(input)) fail('Invalid check request.');
    const attemptId = reqStr(input.attemptId, 'Attempt ID');
    const questionId = reqStr(input.questionId, 'Question ID');
    let needsSemantic = false;
    change(s => {
      const a = requireAttempt(s, attemptId);
      if (a.mode === 'exam') fail('Immediate feedback is disabled in Examination mode.');
      if (a.status !== 'in-progress') fail('Attempt is already submitted.');
      const q = questionsOf(a.exam).find(x => x.id === questionId) ?? fail('Question not found.');
      const resp = a.responses[questionId] ?? { questionId, answer: null, flagged: false, updatedAt: now, timeSpentMs: 0, checks: 0 };
      const maxRetries = a.practice?.maxRetries ?? 2;
      if (resp.checks > maxRetries) fail(`Maximum checks (${maxRetries + 1}) reached for this question.`);
      resp.checks += 1;
      a.responses[questionId] = resp;
      const options = { negativeMarking: a.exam.conditions.negativeMarking, relativeTolerance: s.settings.numericalRelativeTolerance };
      const det = markDeterministic(q, resp.answer, options);
      if (det) {
        a.results[q.id] = det;
      } else {
        needsSemantic = true;
      }
    });
    if (needsSemantic) {
      const attempt = store.get().attempts.find(a => a.id === attemptId);
      const q = attempt ? questionsOf(attempt.exam).find(x => x.id === questionId) : undefined;
      const targets = new Set<string>(q?.type === 'multi-part' ? q.parts.map(p => p.id) : [questionId]);
      await dispatchSemanticMarking(attemptId, targets);
    }
    return snapshot(now);
  }

  async function submitAttempt(input: unknown, now = clock()): Promise<AppSnapshot> {
    if (!isObj(input)) fail('Invalid submission request.');
    const attemptId = reqStr(input.attemptId, 'Attempt ID');
    change(s => {
      const a = requireAttempt(s, attemptId);
      if (a.status !== 'in-progress') return;
      const auto = Boolean(input.autoSubmitted) || (a.mode === 'exam' && isExpired(a, now));
      const ts = auto && a.deadline !== null ? Math.min(now, a.deadline) : now;
      runDeterministicSubmission(s, a, ts, auto);
      finaliseAttemptIfReady(s, a);
    });
    await dispatchSemanticMarking(attemptId);
    return snapshot(now);
  }

  function abandonAttempt(input: unknown): AppSnapshot {
    if (!isObj(input)) fail('Invalid input.');
    const attemptId = reqStr(input.attemptId, 'Attempt ID');
    const a0 = store.get().attempts.find(a => a.id === attemptId) ?? fail('Attempt not found.');
    if (a0.status !== 'in-progress') fail('Only in-progress attempts can be abandoned.');
    change(s => {
      s.attempts = s.attempts.filter(a => a.id !== attemptId);
    });
    return snapshot();
  }

  async function retryMarking(input: unknown): Promise<AppSnapshot> {
    if (!isObj(input)) fail('Invalid retry input.');
    const attemptId = reqStr(input.attemptId, 'Attempt ID');
    const questionId = typeof input.questionId === 'string' && input.questionId.trim() ? input.questionId.trim() : null;
    const targets = new Set<string>();
    change(s => {
      const a = requireAttempt(s, attemptId);
      if (a.status === 'in-progress') fail('Submit the attempt before running marking.');
      const candidates = questionId
        ? [questionId]
        : [
            ...a.markingJobs.filter(j => j.status === 'failed').map(j => j.questionId),
            ...Object.values(a.results).filter(r => r.method === 'pending' || r.error !== null).map(r => r.questionId),
          ];
      for (const id of candidates) {
        delete a.results[id];
        a.markingJobs = a.markingJobs.filter(j => j.questionId !== id);
        targets.add(id);
      }
    });
    if (!targets.size) fail('No failed or pending marking items to retry.');
    await dispatchSemanticMarking(attemptId, targets);
    return snapshot();
  }

  function overrideMark(input: unknown, now = clock()): AppSnapshot {
    if (!isObj(input)) fail('Invalid override input.');
    const attemptId = reqStr(input.attemptId, 'Attempt ID');
    const questionId = reqStr(input.questionId, 'Question ID');
    const awarded = Number(input.awarded);
    if (!Number.isFinite(awarded)) fail('Awarded marks must be a finite number.');
    const reason = optStr(input.reason, 'Manual review override').trim() || 'Manual review override';

    change(s => {
      const a = requireAttempt(s, attemptId);
      if (a.status === 'in-progress') fail('Submit the attempt before overriding marks.');
      const q = findQuestion(a.exam, questionId) ?? fail('Question not found in attempt.');
      if (q.type === 'multi-part') fail('Override individual part marks on multi-part questions.');
      const max = questionMarks(q);
      const min = a.exam.conditions.negativeMarking.enabled ? -max : 0;
      if (awarded < min || awarded > max) fail(`Awarded marks must be between ${min} and ${max}.`);

      const existing = a.results[questionId] ?? emptyResult(q, 'manual');
      existing.overrides.push({
        at: now,
        previousAwarded: existing.awarded,
        awarded,
        reason,
      });
      existing.awarded = Math.round(awarded * 1000) / 1000;
      existing.max = max;
      existing.method = 'manual';
      existing.provisional = false;
      existing.manualReviewAdvised = false;
      existing.error = null;
      existing.correct = max > 0 ? existing.awarded >= max - 1e-9 : null;
      existing.markedAt = now;
      a.results[questionId] = existing;
      a.markingJobs = a.markingJobs.filter(j => j.questionId !== questionId);
      finaliseAttemptIfReady(s, a);
    });
    return snapshot(now);
  }

  function loadExampleFixtures(): AppSnapshot {
    const now = clock();
    const bundle = createExampleFixtures(now);
    change(s => {
      if (!s.subjects.some(sub => sub.id === bundle.subject.id)) {
        s.subjects.push(bundle.subject);
      }
      for (const exam of bundle.exams) {
        if (!s.exams.some(ex => ex.id === exam.id)) {
          s.exams.push(exam);
        }
      }
    });
    return snapshot(now);
  }

  function exportData(input: unknown): unknown {
    const subjectIds = isObj(input) && Array.isArray(input.subjectIds)
      ? input.subjectIds.filter((x): x is string => typeof x === 'string')
      : undefined;
    return buildExport(store.get(), ctx.manifest.version, id => store.readDocument(id), subjectIds);
  }

  function importData(input: unknown): { state: AppSnapshot; added: Record<string, number>; skipped: Record<string, number> } {
    const payload = isObj(input) && 'bundle' in input ? input.bundle : input;
    const parsed = parseExport(payload);
    const report = change(s => mergeExport(s, parsed, (id, md) => store.writeDocument(id, md)));
    return { state: snapshot(), ...report };
  }

  function dispose() {
    disposed = true;
    for (const stop of observers.values()) stop();
    observers.clear();
    jobWarnings.clear();
  }

  return {
    snapshot,
    safeGraph,
    hasActiveExamAttempt,
    resolveModel,
    reconcile,
    saveSettings,
    saveSubject,
    linkKnownTopicConcepts,
    deleteSubject,
    importDocument,
    readDocument,
    deleteDocument,
    saveExam,
    archiveExam,
    deleteExam,
    startExamGeneration,
    startPaperExtraction,
    acceptJobDraft,
    cancelJob,
    discardJob,
    sendChatMessage,
    cancelChatMessage,
    clearChatHistory,
    createTargetedExam,
    startAttempt,
    saveResponse,
    checkPracticeQuestion,
    submitAttempt,
    abandonAttempt,
    retryMarking,
    overrideMark,
    loadExampleFixtures,
    exportData,
    importData,
    dispose,
  };
}

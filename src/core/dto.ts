import type {
  AssessmentEvidence, ChatMessage, Exam, ExamAttempt, ExamSection, ExamVersion, GenerationJob,
  Id, MarkingResult, PluginSettings, Question, SourceDocument, Subject,
} from './types.ts';
import type { AttemptSummary, SubjectAnalytics } from './analytics.ts';

/**
 * Strip solution keys, rubrics and explanations from a question for an unsubmitted attempt.
 * Hints are stripped in strict `exam` mode and optionally retained in `practice` / `targeted` mode.
 */
export function redactQuestion(question: Question, options: { keepHint: boolean }): Question {
  const emptyRubric = { origin: question.rubric.origin, criteria: [], exemplar: '', acceptedAlternatives: [], notes: '' };
  const base = {
    ...question,
    hint: options.keepHint ? question.hint : '',
    explanation: '',
    rubric: emptyRubric,
  };
  switch (base.type) {
    case 'single-choice':
    case 'multiple-choice':
    case 'true-false':
      return { ...base, correctOptionIds: [] };
    case 'numerical':
      return { ...base, answer: 0, absoluteTolerance: null, relativeTolerance: null };
    case 'fill-blank':
      return { ...base, blanks: base.blanks.map(() => []) };
    case 'short-text':
    case 'extended-text':
    case 'math-expression':
      return { ...base, exactAnswers: [] };
    case 'programming':
      return base;
    case 'multi-part':
      return { ...base, parts: base.parts.map(p => redactQuestion(p, options)) };
  }
}

export function redactExamVersion(version: ExamVersion, options: { keepHint: boolean }): ExamVersion {
  const sections: ExamSection[] = version.sections.map(s => ({
    ...s,
    questions: s.questions.map(q => redactQuestion(q, options)),
  }));
  return { ...version, sections };
}

/**
 * Sanitise an attempt before sending it across the RPC boundary or to agent tools.
 * While an attempt is `in-progress`, unrevealed solutions and rubrics are never transmitted.
 * In `practice` / `targeted` mode, individual questions that have already been checked (`results[qid]` present)
 * retain their explanation and result so immediate feedback works without leaking unanswered items.
 */
export function sanitiseAttempt(attempt: ExamAttempt): ExamAttempt {
  if (attempt.status !== 'in-progress') return attempt;
  const keepHint = attempt.mode !== 'exam' && (attempt.practice?.showHints ?? true);
  const checkedIds = new Set(Object.keys(attempt.results));
  const sections: ExamSection[] = attempt.exam.sections.map(s => ({
    ...s,
    questions: s.questions.map(q => (attempt.mode !== 'exam' && checkedIds.has(q.id) ? q : redactQuestion(q, { keepHint }))),
  }));
  return {
    ...attempt,
    exam: { ...attempt.exam, sections },
  };
}

export interface GraphConceptView {
  id: Id;
  name: string;
  statement: string;
  sessionIds: string[];
}

export interface GraphSessionView {
  id: string;
  title: string;
}

export interface ExamSummaryView {
  id: Id;
  subjectId: Id;
  origin: Exam['origin'];
  createdAt: number;
  updatedAt: number;
  archived: boolean;
  versionCount: number;
  /** Redacted if an active exam-mode attempt is currently running on this exam. */
  hasActiveExamAttempt: boolean;
  latestVersion: ExamVersion;
}

export interface JobView extends Omit<GenerationJob, 'config'> {
  warnings: string[];
  activity?: string;
}

export interface ChatMessageView extends Omit<ChatMessage, 'pendingAttachments' | 'saveAttachmentsAsDocuments'> {
  activity?: string;
}

export interface AppSnapshot {
  revision: number;
  now: number;
  settings: PluginSettings;
  subjects: Subject[];
  documents: SourceDocument[];
  exams: ExamSummaryView[];
  attempts: ExamAttempt[];
  attemptSummaries: Record<Id, AttemptSummary>;
  analytics: Record<Id, SubjectAnalytics>;
  evidenceCount: number;
  jobs: JobView[];
  chatMessages: ChatMessageView[];
  graph: {
    concepts: GraphConceptView[];
    prerequisites: { from: Id; to: Id }[];
    sessions: GraphSessionView[];
  };
}

export type { MarkingResult, AssessmentEvidence };

/** Public worker metadata only: prompts, inputs and results stay on the backend. */
export interface WorkerActivityView {
  id: string;
  definitionId: string;
  status: import('../backend/host.ts').TaskStatus;
  turns: number;
  activity?: string;
  error?: string;
}

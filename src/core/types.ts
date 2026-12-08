import type { SyllabusCoverageReport } from './syllabus-coverage.ts';

/**
 * ExamHarness domain model (data format version 1).
 *
 * All identifiers are opaque strings (UUIDs); all timestamps are epoch milliseconds.
 * Historical reproducibility: an ExamAttempt embeds a deep frozen copy of the
 * ExamVersion it was started against, so later edits never change past attempts.
 */

export const DATA_FORMAT_VERSION = 1 as const;
export const EXPORT_FORMAT = 'examharness-export' as const;

export type Id = string;
export type Millis = number;

export type CognitiveLevel = 'recall' | 'comprehension' | 'application' | 'analysis' | 'evaluation' | 'synthesis';
export const COGNITIVE_LEVELS: readonly CognitiveLevel[] = ['recall', 'comprehension', 'application', 'analysis', 'evaluation', 'synthesis'];

export type Difficulty = 'foundation' | 'standard' | 'challenging';
export const DIFFICULTIES: readonly Difficulty[] = ['foundation', 'standard', 'challenging'];

export type QuestionType =
  | 'single-choice'
  | 'multiple-choice'
  | 'true-false'
  | 'numerical'
  | 'short-text'
  | 'extended-text'
  | 'math-expression'
  | 'programming'
  | 'fill-blank'
  | 'multi-part';

export const QUESTION_TYPES: readonly QuestionType[] = [
  'single-choice', 'multiple-choice', 'true-false', 'numerical', 'short-text',
  'extended-text', 'math-expression', 'programming', 'fill-blank', 'multi-part',
];

/** Provenance of a rubric: an official/imported mark scheme versus a model-authored or user-authored one. */
export type RubricOrigin = 'official' | 'user' | 'ai-generated';

export interface RubricCriterion {
  id: Id;
  description: string;
  marks: number;
}

export interface MarkingRubric {
  origin: RubricOrigin;
  criteria: RubricCriterion[];
  /** Model or exemplar answer shown after submission. */
  exemplar: string;
  acceptedAlternatives: string[];
  notes: string;
}

export interface ChoiceOption {
  id: Id;
  text: string;
}

export interface SourceReference {
  documentId: Id;
  /** Free text locator such as "Page 3" or "Q4(b)". */
  locator: string;
}

interface QuestionBase {
  id: Id;
  type: QuestionType;
  /** Display number such as "1", "4(b)". */
  number: string;
  /** Markdown prompt. */
  prompt: string;
  marks: number;
  topicIds: Id[];
  conceptIds: Id[];
  cognitiveLevel: CognitiveLevel | null;
  difficulty: Difficulty | null;
  hint: string;
  explanation: string;
  rubric: MarkingRubric;
  sources: SourceReference[];
}

export interface ChoiceQuestion extends QuestionBase {
  type: 'single-choice' | 'multiple-choice' | 'true-false';
  options: ChoiceOption[];
  correctOptionIds: Id[];
  /** multiple-choice only: award proportional credit for partially-correct selections. */
  partialCredit: boolean;
}

export interface NumericalQuestion extends QuestionBase {
  type: 'numerical';
  answer: number;
  /** Absolute tolerance; null means use the relative tolerance / settings default. */
  absoluteTolerance: number | null;
  relativeTolerance: number | null;
  unit: string;
}

export interface FillBlankQuestion extends QuestionBase {
  type: 'fill-blank';
  /** One accepted-answer list per blank, in order. Blanks in the prompt are written as "___". */
  blanks: string[][];
  caseSensitive: boolean;
}

export interface TextQuestion extends QuestionBase {
  type: 'short-text' | 'extended-text' | 'math-expression';
  /** Short answers may be exactly-markable against these (normalised); empty means AI/manual marking only. */
  exactAnswers: string[];
}

export interface ProgrammingQuestion extends QuestionBase {
  type: 'programming';
  language: string;
  starterCode: string;
}

export interface MultiPartQuestion extends QuestionBase {
  type: 'multi-part';
  parts: Question[];
}

export type Question = ChoiceQuestion | NumericalQuestion | FillBlankQuestion | TextQuestion | ProgrammingQuestion | MultiPartQuestion;

export interface ExamSection {
  id: Id;
  title: string;
  instructions: string;
  questions: Question[];
}

export interface NegativeMarking {
  enabled: boolean;
  /** Fraction of the question's marks deducted for a wrong objective answer, e.g. 0.25. */
  penaltyFraction: number;
  /** When false, the exam total cannot go below zero. Per-question scores are always >= -marks. */
  allowNegativeTotal: boolean;
}

export interface ExamConditions {
  durationMinutes: number | null;
  negativeMarking: NegativeMarking;
  permittedResources: string;
}

export interface ExamVersion {
  id: Id;
  examId: Id;
  versionNumber: number;
  createdAt: Millis;
  title: string;
  instructions: string;
  conditions: ExamConditions;
  sections: ExamSection[];
}

export type ExamOrigin = 'manual' | 'generated' | 'imported' | 'targeted' | 'example';

export interface Exam {
  id: Id;
  subjectId: Id;
  origin: ExamOrigin;
  createdAt: Millis;
  updatedAt: Millis;
  /** Ordered history; the last element is the current editable version. Never mutated once an attempt references it. */
  versions: ExamVersion[];
  archived: boolean;
}

export interface SyllabusTopic {
  /** Learner override for knowledge coverage; does not imply assessment evidence. */
  alreadyKnown?: boolean;
  id: Id;
  name: string;
  description: string;
  /** Relative examination weighting (any non-negative scale; normalised for display). */
  weight: number;
  conceptIds: Id[];
  learningObjectives: string[];
}

export interface GradeBoundary {
  grade: string;
  /** Minimum percentage (0-100) to obtain this grade. */
  minPercent: number;
}

export interface Subject {
  id: Id;
  name: string;
  description: string;
  examDate: string | null; // ISO date (YYYY-MM-DD)
  targetGrade: string;
  topics: SyllabusTopic[];
  assessmentStructure: string;
  gradeBoundaries: GradeBoundary[];
  conceptIds: Id[];
  documentIds: Id[];
  createdAt: Millis;
  updatedAt: Millis;
}

export type DocumentKind =
  | 'past-paper' | 'mark-scheme' | 'examiner-report' | 'lecture-slides'
  | 'syllabus' | 'revision-notes' | 'sample-questions' | 'regulations' | 'other';

export const DOCUMENT_KINDS: readonly DocumentKind[] = [
  'past-paper', 'mark-scheme', 'examiner-report', 'lecture-slides', 'syllabus',
  'revision-notes', 'sample-questions', 'regulations', 'other',
];

export interface SourceDocument {
  id: Id;
  subjectId: Id;
  name: string;
  kind: DocumentKind;
  /** sha256 of the converted Markdown; used to detect duplicate imports. */
  fingerprint: string;
  characters: number;
  notices: string[];
  importedAt: Millis;
}

export type AttemptMode = 'exam' | 'practice' | 'targeted';
export type AttemptStatus = 'in-progress' | 'submitted' | 'marking' | 'marked';

export interface PracticeOptions {
  timed: boolean;
  showHints: boolean;
  maxRetries: number;
}

/** A stored answer. The shape depends on the question type. */
export type AnswerValue =
  | { kind: 'choice'; optionIds: Id[] }
  | { kind: 'number'; value: number | null; raw: string }
  | { kind: 'text'; text: string }
  | { kind: 'blanks'; values: string[] }
  | { kind: 'parts'; parts: Record<Id, AnswerValue> };

export interface QuestionResponse {
  questionId: Id;
  answer: AnswerValue | null;
  flagged: boolean;
  updatedAt: Millis;
  /** Accumulated milliseconds while this question was focused. */
  timeSpentMs: number;
  /** Practice mode: number of checks performed. */
  checks: number;
}

export type MarkingMethod = 'deterministic' | 'ai' | 'manual' | 'unanswered' | 'pending';

export interface CriterionMark {
  criterionId: Id | null;
  description: string;
  awarded: number;
  max: number;
  comment: string;
}

export interface MarkOverride {
  at: Millis;
  previousAwarded: number;
  awarded: number;
  reason: string;
}

export interface MarkingResult {
  questionId: Id;
  method: MarkingMethod;
  awarded: number;
  max: number;
  correct: boolean | null;
  criteria: CriterionMark[];
  explanation: string;
  missing: string[];
  misconceptions: string[];
  improvements: string[];
  conceptIds: Id[];
  manualReviewAdvised: boolean;
  /** True for AI-assigned marks: they are provisional estimates. */
  provisional: boolean;
  error: string | null;
  overrides: MarkOverride[];
  markedAt: Millis | null;
  /** Child results for multi-part questions. */
  parts?: MarkingResult[];
}

export interface MarkingJob {
  questionId: Id;
  requestId: Id;
  taskId: Id | null;
  status: 'pending' | 'running' | 'applied' | 'failed';
  error: string | null;
}

export interface ExamAttempt {
  id: Id;
  examId: Id;
  subjectId: Id;
  mode: AttemptMode;
  status: AttemptStatus;
  /** Frozen exam snapshot (questions and marking criteria) at attempt start. */
  exam: ExamVersion;
  practice: PracticeOptions | null;
  startedAt: Millis;
  /** Absolute deadline computed at start; null for untimed. */
  deadline: Millis | null;
  submittedAt: Millis | null;
  autoSubmitted: boolean;
  responses: Record<Id, QuestionResponse>;
  results: Record<Id, MarkingResult>;
  markingJobs: MarkingJob[];
  /** Concept IDs of the attempt overall, cached for quick filtering. */
  conceptIds: Id[];
}

/** Durable assessment evidence derived from marked attempts (one row per question per concept/topic). */
export interface AssessmentEvidence {
  id: Id;
  attemptId: Id;
  subjectId: Id;
  questionId: Id;
  conceptId: Id | null;
  topicId: Id | null;
  questionType: QuestionType;
  difficulty: Difficulty | null;
  cognitiveLevel: CognitiveLevel | null;
  /** Fraction of marks obtained, clamped to [0,1]. */
  score: number;
  marks: number;
  provisional: boolean;
  at: Millis;
  misconceptions: string[];
}

export interface ModelPin {
  provider: string;
  id: string;
  thinkingLevel?: string;
}

export type FeedbackVerbosity = 'brief' | 'standard' | 'detailed';
export type MarkingBehaviour = 'ai-when-needed' | 'manual-only';

export interface PluginSettings {
  defaultDurationMinutes: number;
  defaultQuestionCount: number;
  defaultTargetGrade: string;
  markingBehaviour: MarkingBehaviour;
  numericalRelativeTolerance: number;
  defaultNegativeMarking: NegativeMarking;
  modelOverride: ModelPin | null;
  feedbackVerbosity: FeedbackVerbosity;
  autoSaveSeconds: number;
  /** Half-life (days) for recency weighting of evidence in mastery estimates. */
  evidenceHalfLifeDays: number;
  /** Minimum effective evidence before a mastery estimate is displayed. */
  minEvidence: number;
}

export type GenerationStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted' | 'applied';

export interface GenerationJob {
  id: Id;
  kind: 'generate-exam' | 'extract-paper';
  subjectId: Id;
  requestId: Id;
  taskId: Id | null;
  status: GenerationStatus;
  createdAt: Millis;
  error: string | null;
  /** Generation configuration or extraction input description. */
  config: unknown;
  /** Extraction / generation result awaiting review (not yet saved as an exam). */
  draft: ExamVersion | null;
  /** Exam created when the draft was accepted. */
  examId: Id | null;
}

export interface ChatAttachmentSummary {
  name: string;
  kind: DocumentKind;
  characters: number;
}

export interface ChatPendingAttachment extends ChatAttachmentSummary {
  markdown: string;
  notices: string[];
}

export interface ChatCreatedSubjectRef {
  id: Id;
  name: string;
  action: 'created' | 'updated';
  topicCount: number;
}

export interface ChatCreatedExamRef {
  id: Id;
  subjectId: Id;
  subjectName: string;
  title: string;
  questionCount: number;
  totalMarks: number;
}

export interface ChatImportedDocRef {
  id: Id;
  subjectId: Id;
  name: string;
  duplicate: boolean;
}

export type ChatMessageStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';

export interface ChatMessage {
  id: Id;
  role: 'user' | 'assistant';
  text: string;
  createdAt: Millis;
  subjectId: Id | null;
  attachments: ChatAttachmentSummary[];
  /** Temporary attachment payloads retained only while an assistant worker turn is in flight. */
  pendingAttachments?: ChatPendingAttachment[];
  saveAttachmentsAsDocuments?: boolean;
  status: ChatMessageStatus;
  requestId: Id | null;
  taskId: Id | null;
  error: string | null;
  createdSubjects: ChatCreatedSubjectRef[];
  createdExams: ChatCreatedExamRef[];
  importedDocuments: ChatImportedDocRef[];
  warnings: string[];
}

export interface ExamHarnessState {
  version: typeof DATA_FORMAT_VERSION;
  revision: number;
  settings: PluginSettings;
  subjects: Subject[];
  documents: SourceDocument[];
  exams: Exam[];
  attempts: ExamAttempt[];
  evidence: AssessmentEvidence[];
  jobs: GenerationJob[];
  chatMessages: ChatMessage[];
  syllabusCoverage: Record<string, SyllabusCoverageReport>;
}

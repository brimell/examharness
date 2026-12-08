import { randomId } from './ids.ts';
import { validateBoundaries } from './exam.ts';
import { COGNITIVE_LEVELS, DIFFICULTIES, QUESTION_TYPES } from './types.ts';
import type {
  CognitiveLevel, CriterionMark, Difficulty, ExamConditions, ExamSection, ExamVersion, GradeBoundary, Id, MarkingResult,
  MarkingRubric, Question, QuestionType, RubricOrigin, Subject,
} from './types.ts';

/* ------------------------------------------------------------------------------------------------
 * JSON Schemas for structured model output. Workers validate results against these schemas in the
 * host (submit_result) and then again with the stricter programmatic checks below.
 * ---------------------------------------------------------------------------------------------- */

const str = (max = 20000) => ({ type: 'string', maxLength: max });
const strArray = (max = 50) => ({ type: 'array', maxItems: max, items: str(2000) });

const questionProperties = {
  number: str(20),
  type: { type: 'string', enum: QUESTION_TYPES.filter(t => t !== 'multi-part') },
  prompt: str(),
  marks: { type: 'number', minimum: 0, maximum: 1000 },
  topic: str(300),
  conceptIds: strArray(),
  cognitiveLevel: { type: 'string', enum: COGNITIVE_LEVELS },
  difficulty: { type: 'string', enum: DIFFICULTIES },
  options: strArray(12),
  correctOptions: { type: 'array', maxItems: 12, items: { type: 'integer', minimum: 0, maximum: 11 } },
  partialCredit: { type: 'boolean' },
  numericAnswer: { type: 'number' },
  tolerance: { type: 'number', minimum: 0 },
  unit: str(50),
  acceptedAnswers: strArray(),
  blanks: { type: 'array', maxItems: 30, items: strArray(20) },
  language: str(40),
  starterCode: str(),
  exemplar: str(),
  criteria: { type: 'array', maxItems: 30, items: { type: 'object', additionalProperties: false, required: ['description', 'marks'], properties: { description: str(2000), marks: { type: 'number', minimum: 0, maximum: 1000 } } } },
  explanation: str(),
  hint: str(4000),
  sourceLocator: str(300),
  markSchemeFound: { type: 'boolean' },
} as const;

const leafQuestionSchema = {
  type: 'object', additionalProperties: false,
  required: ['number', 'type', 'prompt', 'marks'],
  properties: questionProperties,
};

export const questionSchema = {
  type: 'object', additionalProperties: false,
  required: ['number', 'type', 'prompt', 'marks'],
  properties: {
    ...questionProperties,
    type: { type: 'string', enum: QUESTION_TYPES },
    parts: { type: 'array', maxItems: 20, items: leafQuestionSchema },
  },
} as const;

export const examSectionsSchema = {
  type: 'array', minItems: 1, maxItems: 20,
  items: {
    type: 'object', additionalProperties: false, required: ['title', 'questions'],
    properties: { title: str(300), instructions: str(4000), questions: { type: 'array', maxItems: 200, items: questionSchema } },
  },
} as const;

export const examResultSchema = {
  type: 'object', additionalProperties: false,
  required: ['title', 'sections'],
  properties: {
    title: str(300),
    instructions: str(8000),
    durationMinutes: { type: 'number', minimum: 0, maximum: 1440 },
    warnings: strArray(),
    sections: examSectionsSchema,
  },
} as const;

export const chatSubjectSpecSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['name'],
  properties: {
    action: { type: 'string', enum: ['create', 'update'] },
    existingSubjectId: str(100),
    name: str(200),
    description: str(2000),
    examDate: str(20),
    targetGrade: str(60),
    assessmentStructure: str(2000),
    conceptIds: strArray(60),
    topics: {
      type: 'array',
      maxItems: 40,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name'],
        properties: {
          name: str(200),
          description: str(1000),
          weight: { type: 'number', minimum: 0, maximum: 1000 },
          learningObjectives: strArray(20),
          conceptIds: strArray(30),
        },
      },
    },
    gradeBoundaries: {
      type: 'array',
      maxItems: 15,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['grade', 'minPercent'],
        properties: {
          grade: str(40),
          minPercent: { type: 'number', minimum: 0, maximum: 100 },
        },
      },
    },
  },
} as const;

export const chatExamSpecSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'sections'],
  properties: {
    subjectId: str(100),
    subjectName: str(200),
    title: str(300),
    instructions: str(8000),
    durationMinutes: { type: 'number', minimum: 0, maximum: 1440 },
    permittedResources: str(500),
    warnings: strArray(),
    sections: examSectionsSchema,
  },
} as const;

export const chatBuilderResultSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['reply', 'subjects', 'exams'],
  properties: {
    reply: str(12000),
    subjects: { type: 'array', maxItems: 10, items: chatSubjectSpecSchema },
    exams: { type: 'array', maxItems: 10, items: chatExamSpecSchema },
  },
} as const;

export const markingResultSchema = {
  type: 'object', additionalProperties: false,
  required: ['awardedMarks', 'maxMarks', 'criteria', 'explanation', 'missing', 'misconceptions', 'improvements', 'conceptIds', 'manualReviewAdvised'],
  properties: {
    awardedMarks: { type: 'number' },
    maxMarks: { type: 'number' },
    criteria: { type: 'array', maxItems: 30, items: { type: 'object', additionalProperties: false, required: ['description', 'awarded', 'max', 'comment'], properties: { criterionId: str(100), description: str(2000), awarded: { type: 'number' }, max: { type: 'number' }, comment: str(4000) } } },
    explanation: str(),
    missing: strArray(),
    misconceptions: strArray(),
    improvements: strArray(),
    conceptIds: strArray(),
    manualReviewAdvised: { type: 'boolean' },
  },
} as const;

/* ------------------------------------------------------------------------------------------------
 * Programmatic validation helpers
 * ---------------------------------------------------------------------------------------------- */

export class ValidationError extends Error {}
function fail(message: string): never { throw new ValidationError(message); }
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const asString = (v: unknown, fallback = ''): string => typeof v === 'string' ? v : fallback;
const asStrings = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
const asNumber = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) ? v : null;

export interface RawQuestion {
  number?: string; type?: string; prompt?: string; marks?: number; topic?: string; conceptIds?: string[];
  cognitiveLevel?: string; difficulty?: string; options?: string[]; correctOptions?: number[];
  correctOptionIndex?: number; partialCredit?: boolean; numericAnswer?: number;
  tolerance?: number; unit?: string; acceptedAnswers?: string[]; blanks?: string[][]; language?: string;
  starterCode?: string; exemplar?: string; criteria?: { description: string; marks: number }[]; explanation?: string;
  hint?: string; sourceLocator?: string; markSchemeFound?: boolean; parts?: RawQuestion[];
}

export interface RawChatSubjectTopic {
  name?: string;
  description?: string;
  weight?: number;
  learningObjectives?: string[];
  conceptIds?: string[];
}

export interface RawChatSubjectSpec {
  action?: 'create' | 'update' | string;
  existingSubjectId?: string;
  name?: string;
  description?: string;
  examDate?: string;
  targetGrade?: string;
  assessmentStructure?: string;
  conceptIds?: string[];
  topics?: RawChatSubjectTopic[];
  gradeBoundaries?: { grade?: string; minPercent?: number }[];
}

export interface RawChatExamSpec {
  subjectId?: string;
  subjectName?: string;
  title?: string;
  instructions?: string;
  durationMinutes?: number;
  permittedResources?: string;
  warnings?: string[];
  sections?: { title?: string; instructions?: string; questions?: RawQuestion[] }[];
}

export interface RawChatBuilderResult {
  reply?: string;
  subjects?: RawChatSubjectSpec[];
  exams?: RawChatExamSpec[];
}

export interface DraftContext {
  subject: Subject;
  /** Rubric provenance for imported/extracted rubrics. Generated exams always use ai-generated. */
  origin: 'generated' | 'extracted';
  /** Document used as source for extraction (for source references). */
  sourceDocumentId: Id | null;
  /** Concepts the model is allowed to cite; anything else is dropped. */
  knownConceptIds: Set<Id>;
  defaultConditions: ExamConditions;
}

export interface DraftResult { exam: ExamVersion; warnings: string[]; }

function topicIdFor(subject: Subject, name: string | undefined): Id[] {
  if (!name) return [];
  const trimmed = name.trim();
  if (!trimmed) return [];
  const byId = subject.topics.find(t => t.id === trimmed);
  if (byId) return [byId.id];
  const n = trimmed.toLowerCase();
  const exact = subject.topics.find(t => t.name.trim().toLowerCase() === n);
  if (exact) return [exact.id];
  const partial = subject.topics.find(t => n.includes(t.name.trim().toLowerCase()) || t.name.trim().toLowerCase().includes(n));
  return partial ? [partial.id] : [];
}

function convertQuestion(raw: RawQuestion, ctx: DraftContext, warnings: string[], path: string): Question {
  const type = (QUESTION_TYPES as readonly string[]).includes(raw.type ?? '') ? raw.type as QuestionType : fail(`${path}: unsupported question type "${raw.type}".`);
  const prompt = asString(raw.prompt).trim();
  if (!prompt) warnings.push(`${path}: question text is empty — review before saving.`);
  const marks = asNumber(raw.marks);
  if (marks === null || marks < 0) fail(`${path}: marks must be a non-negative number.`);
  const extracted = ctx.origin === 'extracted';
  const rubricOrigin: RubricOrigin = extracted ? (raw.markSchemeFound ? 'official' : 'user') : 'ai-generated';
  const criteria = (raw.criteria ?? []).filter(c => isObject(c) && typeof c.description === 'string' && asNumber(c.marks) !== null).map(c => ({ id: randomId(), description: c.description, marks: c.marks }));
  const criteriaSum = criteria.reduce((n, c) => n + c.marks, 0);
  if (criteria.length && Math.abs(criteriaSum - (marks as number)) > 1e-6) warnings.push(`${path}: rubric criteria total ${criteriaSum} but the question is worth ${marks} marks.`);
  const rubric: MarkingRubric = { origin: rubricOrigin, criteria, exemplar: asString(raw.exemplar), acceptedAlternatives: asStrings(raw.acceptedAnswers), notes: '' };
  const conceptIds = asStrings(raw.conceptIds).filter(id => ctx.knownConceptIds.has(id));
  const dropped = asStrings(raw.conceptIds).length - conceptIds.length;
  if (dropped > 0) warnings.push(`${path}: ${dropped} unknown concept reference${dropped === 1 ? '' : 's'} removed.`);
  const base = {
    id: randomId(), number: asString(raw.number, path), prompt, marks: marks as number,
    topicIds: topicIdFor(ctx.subject, raw.topic), conceptIds,
    cognitiveLevel: (COGNITIVE_LEVELS as readonly string[]).includes(raw.cognitiveLevel ?? '') ? raw.cognitiveLevel as CognitiveLevel : null,
    difficulty: (DIFFICULTIES as readonly string[]).includes(raw.difficulty ?? '') ? raw.difficulty as Difficulty : null,
    hint: asString(raw.hint), explanation: asString(raw.explanation), rubric,
    sources: ctx.sourceDocumentId ? [{ documentId: ctx.sourceDocumentId, locator: asString(raw.sourceLocator, `Question ${asString(raw.number)}`) }] : [],
  };
  if (raw.topic && !base.topicIds.length && ctx.subject.topics.length) warnings.push(`${path}: topic "${raw.topic}" does not match a syllabus topic.`);
  switch (type) {
    case 'single-choice': case 'multiple-choice': case 'true-false': {
      let optionTexts = asStrings(raw.options);
      if (type === 'true-false' && optionTexts.length === 0) optionTexts = ['True', 'False'];
      const options = optionTexts.map(text => ({ id: randomId(), text }));
      if (options.length < 2) fail(`${path}: a choice question needs at least two options.`);
      const rawIndices = Array.isArray(raw.correctOptions)
        ? raw.correctOptions
        : (typeof raw.correctOptionIndex === 'number' ? [raw.correctOptionIndex] : []);
      const indices = [...new Set(rawIndices.filter(i => Number.isInteger(i) && i >= 0 && i < options.length))];
      if (!indices.length) warnings.push(`${path}: no correct option ${extracted ? 'found in the mark scheme' : 'supplied'} — set the answer before saving.`);
      if (type !== 'multiple-choice' && indices.length > 1) fail(`${path}: a single-answer question has ${indices.length} correct options.`);
      const partialCredit = type === 'multiple-choice' ? (typeof raw.partialCredit === 'boolean' ? raw.partialCredit : false) : false;
      return { ...base, type, options, correctOptionIds: indices.map(i => (options[i] as { id: Id }).id), partialCredit };
    }
    case 'numerical': {
      const answer = asNumber(raw.numericAnswer);
      if (answer === null) warnings.push(`${path}: no numerical answer ${extracted ? 'found' : 'supplied'} — set it before saving.`);
      return { ...base, type, answer: answer ?? Number.NaN, absoluteTolerance: asNumber(raw.tolerance), relativeTolerance: null, unit: asString(raw.unit) };
    }
    case 'fill-blank': {
      const blanks = Array.isArray(raw.blanks) ? raw.blanks.map(asStrings) : [];
      const count = (prompt.match(/_{3,}/g) ?? []).length;
      if (count !== blanks.length) warnings.push(`${path}: prompt has ${count} blanks but ${blanks.length} answer lists were supplied.`);
      return { ...base, type, blanks, caseSensitive: false };
    }
    case 'short-text': case 'extended-text': case 'math-expression':
      if (!rubric.exemplar && !criteria.length && !rubric.acceptedAlternatives.length) warnings.push(`${path}: no ${extracted ? 'mark scheme entry' : 'rubric'} — AI marking will rely on the question alone.`);
      return { ...base, type, exactAnswers: type === 'extended-text' ? [] : asStrings(raw.acceptedAnswers) };
    case 'programming':
      return { ...base, type, language: asString(raw.language, 'text'), starterCode: asString(raw.starterCode) };
    case 'multi-part': {
      const parts = (raw.parts ?? []).map((p, i) => convertQuestion(p, ctx, warnings, `${path}(${String.fromCharCode(97 + i)})`));
      if (!parts.length) fail(`${path}: a multi-part question needs parts.`);
      if (parts.some(p => p.type === 'multi-part')) fail(`${path}: nested multi-part questions are not supported.`);
      const sum = parts.reduce((n, p) => n + p.marks, 0);
      return { ...base, type, marks: sum, parts };
    }
  }
}

/** Convert a schema-valid model result into an ExamVersion draft with fresh IDs and review warnings. */
export function draftFromModel(result: unknown, ctx: DraftContext): DraftResult {
  if (!isObject(result) || !Array.isArray(result.sections)) fail('The model returned no examination structure.');
  const r = result as { title?: string; instructions?: string; durationMinutes?: number; permittedResources?: string; warnings?: string[]; sections: { title?: string; instructions?: string; questions?: RawQuestion[] }[] };
  const warnings = asStrings(r.warnings).map(w => `Model note: ${w}`);
  const sections: ExamSection[] = r.sections.map((s, si) => ({
    id: randomId(), title: asString(s.title, `Section ${si + 1}`), instructions: asString(s.instructions),
    questions: (s.questions ?? []).map((q, qi) => convertQuestion(q, ctx, warnings, `Q${asString(q?.number, `${si + 1}.${qi + 1}`)}`)),
  }));
  const count = sections.reduce((n, s) => n + s.questions.length, 0);
  if (count === 0) warnings.push('No questions were found. Nothing has been invented; add questions manually or try another document.');
  const duration = asNumber(r.durationMinutes);
  const now = Date.now();
  return {
    warnings,
    exam: {
      id: randomId(), examId: '', versionNumber: 1, createdAt: now,
      title: asString(r.title).trim() || 'Untitled examination', instructions: asString(r.instructions),
      conditions: {
        ...structuredClone(ctx.defaultConditions),
        durationMinutes: duration !== null ? (duration > 0 ? duration : null) : ctx.defaultConditions.durationMinutes,
        ...(typeof r.permittedResources === 'string' && r.permittedResources.trim()
          ? { permittedResources: r.permittedResources.trim() }
          : {}),
      },
      sections,
    },
  };
}

/** Validate a chatbot subject/exam builder result inside the worker loop so missing fields can be self-corrected. */
export function validateChatBuilderResult(raw: unknown): RawChatBuilderResult {
  if (!isObject(raw)) fail('Chatbot result must be a JSON object.');
  const reply = asString(raw.reply).trim();
  const subjects = Array.isArray(raw.subjects) ? (raw.subjects as RawChatSubjectSpec[]) : fail('subjects must be an array.');
  const exams = Array.isArray(raw.exams) ? (raw.exams as RawChatExamSpec[]) : fail('exams must be an array.');
  if (!reply && !subjects.length && !exams.length) {
    fail('Provide a non-empty reply or at least one generated subject or examination.');
  }

  for (let i = 0; i < subjects.length; i++) {
    const sub = subjects[i];
    if (!isObject(sub) || !asString(sub.name).trim()) {
      fail(`Subject ${i + 1}: name is required.`);
    }
    const dateStr = asString(sub.examDate).trim();
    if (dateStr && !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      fail(`Subject "${sub.name}": examDate must use YYYY-MM-DD format or be omitted.`);
    }
    if (Array.isArray(sub.topics)) {
      for (let ti = 0; ti < sub.topics.length; ti++) {
        const t = sub.topics[ti];
        if (!isObject(t) || !asString(t.name).trim()) {
          fail(`Subject "${sub.name}" topic ${ti + 1}: topic name is required.`);
        }
      }
    }
    if (Array.isArray(sub.gradeBoundaries) && sub.gradeBoundaries.length > 0) {
      const parsed: GradeBoundary[] = sub.gradeBoundaries.map((b, bi) => {
        if (!isObject(b) || !asString(b.grade).trim()) fail(`Subject "${sub.name}" boundary ${bi + 1}: grade is required.`);
        const minPercent = asNumber(b.minPercent);
        if (minPercent === null) fail(`Subject "${sub.name}" boundary ${bi + 1}: minPercent must be numeric.`);
        return { grade: asString(b.grade).trim(), minPercent };
      });
      const gbErr = validateBoundaries(parsed);
      if (gbErr) fail(`Subject "${sub.name}": ${gbErr}`);
    }
  }

  const dummyConditions: ExamConditions = {
    durationMinutes: 60,
    negativeMarking: { enabled: false, penaltyFraction: 0.25, allowNegativeTotal: false },
    permittedResources: '',
  };
  for (let i = 0; i < exams.length; i++) {
    const ex = exams[i];
    if (!isObject(ex) || !asString(ex.title).trim()) {
      fail(`Examination ${i + 1}: title is required.`);
    }
    const placeholderSubject: Subject = {
      id: 'preview',
      name: asString(ex.subjectName, 'Subject'),
      description: '',
      examDate: null,
      targetGrade: '',
      topics: [],
      assessmentStructure: '',
      gradeBoundaries: [],
      conceptIds: [],
      documentIds: [],
      createdAt: 0,
      updatedAt: 0,
    };
    const draft = draftFromModel(ex, {
      subject: placeholderSubject,
      origin: 'generated',
      sourceDocumentId: null,
      knownConceptIds: new Set(),
      defaultConditions: dummyConditions,
    });
    const errors = validateExamVersion(draft.exam, { forStart: true });
    if (errors.length) {
      fail(`Examination "${ex.title}": ${errors.join(' ')}`);
    }
  }

  return { reply, subjects, exams };
}

/** Structural validation of an exam the user is about to save or start. Returns blocking errors. */
export function validateExamVersion(exam: ExamVersion, { forStart = false } = {}): string[] {
  const errors: string[] = [];
  if (!exam.title.trim()) errors.push('The examination needs a title.');
  const d = exam.conditions.durationMinutes;
  if (d !== null && (!Number.isFinite(d) || d <= 0 || d > 1440)) errors.push('Duration must be between 1 and 1440 minutes, or untimed.');
  const nm = exam.conditions.negativeMarking;
  if (!Number.isFinite(nm.penaltyFraction) || nm.penaltyFraction < 0 || nm.penaltyFraction > 1) errors.push('Negative-marking penalty must be between 0 and 1.');
  const ids = new Set<string>();
  const visit = (q: Question, label: string) => {
    if (ids.has(q.id)) errors.push(`${label}: duplicate question ID.`); ids.add(q.id);
    if (!q.prompt.trim()) errors.push(`${label}: question text is empty.`);
    if (!Number.isFinite(q.marks) || q.marks < 0) errors.push(`${label}: marks must be zero or more.`);
    switch (q.type) {
      case 'single-choice': case 'multiple-choice': case 'true-false':
        if (q.options.length < 2) errors.push(`${label}: needs at least two options.`);
        if (!q.correctOptionIds.length) errors.push(`${label}: no correct option set.`);
        if (q.correctOptionIds.some(id => !q.options.some(o => o.id === id))) errors.push(`${label}: correct option refers to a missing option.`);
        if (q.type !== 'multiple-choice' && q.correctOptionIds.length > 1) errors.push(`${label}: single-answer question has more than one correct option.`);
        break;
      case 'numerical':
        if (!Number.isFinite(q.answer)) errors.push(`${label}: numerical answer is not set.`);
        if (q.absoluteTolerance !== null && !(q.absoluteTolerance >= 0)) errors.push(`${label}: tolerance must be zero or more.`);
        if (q.relativeTolerance !== null && !(q.relativeTolerance >= 0)) errors.push(`${label}: tolerance must be zero or more.`);
        break;
      case 'fill-blank':
        if (!q.blanks.length || q.blanks.some(b => !b.some(x => x.trim()))) errors.push(`${label}: every blank needs at least one accepted answer.`);
        break;
      case 'multi-part':
        if (!q.parts.length) errors.push(`${label}: needs at least one part.`);
        q.parts.forEach((p, i) => visit(p, `${label}(${String.fromCharCode(97 + i)})`));
        break;
      default: break;
    }
  };
  exam.sections.forEach(s => s.questions.forEach(q => visit(q, `Q${q.number}`)));
  if (forStart && ids.size === 0) errors.push('The examination has no questions.');
  return errors;
}

/**
 * Validate and clamp an AI marking result. Never trusts the model's arithmetic: the awarded total is
 * recomputed from criteria when they are supplied, and every value is bounded to the question maximum.
 */
export function validateMarking(raw: unknown, question: Question, knownConceptIds: Set<Id>): MarkingResult {
  if (!isObject(raw)) fail('Marking result is not an object.');
  const r = raw as Record<string, unknown>;
  const max = question.marks;
  const awardedRaw = asNumber(r.awardedMarks);
  if (awardedRaw === null) fail('Marking result has no numeric awarded mark.');
  const notes: string[] = [];
  if (asNumber(r.maxMarks) !== null && Math.abs((r.maxMarks as number) - max) > 1e-9) notes.push(`The marker reported a maximum of ${r.maxMarks}; the question maximum of ${max} was enforced.`);
  const criteria: CriterionMark[] = (Array.isArray(r.criteria) ? r.criteria : []).filter(isObject).map(c => {
    const cmax = Math.max(0, asNumber(c.max) ?? 0);
    const rubricCriterion = question.rubric.criteria.find(x => x.id === c.criterionId || x.description === c.description);
    const boundMax = rubricCriterion ? rubricCriterion.marks : cmax;
    return { criterionId: rubricCriterion?.id ?? null, description: asString(c.description), max: boundMax, awarded: Math.min(boundMax, Math.max(0, asNumber(c.awarded) ?? 0)), comment: asString(c.comment) };
  });
  let awarded = awardedRaw as number;
  const criteriaMax = criteria.reduce((n, c) => n + c.max, 0);
  if (criteria.length && Math.abs(criteriaMax - max) < 1e-6) {
    const sum = criteria.reduce((n, c) => n + c.awarded, 0);
    if (Math.abs(sum - awarded) > 1e-6) notes.push(`Awarded mark recomputed from criteria (${sum}) instead of the reported ${awarded}.`);
    awarded = sum;
  }
  if (awarded < 0 || awarded > max) notes.push(`Awarded mark ${awarded} was outside 0–${max} and has been clamped.`);
  awarded = Math.round(Math.min(max, Math.max(0, awarded)) * 1000) / 1000;
  const conceptIds = asStrings(r.conceptIds).filter(id => knownConceptIds.has(id));
  return {
    questionId: question.id, method: 'ai', awarded, max, correct: max > 0 ? awarded >= max - 1e-9 : null, criteria,
    explanation: [asString(r.explanation), ...notes].filter(Boolean).join('\n\n'),
    missing: asStrings(r.missing), misconceptions: asStrings(r.misconceptions), improvements: asStrings(r.improvements),
    conceptIds: [...new Set([...question.conceptIds, ...conceptIds])],
    manualReviewAdvised: r.manualReviewAdvised === true || notes.length > 0 || question.rubric.origin === 'ai-generated' && question.rubric.criteria.length === 0,
    provisional: true, error: null, overrides: [], markedAt: Date.now(),
  };
}

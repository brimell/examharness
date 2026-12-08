import type {
  AnswerValue, ChoiceQuestion, FillBlankQuestion, MarkingResult, NegativeMarking,
  NumericalQuestion, Question, TextQuestion, MultiPartQuestion,
} from './types.ts';

/** Questions whose type can always be marked deterministically. */
export function isObjective(question: Question): boolean {
  switch (question.type) {
    case 'single-choice': case 'multiple-choice': case 'true-false': case 'numerical': case 'fill-blank':
      return true;
    case 'short-text': case 'math-expression':
      return question.exactAnswers.length > 0;
    case 'multi-part':
      return question.parts.every(isObjective);
    default:
      return false;
  }
}

export interface MarkingOptions {
  negativeMarking: NegativeMarking;
  /** Default relative tolerance for numerical answers when the question specifies none. */
  relativeTolerance: number;
}

export function emptyResult(question: Question, method: MarkingResult['method']): MarkingResult {
  return {
    questionId: question.id, method, awarded: 0, max: question.marks, correct: null, criteria: [],
    explanation: '', missing: [], misconceptions: [], improvements: [], conceptIds: [...question.conceptIds],
    manualReviewAdvised: false, provisional: false, error: null, overrides: [], markedAt: null,
  };
}

/** Normalise free text for exact comparison: case, Unicode form, whitespace and trailing punctuation. */
export function normaliseText(value: string, caseSensitive = false): string {
  let text = value.normalize('NFKC').replace(/\s+/g, ' ').trim().replace(/[.;,!]+$/, '').trim();
  if (!caseSensitive) text = text.toLowerCase();
  return text;
}

/** Normalise a mathematical expression: remove all whitespace, unify multiplication signs and case. */
export function normaliseExpression(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, '').replace(/[×·]/g, '*').replace(/−/g, '-').toLowerCase();
}

/** Parse a numerical answer string, accepting thousands separators and scientific notation. */
export function parseNumber(raw: string): number | null {
  const cleaned = raw.trim().replace(/(?<=\d)[,_ ](?=\d{3}\b)/g, '').replace(/−/g, '-');
  if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

export function withinTolerance(expected: number, actual: number, absolute: number | null, relative: number | null): boolean {
  const diff = Math.abs(expected - actual);
  if (absolute !== null && diff <= absolute + Number.EPSILON * Math.max(1, Math.abs(expected))) return true;
  if (relative !== null) {
    if (expected === 0) return diff <= relative;
    if (diff <= Math.abs(expected) * relative + Number.EPSILON) return true;
  }
  return absolute === null && relative === null ? diff === 0 : false;
}

const round = (value: number) => Math.round(value * 1000) / 1000;

function penalty(question: Question, options: MarkingOptions): number {
  return options.negativeMarking.enabled ? -round(question.marks * options.negativeMarking.penaltyFraction) : 0;
}

function finish(result: MarkingResult, awarded: number, correct: boolean | null, explanation: string): MarkingResult {
  result.awarded = round(Math.max(-result.max, Math.min(result.max, awarded)));
  result.correct = correct;
  result.explanation = explanation;
  result.markedAt = Date.now();
  return result;
}

function markChoice(q: ChoiceQuestion, answer: AnswerValue, options: MarkingOptions): MarkingResult {
  const result = emptyResult(q, 'deterministic');
  if (answer.kind !== 'choice') return finish(result, 0, false, 'Answer has the wrong format for this question.');
  const selected = new Set(answer.optionIds.filter(id => q.options.some(o => o.id === id)));
  const correct = new Set(q.correctOptionIds);
  if (selected.size === 0) { result.method = 'unanswered'; return finish(result, 0, false, 'No option selected.'); }
  const exact = selected.size === correct.size && [...selected].every(id => correct.has(id));
  if (exact) return finish(result, q.marks, true, 'Correct.');
  if (q.type === 'multiple-choice' && q.partialCredit && correct.size > 0) {
    const hits = [...selected].filter(id => correct.has(id)).length;
    const misses = selected.size - hits;
    const fraction = Math.max(0, (hits - misses) / correct.size);
    if (fraction > 0) return finish(result, q.marks * fraction, false, `Partially correct: ${hits} of ${correct.size} correct options selected, ${misses} incorrect.`);
  }
  if (q.type === 'single-choice' || q.type === 'true-false') {
    if (selected.size > 1) return finish(result, penalty(q, options), false, 'More than one option selected.');
  }
  return finish(result, penalty(q, options), false, 'Incorrect.');
}

function markNumerical(q: NumericalQuestion, answer: AnswerValue, options: MarkingOptions): MarkingResult {
  const result = emptyResult(q, 'deterministic');
  if (answer.kind !== 'number') return finish(result, 0, false, 'Answer has the wrong format for this question.');
  const value = answer.value ?? parseNumber(answer.raw);
  if (value === null) {
    if (!answer.raw.trim()) { result.method = 'unanswered'; return finish(result, 0, false, 'No answer given.'); }
    return finish(result, penalty(q, options), false, `"${answer.raw}" is not a valid number.`);
  }
  const relative = q.absoluteTolerance === null && q.relativeTolerance === null ? options.relativeTolerance : q.relativeTolerance;
  const ok = withinTolerance(q.answer, value, q.absoluteTolerance, relative);
  return ok ? finish(result, q.marks, true, 'Correct (within tolerance).')
    : finish(result, penalty(q, options), false, `Incorrect. Expected ${q.answer}${q.unit ? ` ${q.unit}` : ''}.`);
}

function markBlanks(q: FillBlankQuestion, answer: AnswerValue): MarkingResult {
  const result = emptyResult(q, 'deterministic');
  if (answer.kind !== 'blanks') return finish(result, 0, false, 'Answer has the wrong format for this question.');
  if (q.blanks.length === 0) return finish(result, 0, null, 'This question defines no blanks.');
  if (answer.values.every(v => !v.trim())) { result.method = 'unanswered'; return finish(result, 0, false, 'No answer given.'); }
  let right = 0;
  q.blanks.forEach((accepted, index) => {
    const given = normaliseText(answer.values[index] ?? '', q.caseSensitive);
    const ok = accepted.some(a => normaliseText(a, q.caseSensitive) === given);
    if (ok) right++;
    result.criteria.push({ criterionId: null, description: `Blank ${index + 1}`, awarded: ok ? round(q.marks / q.blanks.length) : 0, max: round(q.marks / q.blanks.length), comment: ok ? 'Correct' : `Expected: ${accepted[0] ?? ''}` });
  });
  return finish(result, q.marks * right / q.blanks.length, right === q.blanks.length, `${right} of ${q.blanks.length} blanks correct.`);
}

function markExactText(q: TextQuestion, answer: AnswerValue): MarkingResult | null {
  if (answer.kind !== 'text') return finish(emptyResult(q, 'deterministic'), 0, false, 'Answer has the wrong format for this question.');
  if (!answer.text.trim()) { const r = emptyResult(q, 'unanswered'); return finish(r, 0, false, 'No answer given.'); }
  if (q.exactAnswers.length === 0) return null;
  const norm = q.type === 'math-expression' ? normaliseExpression : (s: string) => normaliseText(s);
  const ok = q.exactAnswers.some(a => norm(a) === norm(answer.text));
  if (ok) return finish(emptyResult(q, 'deterministic'), q.marks, true, 'Matches an accepted answer.');
  // A non-matching free-text answer may still be correct; defer to semantic marking.
  return null;
}

/** Whether an answer contains no learner input at all. */
export function isBlank(answer: AnswerValue | null | undefined): boolean {
  if (!answer) return true;
  switch (answer.kind) {
    case 'choice': return answer.optionIds.length === 0;
    case 'number': return !answer.raw.trim() && answer.value === null;
    case 'text': return !answer.text.trim();
    case 'blanks': return answer.values.every(v => !v.trim());
    case 'parts': return Object.values(answer.parts).every(isBlank);
  }
}

function markParts(q: MultiPartQuestion, answer: AnswerValue | null, options: MarkingOptions): MarkingResult | null {
  const parts = q.parts.map(part => markDeterministic(part, answer?.kind === 'parts' ? answer.parts[part.id] ?? null : null, options));
  if (parts.some(p => p === null)) return null;
  return aggregateParts(q, parts as MarkingResult[]);
}

/** Combine part results into a parent result. Used for both deterministic and mixed marking. */
export function aggregateParts(q: MultiPartQuestion, parts: MarkingResult[]): MarkingResult {
  const result = emptyResult(q, parts.some(p => p.method === 'ai') ? 'ai' : parts.every(p => p.method === 'unanswered') ? 'unanswered' : 'deterministic');
  result.parts = parts;
  result.max = parts.reduce((n, p) => n + p.max, 0);
  result.provisional = parts.some(p => p.provisional);
  result.manualReviewAdvised = parts.some(p => p.manualReviewAdvised);
  result.misconceptions = [...new Set(parts.flatMap(p => p.misconceptions))];
  result.conceptIds = [...new Set([...q.conceptIds, ...parts.flatMap(p => p.conceptIds)])];
  const awarded = parts.reduce((n, p) => n + p.awarded, 0);
  return finish(result, awarded, parts.every(p => p.correct === true), parts.map((p, i) => `Part ${q.parts[i]?.number ?? i + 1}: ${round(p.awarded)}/${p.max}`).join('; '));
}

/**
 * Mark a question deterministically. Returns null when the question needs semantic (AI or manual) marking.
 * Unanswered questions always score zero without any model call.
 */
export function markDeterministic(question: Question, answer: AnswerValue | null, options: MarkingOptions): MarkingResult | null {
  if (question.type === 'multi-part') return markParts(question, answer, options);
  if (isBlank(answer)) return finish(emptyResult(question, 'unanswered'), 0, false, 'Not answered.');
  const a = answer as AnswerValue;
  switch (question.type) {
    case 'single-choice': case 'multiple-choice': case 'true-false': return markChoice(question, a, options);
    case 'numerical': return markNumerical(question, a, options);
    case 'fill-blank': return markBlanks(question, a);
    case 'short-text': case 'math-expression': return markExactText(question, a);
    case 'extended-text': case 'programming': return null;
  }
}

/** Sum results into an exam total, applying the "no negative total" rule. */
export function totalMarks(results: MarkingResult[], negative: NegativeMarking): { awarded: number; max: number } {
  const max = results.reduce((n, r) => n + r.max, 0);
  let awarded = results.reduce((n, r) => n + r.awarded, 0);
  if (!negative.allowNegativeTotal) awarded = Math.max(0, awarded);
  return { awarded: round(awarded), max: round(max) };
}

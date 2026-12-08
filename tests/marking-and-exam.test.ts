import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isObjective, markDeterministic, normaliseExpression, normaliseText, parseNumber, totalMarks, withinTolerance,
} from '../src/core/marking.ts';
import {
  deadlineFor, examMaxMarks, findQuestion, formatDuration, gradeFor, isExpired, percentOf,
  questionsOf, remainingMs, validateBoundaries,
} from '../src/core/exam.ts';
import { createExampleFixtures } from '../src/core/fixtures.ts';
import type { ChoiceQuestion, FillBlankQuestion, MultiPartQuestion, NumericalQuestion, TextQuestion } from '../src/core/types.ts';

const NO_NEG = { negativeMarking: { enabled: false, penaltyFraction: 0.25, allowNegativeTotal: false }, relativeTolerance: 0.01 };
const WITH_NEG = { negativeMarking: { enabled: true, penaltyFraction: 0.25, allowNegativeTotal: false }, relativeTolerance: 0.01 };

const baseRubric = { origin: 'official' as const, criteria: [], exemplar: '', acceptedAlternatives: [], notes: '' };

describe('Deterministic marking engine', () => {
  it('marks single-choice questions with and without negative marking', () => {
    const q: ChoiceQuestion = {
      id: 'q1', type: 'single-choice', number: '1', prompt: 'Pick A', marks: 4,
      topicIds: [], conceptIds: [], cognitiveLevel: 'recall', difficulty: 'foundation',
      hint: '', explanation: '', rubric: baseRubric, sources: [],
      options: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }],
      correctOptionIds: ['a'], partialCredit: false,
    };
    assert.equal(isObjective(q), true);

    const right = markDeterministic(q, { kind: 'choice', optionIds: ['a'] }, WITH_NEG)!;
    assert.equal(right.awarded, 4);
    assert.equal(right.correct, true);
    assert.equal(right.method, 'deterministic');

    const wrongNoNeg = markDeterministic(q, { kind: 'choice', optionIds: ['b'] }, NO_NEG)!;
    assert.equal(wrongNoNeg.awarded, 0);
    assert.equal(wrongNoNeg.correct, false);

    const wrongNeg = markDeterministic(q, { kind: 'choice', optionIds: ['b'] }, WITH_NEG)!;
    assert.equal(wrongNeg.awarded, -1);
    assert.equal(wrongNeg.correct, false);

    const blank = markDeterministic(q, { kind: 'choice', optionIds: [] }, WITH_NEG)!;
    assert.equal(blank.awarded, 0);
    assert.equal(blank.method, 'unanswered');
  });

  it('supports proportional partial credit on multiple-answer multiple choice', () => {
    const q: ChoiceQuestion = {
      id: 'q2', type: 'multiple-choice', number: '2', prompt: 'Pick A and B', marks: 6,
      topicIds: [], conceptIds: [], cognitiveLevel: 'comprehension', difficulty: 'standard',
      hint: '', explanation: '', rubric: baseRubric, sources: [],
      options: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }, { id: 'c', text: 'C' }],
      correctOptionIds: ['a', 'b'], partialCredit: true,
    };
    // 1 hit, 0 wrong -> 1/2 of 6 = 3
    const half = markDeterministic(q, { kind: 'choice', optionIds: ['a'] }, NO_NEG)!;
    assert.equal(half.awarded, 3);
    assert.equal(half.correct, false);

    // 1 hit, 1 wrong -> (1 - 1)/2 = 0
    const cancelled = markDeterministic(q, { kind: 'choice', optionIds: ['a', 'c'] }, NO_NEG)!;
    assert.equal(cancelled.awarded, 0);

    // Full hit
    const full = markDeterministic(q, { kind: 'choice', optionIds: ['a', 'b'] }, NO_NEG)!;
    assert.equal(full.awarded, 6);
    assert.equal(full.correct, true);
  });

  it('handles numerical tolerances, scientific notation, zero expected value and malformed numbers', () => {
    assert.equal(parseNumber('1,250.5'), 1250.5);
    assert.equal(parseNumber('−3.2e-2'), -0.032);
    assert.equal(parseNumber('not-a-number'), null);
    assert.equal(withinTolerance(0, 0.005, null, 0.01), true);
    assert.equal(withinTolerance(100, 100.9, null, 0.01), true);
    assert.equal(withinTolerance(100, 102, null, 0.01), false);

    const q: NumericalQuestion = {
      id: 'qn', type: 'numerical', number: '3', prompt: 'AMAT', marks: 4,
      topicIds: [], conceptIds: [], cognitiveLevel: 'application', difficulty: 'standard',
      hint: '', explanation: '', rubric: baseRubric, sources: [],
      answer: 3.6, absoluteTolerance: 0.05, relativeTolerance: null, unit: 'ns',
    };
    assert.equal(markDeterministic(q, { kind: 'number', raw: '3.64', value: 3.64 }, NO_NEG)!.awarded, 4);
    assert.equal(markDeterministic(q, { kind: 'number', raw: '3.8', value: 3.8 }, WITH_NEG)!.awarded, -1);
    assert.equal(markDeterministic(q, { kind: 'number', raw: 'abc', value: null }, WITH_NEG)!.awarded, -1);
    assert.equal(markDeterministic(q, { kind: 'number', raw: '   ', value: null }, WITH_NEG)!.method, 'unanswered');
  });

  it('marks fill-in-the-blank, exact short-text, math-expression, zero-mark questions and defers non-matching free text', () => {
    assert.equal(normaliseText('  Spatial  Locality. '), 'spatial locality');
    assert.equal(normaliseExpression('1 / (1 − f)'), '1/(1-f)');

    const fb: FillBlankQuestion = {
      id: 'qfb', type: 'fill-blank', number: '4', prompt: '___ and ___', marks: 4,
      topicIds: [], conceptIds: [], cognitiveLevel: 'recall', difficulty: 'foundation',
      hint: '', explanation: '', rubric: baseRubric, sources: [],
      blanks: [['spatial'], ['temporal']], caseSensitive: false,
    };
    const resFb = markDeterministic(fb, { kind: 'blanks', values: ['Spatial', 'wrong'] }, NO_NEG)!;
    assert.equal(resFb.awarded, 2);
    assert.equal(resFb.criteria.length, 2);

    const mathQ: TextQuestion = {
      id: 'qm', type: 'math-expression', number: '5', prompt: 'Speedup', marks: 4,
      topicIds: [], conceptIds: [], cognitiveLevel: 'comprehension', difficulty: 'standard',
      hint: '', explanation: '', rubric: baseRubric, sources: [],
      exactAnswers: ['1/(1-f)'],
    };
    assert.equal(markDeterministic(mathQ, { kind: 'text', text: ' 1 / (1 − F) ' }, NO_NEG)!.awarded, 4);
    // Non-matching answer returns null so AI/rubric evaluation can check algebraic equivalence
    assert.equal(markDeterministic(mathQ, { kind: 'text', text: '(1 - f)^(-1)' }, NO_NEG), null);

    // Zero-mark diagnostic question edge case
    const zeroQ: NumericalQuestion = {
      id: 'qz', type: 'numerical', number: '0', prompt: 'Diagnostic', marks: 0,
      topicIds: [], conceptIds: [], cognitiveLevel: null, difficulty: null,
      hint: '', explanation: '', rubric: baseRubric, sources: [],
      answer: 42, absoluteTolerance: 0, relativeTolerance: null, unit: '',
    };
    const zeroRes = markDeterministic(zeroQ, { kind: 'number', raw: '42', value: 42 }, NO_NEG)!;
    assert.equal(zeroRes.awarded, 0);
    assert.equal(zeroRes.max, 0);
    assert.equal(zeroRes.correct, true);
    assert.equal(percentOf(0, 0), null);
  });

  it('aggregates multi-part objective questions and floors negative exam totals unless allowed', () => {
    const mp: MultiPartQuestion = {
      id: 'mp1', type: 'multi-part', number: '6', prompt: 'Two parts', marks: 8,
      topicIds: [], conceptIds: [], cognitiveLevel: 'application', difficulty: 'standard',
      hint: '', explanation: '', rubric: baseRubric, sources: [],
      parts: [
        {
          id: 'p1', type: 'numerical', number: '6(a)', prompt: 'A', marks: 4,
          topicIds: [], conceptIds: [], cognitiveLevel: null, difficulty: null,
          hint: '', explanation: '', rubric: baseRubric, sources: [],
          answer: 10, absoluteTolerance: 0, relativeTolerance: null, unit: '',
        },
        {
          id: 'p2', type: 'numerical', number: '6(b)', prompt: 'B', marks: 4,
          topicIds: [], conceptIds: [], cognitiveLevel: null, difficulty: null,
          hint: '', explanation: '', rubric: baseRubric, sources: [],
          answer: 20, absoluteTolerance: 0, relativeTolerance: null, unit: '',
        },
      ],
    };
    const mpRes = markDeterministic(mp, {
      kind: 'parts',
      parts: { p1: { kind: 'number', raw: '10', value: 10 }, p2: { kind: 'number', raw: '99', value: 99 } },
    }, WITH_NEG)!;
    assert.equal(mpRes.awarded, 3); // +4 - 1
    assert.equal(mpRes.max, 8);

    // Negative total clamping
    const floored = totalMarks([{ ...mpRes, awarded: -3, max: 8 }], { enabled: true, penaltyFraction: 0.5, allowNegativeTotal: false });
    assert.equal(floored.awarded, 0);
    const unfloored = totalMarks([{ ...mpRes, awarded: -3, max: 8 }], { enabled: true, penaltyFraction: 0.5, allowNegativeTotal: true });
    assert.equal(unfloored.awarded, -3);
  });
});

describe('Grade boundaries, timing and fixtures', () => {
  it('validates and evaluates grade boundaries accurately', () => {
    const boundaries = [
      { grade: 'First', minPercent: 70 },
      { grade: '2:1', minPercent: 60 },
      { grade: 'Pass', minPercent: 40 },
      { grade: 'Fail', minPercent: 0 },
    ];
    assert.equal(validateBoundaries(boundaries), null);
    assert.match(validateBoundaries([{ grade: 'A', minPercent: 70 }, { grade: 'A', minPercent: 60 }]) ?? '', /Duplicate grade/);
    assert.match(validateBoundaries([{ grade: 'A', minPercent: 70 }, { grade: 'B', minPercent: 70 }]) ?? '', /threshold/);
    assert.equal(gradeFor(70, boundaries), 'First');
    assert.equal(gradeFor(69.9, boundaries), '2:1');
    assert.equal(gradeFor(12, boundaries), 'Fail');
    assert.equal(gradeFor(85, []), null);
  });

  it('computes persisted deadlines, remaining time and expiry without client-timer drift', () => {
    const start = 1_000_000;
    const deadline = deadlineFor(start, 120)!;
    assert.equal(deadline, start + 120 * 60_000);
    assert.equal(remainingMs({ deadline, submittedAt: null }, start + 30 * 60_000), 90 * 60_000);
    assert.equal(isExpired({ deadline, status: 'in-progress' }, deadline), true);
    assert.equal(isExpired({ deadline, status: 'submitted' }, deadline + 5000), false);
    assert.equal(formatDuration(90 * 60_000 + 5000), '1:30:05');
  });

  it('provides both Computer Systems fixtures matching Section 20 requirements', () => {
    const bundle = createExampleFixtures();
    assert.equal(bundle.subject.name, 'Computer Systems');
    assert.equal(bundle.subject.topics.length, 9);
    assert.equal(bundle.exams.length, 2);

    const mcq = bundle.exams[0]!.versions[0]!;
    assert.equal(mcq.conditions.durationMinutes, 120);
    assert.equal(questionsOf(mcq).length, 25);
    assert.equal(examMaxMarks(mcq), 100);
    assert.ok(questionsOf(mcq).every(q => q.type === 'single-choice' && q.marks === 4));

    const mixed = bundle.exams[1]!.versions[0]!;
    const types = new Set(questionsOf(mixed).map(q => q.type));
    assert.ok(types.has('numerical'));
    assert.ok(types.has('extended-text'));
    assert.ok(types.has('programming'));
    assert.ok(types.has('multi-part'));
    assert.ok(findQuestion(mixed, '00000000-0000-4000-8000-000000000491'));
  });
});

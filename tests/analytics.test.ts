import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAnalytics, estimateMastery, foundationalWeaknesses, recurringMisconceptions,
} from '../src/core/analytics.ts';
import { createExampleFixtures } from '../src/core/fixtures.ts';
import type { AssessmentEvidence } from '../src/core/types.ts';

const DAY = 86_400_000;
const NOW = 1_765_000_000_000;

function ev(partial: Partial<AssessmentEvidence> & { id: string; questionId: string; score: number }): AssessmentEvidence {
  return {
    attemptId: 'att1',
    subjectId: 'sub1',
    conceptId: null,
    topicId: null,
    questionType: 'single-choice',
    difficulty: 'standard',
    cognitiveLevel: 'application',
    marks: 4,
    provisional: false,
    at: NOW,
    misconceptions: [],
    ...partial,
  };
}

describe('Analytics, Beta mastery estimation and revision prioritisation', () => {
  it('withholds mastery estimates when effective sample size is below minEvidence', () => {
    const twoItems = [
      ev({ id: '1', questionId: 'q1', score: 1 }),
      ev({ id: '2', questionId: 'q2', score: 1 }),
    ];
    const insufficient = estimateMastery('t1', twoItems, { halfLifeDays: 30, minEvidence: 3, now: NOW });
    assert.equal(insufficient.status, 'insufficient');
    assert.equal(insufficient.mean, null);
    assert.equal(insufficient.observed, 1);

    const fourItems = [
      ...twoItems,
      ev({ id: '3', questionId: 'q3', score: 0.5 }),
      ev({ id: '4', questionId: 'q4', score: 1 }),
    ];
    const estimated = estimateMastery('t1', fourItems, { halfLifeDays: 30, minEvidence: 3, now: NOW });
    assert.equal(estimated.status, 'estimated');
    assert.ok(estimated.mean !== null && estimated.mean > 0.6 && estimated.mean < 0.95);
    assert.ok(estimated.low !== null && estimated.high !== null && estimated.low < estimated.mean && estimated.mean < estimated.high);
  });

  it('weights recent evidence more heavily than stale evidence via exponential half-life', () => {
    const oldFailuresRecentSuccesses = [
      ev({ id: '1', questionId: 'q1', score: 0, at: NOW - 90 * DAY }),
      ev({ id: '2', questionId: 'q2', score: 0, at: NOW - 90 * DAY }),
      ev({ id: '3', questionId: 'q3', score: 1, at: NOW - 1 * DAY }),
      ev({ id: '4', questionId: 'q4', score: 1, at: NOW - 1 * DAY }),
      ev({ id: '5', questionId: 'q5', score: 1, at: NOW - 1 * DAY }),
    ];
    const m = estimateMastery('t1', oldFailuresRecentSuccesses, { halfLifeDays: 30, minEvidence: 3, now: NOW });
    assert.equal(m.status, 'estimated');
    // Unweighted observed is 3/5 = 0.60, whereas recency-weighted posterior mean is noticeably higher
    assert.equal(m.observed, 0.6);
    assert.ok((m.mean ?? 0) > 0.72);
  });

  it('identifies foundational prerequisite weaknesses and separates coverage, readiness and retention', () => {
    const { subject } = createExampleFixtures(NOW);
    subject.conceptIds = ['c_foundation', 'c_advanced'];
    subject.examDate = new Date(NOW + 7 * DAY).toISOString().slice(0, 10);

    const t0 = subject.topics[0]!.id;
    const t1 = subject.topics[1]!.id;

    const evidence: AssessmentEvidence[] = [
      // c_foundation is weak (score 0.2 across 4 questions)
      ev({ id: 'e1', subjectId: subject.id, attemptId: 'a1', questionId: 'q1', topicId: t0, conceptId: 'c_foundation', score: 0.2, at: NOW - 30 * DAY, misconceptions: ['Confused signed and unsigned overflow'] }),
      ev({ id: 'e2', subjectId: subject.id, attemptId: 'a1', questionId: 'q2', topicId: t0, conceptId: 'c_foundation', score: 0.2, at: NOW - 28 * DAY, misconceptions: ['Confused signed and unsigned overflow'] }),
      ev({ id: 'e3', subjectId: subject.id, attemptId: 'a2', questionId: 'q3', topicId: t0, conceptId: 'c_foundation', score: 0.25, at: NOW - 2 * DAY }),
      ev({ id: 'e4', subjectId: subject.id, attemptId: 'a2', questionId: 'q4', topicId: t0, conceptId: 'c_foundation', score: 0.25, at: NOW - 1 * DAY }),
      // c_advanced depends on c_foundation and is also weak
      ev({ id: 'e5', subjectId: subject.id, attemptId: 'a2', questionId: 'q5', topicId: t1, conceptId: 'c_advanced', score: 0.3, at: NOW - 1 * DAY }),
      ev({ id: 'e6', subjectId: subject.id, attemptId: 'a2', questionId: 'q6', topicId: t1, conceptId: 'c_advanced', score: 0.3, at: NOW - 1 * DAY }),
      ev({ id: 'e7', subjectId: subject.id, attemptId: 'a2', questionId: 'q7', topicId: t1, conceptId: 'c_advanced', score: 0.3, at: NOW - 1 * DAY }),
    ];

    const prerequisites = [{ from: 'c_foundation', to: 'c_advanced' }];
    const an = computeAnalytics({
      subject,
      evidence,
      attempts: [],
      conceptNames: { c_foundation: 'Two’s complement representation', c_advanced: 'ALU overflow circuits' },
      prerequisites,
      options: { halfLifeDays: 30, minEvidence: 3, now: NOW },
    });

    // Only 2 of 9 topics covered (<60%) -> readiness must report insufficient rather than a misleading single percentage
    assert.equal(an.coverage.covered, 2);
    assert.equal(an.coverage.total, 9);
    assert.equal(an.readiness.status, 'insufficient');

    // Foundational prerequisite c_foundation is flagged and outranks c_advanced
    const foundational = foundationalWeaknesses(an.concepts, prerequisites);
    assert.deepEqual(foundational, ['c_foundation']);

    const conceptPrios = an.priorities.filter(p => p.kind === 'concept');
    assert.equal(conceptPrios[0]?.id, 'c_foundation');
    assert.ok(conceptPrios[0]?.reasons.some(r => /Foundational/i.test(r)));

    const mis = recurringMisconceptions(evidence);
    assert.equal(mis[0]?.count, 2);
  });
});

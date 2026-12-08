import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createExampleFixtures } from '../src/core/fixtures.ts';
import { applyKnownTopics, combineSyllabusProgress, coverageReport, summariseSyllabusCoverage, syllabusElements, teachingPrompt } from '../src/core/syllabus-coverage.ts';
import { openSyllabusTeachingPage } from '../src/frontend/syllabus-coverage.ts';

const subject = createExampleFixtures(1).subject;
const elements = syllabusElements([subject]);
const first = elements[0]!;

describe('Structured syllabus coverage', () => {
  it('counts complete, partial and unknown coverage separately and aggregates by syllabus element', () => {
    const subset = elements.slice(0, 4);
    const report = coverageReport({ items: subset.slice(0, 3).map((element, index) => ({
      elementId: element.id, status: ['covered', 'partial', 'missing'][index], reason: 'Knowledge evidence review.', conceptIds: index < 2 ? ['known'] : [],
    })) }, subset, new Set(['known']), [], 123);
    const summary = summariseSyllabusCoverage(subset, report);
    assert.deepEqual(summary, { total: 4, covered: 1, partial: 1, missing: 1, unknown: 1, checkedAt: 123 });
    const unchecked = summariseSyllabusCoverage(elements.slice(0, 2));
    assert.equal(unchecked.checkedAt, null);
    assert.equal(unchecked.unknown, 2);
    assert.deepEqual(combineSyllabusProgress([summary, unchecked]), { total: 6, covered: 1, partial: 1, missing: 1, unknown: 3, checkedAt: 123 });
    assert.equal(combineSyllabusProgress([]).total, 0);
  });
  it('tracks individual objectives, preserves omitted judgements as unknown and builds a specific teaching prompt', () => {
    assert.equal(elements.length, subject.topics.reduce((sum, topic) => sum + Math.max(1, topic.learningObjectives.length), 0));
    const report = coverageReport({ items: [{ elementId: first.id, status: 'partial', reason: 'Need to learn the remaining mechanism.', conceptIds: ['known'] }] }, elements, new Set(['known']), [], 123);
    assert.equal(report.items.length, elements.length);
    assert.equal(report.items[0]!.status, 'partial');
    assert.ok(report.items.slice(1).every(item => item.status === 'unknown'));
    assert.ok(report.items[0]!.teachingPrompt.includes(subject.name));
    assert.ok(report.items[0]!.teachingPrompt.includes(first.objective ?? first.topicName));
    assert.match(report.items[0]!.teachingPrompt, /remaining mechanism/);
    assert.equal(report.checkedAt, 123);
    const noObjectives = { ...subject, topics: [{ ...subject.topics[0]!, learningObjectives: [] }] };
    assert.equal(syllabusElements([noObjectives])[0]!.objective, null);
    const combined = syllabusElements([subject, { ...subject, id: 'another_subject' }]);
    assert.equal(new Set(combined.map(element => element.id)).size, combined.length);
    assert.ok(teachingPrompt(syllabusElements([noObjectives])[0]!, 'No knowledge evidence.').includes(noObjectives.topics[0]!.name));
  });

  it('rejects invented elements, duplicate entries and unsupported claims of coverage', () => {
    const valid = { elementId: first.id, status: 'covered', reason: 'Supported by existing knowledge.', conceptIds: ['known'] };
    for (const items of [
      [{ ...valid, elementId: 'invented' }], [valid, valid],
      [{ ...valid, conceptIds: ['invented'] }], [{ ...valid, conceptIds: [] }],
      [{ ...valid, status: 'unexpected' }], [{ ...valid, reason: '' }],
    ]) assert.throws(() => coverageReport({ items }, elements, new Set(['known']), [], 1));
    const limited = coverageReport({ items: [{ ...valid, status: 'missing', conceptIds: [] }] }, elements, new Set(['known']), ['Knowledge-graph evidence was truncated; missing knowledge cannot be confirmed.'], 1);
    assert.equal(limited.items[0]!.status, 'unknown');
  });

  it('creates a native teaching session and hands off the exact prompt before navigating', async () => {
    const originalFetch = globalThis.fetch;
    const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
    const saved = new Map<string, string>();
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
      setItem: (key: string, value: string) => saved.set(key, value), getItem: (key: string) => saved.get(key),
    } });
    const item = coverageReport({ items: [] }, [first], new Set(), [], 1).items[0]!;
    let opened = '';
    try {
      globalThis.fetch = async (url, options) => {
        assert.equal(url, '/api/chats');
        assert.equal(options?.method, 'POST');
        assert.ok(JSON.parse(options!.body as string).title.includes(first.topicName));
        return new Response(JSON.stringify({ id: 'teaching_1' }), { status: 200 });
      };
      await openSyllabusTeachingPage(item, new AbortController().signal, id => {
        assert.deepEqual(JSON.parse(saved.get(`lh.openingPrompt.${id}`)!), { text: item.teachingPrompt, attempted: false });
        opened = id;
      });
      assert.equal(opened, 'teaching_1');
      globalThis.fetch = async () => new Response('Failed', { status: 500 });
      await assert.rejects(openSyllabusTeachingPage(item, new AbortController().signal, () => assert.fail('Must not navigate after failure')), /Could not create/);
      globalThis.fetch = async () => new Response(JSON.stringify({ id: 'teaching_2' }));
      saved.clear();
      Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, get() { throw new Error('Storage blocked'); } });
      await assert.rejects(openSyllabusTeachingPage(item, new AbortController().signal, () => assert.fail('Must retain report when prompt cannot be saved')), /Could not prepare/);
    } finally {
      globalThis.fetch = originalFetch;
      if (storageDescriptor) Object.defineProperty(globalThis, 'sessionStorage', storageDescriptor);
      else Reflect.deleteProperty(globalThis, 'sessionStorage');
    }
  });
});

it('applies and removes known-topic overrides without changing the evidence report', () => {
  const knownSubject = structuredClone(subject);
  knownSubject.topics[0]!.alreadyKnown = true;
  const knownElements = syllabusElements([knownSubject]);
  const expected = Math.max(1, knownSubject.topics[0]!.learningObjectives.length);
  assert.equal(summariseSyllabusCoverage(knownElements).covered, expected);
  assert.notEqual(summariseSyllabusCoverage(knownElements).checkedAt, null);
  const evidence = coverageReport({ items: [] }, elements, new Set(), [], 123);
  const overridden = applyKnownTopics(evidence, [knownSubject])!;
  assert.equal(summariseSyllabusCoverage(overridden.items, overridden).covered, expected);
  assert.ok(evidence.items.every(item => item.status === 'unknown'));
  assert.equal(summariseSyllabusCoverage(elements, applyKnownTopics(evidence, [subject])).covered, 0);
  assert.ok(applyKnownTopics(null, [knownSubject]));
  assert.equal(applyKnownTopics(null, [subject]), null);
});

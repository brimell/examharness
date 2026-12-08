import { it } from 'node:test';
import assert from 'node:assert/strict';
import { createExampleFixtures } from '../src/core/fixtures.ts';
import type { SyllabusTopic } from '../src/core/types.ts';
import { importKnownTopics } from '../src/frontend/known-topics.ts';

const prepare = async (topic: SyllabusTopic) => ({ markdown: `## Expanded concept\n\nA substantive fact for ${topic.name}.` });

it('imports all selected known topics together with stable sources and preserves source content', async () => {
  const subject = createExampleFixtures(1).subject;
  subject.topics.forEach(topic => { topic.alreadyKnown = false; });
  subject.topics[0]!.alreadyKnown = true;
  const topics = subject.topics.map((topic, index) => ({ ...topic, alreadyKnown: index === 0 }));
  const original = globalThis.fetch;
  const filenames: string[][] = [];
  globalThis.fetch = async (url, options) => {
    assert.equal(url, '/api/graph/import');
    assert.equal(options?.method, 'POST');
    const files = (options!.body as FormData).getAll('files') as File[];
    assert.equal(files.length, 1);
    filenames.push(files.map(file => file.name));
    const text = await files[0]!.text();
    assert.ok(text.includes(topics[0]!.name));
    assert.ok(text.includes('A substantive fact'));
    assert.ok(files[0]!.name.includes(subject.name));
    assert.ok(files[0]!.name.includes(topics[0]!.name));
    assert.ok(!files[0]!.name.includes(subject.id));
    return Response.json({ results: files.map(() => ({ ok: true })) });
  };
  try {
    await importKnownTopics(subject, topics, new AbortController().signal, prepare);
    await importKnownTopics(subject, topics, new AbortController().signal, prepare);
    assert.deepEqual(filenames[0], filenames[1]);
    await importKnownTopics(subject, subject.topics.map(topic => ({ ...topic, alreadyKnown: false })), new AbortController().signal, prepare);
    assert.equal(filenames.length, 2);
  } finally { globalThis.fetch = original; }
});

it('rejects transport failures, incomplete results and per-file import failures', async () => {
  const subject = createExampleFixtures(1).subject;
  subject.topics.forEach(topic => { topic.alreadyKnown = false; });
  const topics = subject.topics.map(topic => ({ ...topic, alreadyKnown: true }));
  const original = globalThis.fetch;
  try {
    for (const response of [
      new Response('', { status: 500 }),
      Response.json({ results: [] }),
      Response.json({ results: topics.map(() => null) }),
      Response.json({ results: topics.map(() => ({ ok: false, error: 'Models not configured' })) }),
    ]) {
      globalThis.fetch = async () => response;
      await assert.rejects(importKnownTopics(subject, topics, new AbortController().signal, prepare), /knowledge graph|incomplete result/);
    }
  } finally { globalThis.fetch = original; }
});

it('expands saved selected topic objectives and course materials before native extraction', async () => {
  const { registerKnownConcepts } = await import('../src/backend/known-topics.ts');
  const subject = createExampleFixtures(1).subject;
  subject.topics[0]!.alreadyKnown = true;
  const handlers = new Map<string, (input: unknown) => unknown>();
  let prompt = '';
  let starts = 0;
  let savedInput: unknown;
  let reuse = false;
  const ctx = {
    signal: new AbortController().signal,
    cleanup() {},
    handle(name: string, handler: (input: unknown) => unknown) { handlers.set(name, handler); return () => {}; },
    workers: {
      list() { return reuse ? [{ definitionId: 'examharness-known-concepts-v1', status: 'succeeded', input: savedInput, result: { concepts: [{ name: 'Cached', statement: 'A reused fact.' }] } }] : []; },
      register(definition: { instructions: string }) {
        assert.ok(definition.instructions.includes('calling submit_result'));
        assert.ok(definition.instructions.includes('Plain final text is not task completion'));
        assert.ok(!definition.instructions.includes('Do not use tools'));
        return () => {};
      },
      start(_id: string, options: { prompt: string; input: unknown }) { starts++; savedInput = options.input; prompt = options.prompt; return { id: 'task' }; },
      async wait() {},
      get() { return { status: 'succeeded', result: { concepts: [
        { name: 'Definition', statement: 'A precise definition.' },
        { name: 'Mechanism', statement: 'A distinct mechanism.' },
      ] } }; },
    },
  };
  const store = {
    get: () => ({ subjects: [subject], documents: [{ id: 'doc', subjectId: subject.id, name: 'Lecture' }] }),
    readDocument: () => 'Relevant course facts.',
  };
  registerKnownConcepts(ctx as unknown as import('../src/backend/host.ts').BackendContext,
    store as unknown as import('../src/backend/store.ts').Store,
    { resolveModel: async () => ({ spec: { provider: 'test', id: 'model' } }) } as unknown as import('../src/backend/service.ts').ExamHarnessService);
  const result = await handlers.get('prepare-known-topic')!({ subjectId: subject.id, topicId: subject.topics[0]!.id }) as { markdown: string };
  assert.ok(result.markdown.includes('A precise definition.'));
  assert.ok(result.markdown.includes('A distinct mechanism.'));
  assert.ok(prompt.includes('Relevant course facts.'));
  for (const objective of subject.topics[0]!.learningObjectives) assert.ok(prompt.includes(objective));
  reuse = true;
  const cached = await handlers.get('prepare-known-topic')!({ subjectId: subject.id, topicId: subject.topics[0]!.id }) as { markdown: string };
  assert.ok(cached.markdown.includes('A reused fact.'));
  assert.equal(starts, 1);
  subject.topics[0]!.alreadyKnown = false;
  await assert.rejects(async () => handlers.get('prepare-known-topic')!({ subjectId: subject.id, topicId: subject.topics[0]!.id }), /already-known/);
});

it('links successful imports by request index even when bulk responses are out of order and partly fail', async () => {
  const subject = createExampleFixtures(1).subject;
  const topics = subject.topics.slice(0, 2).map(topic => ({ ...topic, alreadyKnown: true }));
  const original = globalThis.fetch;
  let linked: string[] = [];
  globalThis.fetch = async () => Response.json({ results: [
    { requestIndex: 1, ok: true },
    { requestIndex: 0, ok: false, error: 'Import failed' },
  ] });
  try {
    await assert.rejects(importKnownTopics(subject, topics, new AbortController().signal, prepare, undefined,
      async ids => { linked = ids; }), /Import failed/);
    assert.deepEqual(linked, [topics[1]!.id]);
  } finally { globalThis.fetch = original; }
});

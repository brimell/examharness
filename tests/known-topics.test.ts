import { it } from 'node:test';
import assert from 'node:assert/strict';
import { createExampleFixtures } from '../src/core/fixtures.ts';
import { importKnownTopics } from '../src/frontend/known-topics.ts';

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
    assert.ok(text.includes('self-reported knowledge'));
    for (const objective of topics[0]!.learningObjectives) assert.ok(text.includes(objective));
    return Response.json({ results: files.map(() => ({ ok: true })) });
  };
  try {
    await importKnownTopics(subject, topics, new AbortController().signal);
    await importKnownTopics(subject, topics, new AbortController().signal);
    assert.deepEqual(filenames[0], filenames[1]);
    await importKnownTopics(subject, subject.topics.map(topic => ({ ...topic, alreadyKnown: false })), new AbortController().signal);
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
      await assert.rejects(importKnownTopics(subject, topics, new AbortController().signal), /knowledge graph|incomplete result/);
    }
  } finally { globalThis.fetch = original; }
});

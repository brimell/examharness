import { it } from 'node:test';
import assert from 'node:assert/strict';
import { createExampleFixtures } from '../src/core/fixtures.ts';
import { knownTopicFilename, linkImportedTopics } from '../src/core/known-topic-links.ts';
import type { GraphSnapshotLite } from '../src/backend/host.ts';

it('links new and reused concepts by source provenance, preserving existing links and unrelated topics', () => {
  const subject = createExampleFixtures(1).subject;
  const first = subject.topics[0]!, other = subject.topics[1]!;
  subject.conceptIds = ['previous-subject'];
  first.conceptIds = ['previous-topic'];
  other.conceptIds = ['other-topic'];
  const graph: GraphSnapshotLite = {
    fileSources: { imported: knownTopicFilename(subject, first), unrelated: knownTopicFilename(subject, other) },
    propositions: [
      { id: 'new', name: 'New', statement: 'New fact.', aliases: [], provenance: [{ chatId: 'imported' }] },
      { id: 'reused', name: 'Existing', statement: 'Reused fact.', aliases: [], provenance: [{ chatId: 'old-chat' }, { chatId: 'imported' }] },
      { id: 'session-mapped', name: 'Mapped', statement: 'Mapped fact.', aliases: [] },
      { id: 'unrelated', name: first.name, statement: 'Same label is insufficient.', aliases: [], provenance: [{ chatId: 'unrelated' }] },
    ], nodeSessions: { 'session-mapped': ['imported'] }, logicalEdges: [],
  };
  linkImportedTopics(subject, [first.id], graph);
  linkImportedTopics(subject, [first.id], graph);
  assert.deepEqual(first.conceptIds, ['previous-topic', 'new', 'reused', 'session-mapped']);
  assert.deepEqual(subject.conceptIds, ['previous-subject', 'new', 'reused', 'session-mapped']);
  assert.deepEqual(other.conceptIds, ['other-topic']);
});

it('keeps existing selections when no concepts were extracted and sanitizes source names consistently', () => {
  assert.equal(knownTopicFilename({ name: 'A/B' }, { name: 'C\\D' }), 'A B — C D.md');
  const subject = createExampleFixtures(1).subject;
  const before = structuredClone(subject);
  linkImportedTopics(subject, [subject.topics[0]!.id], { propositions: [], logicalEdges: [] });
  assert.deepEqual(subject, before);
});

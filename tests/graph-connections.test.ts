import { it } from 'node:test';
import assert from 'node:assert/strict';
import { connectionNotes, filterConnections, type ConnectionProposal } from '../src/core/graph-connections.ts';
import { registerGraphConnections } from '../src/backend/graph-connections.ts';
import type { BackendContext, GraphSnapshotLite, WorkerStartOptions } from '../src/backend/host.ts';
import type { ExamHarnessService } from '../src/backend/service.ts';

const graph: GraphSnapshotLite = {
  propositions: ['a', 'b', 'c', 'd'].map(id => ({ id, name: `Concept ${id}`, statement: `Fact ${id}.`, aliases: [] })),
  logicalEdges: [{ from: 'a', to: 'b' }],
};
const implication = (premises: string[], conclusion: string): ConnectionProposal => ({ premises, conclusion, reason: 'A justified relationship.', kind: 'implication' });

it('rejects unknown IDs, self links, existing implications, duplicates, and existing/new cycles', () => {
  const accepted = filterConnections({ connections: [
    implication(['missing'], 'c'), implication(['c'], 'missing'), implication(['c'], 'c'),
    implication(['a'], 'b'), implication(['b'], 'a'),
    implication(['b'], 'c'), implication(['b'], 'c'), implication(['c'], 'a'),
    implication(['c'], 'd'), implication(['d'], 'c'),
  ] }, graph);
  assert.deepEqual(accepted.map(item => [item.premises, item.conclusion]), [[['b'], 'c'], [['c'], 'd']]);
});

it('preserves joint premises, deduplicates their order, and separates learning prerequisites from imports', () => {
  const accepted = filterConnections({ connections: [
    implication(['a', 'b'], 'c'), implication(['b', 'a'], 'c'),
    { ...implication(['c'], 'd'), kind: 'prerequisite' },
    { ...implication(['d'], 'c'), kind: 'prerequisite' },
  ] }, graph);
  assert.equal(accepted.length, 2);
  const notes = connectionNotes(accepted, graph);
  assert.ok(notes.includes('Premises (jointly required):\n- Fact a.\n- Fact b.'));
  assert.ok(notes.includes('Therefore: Fact c.'));
  assert.ok(!notes.includes('Fact d.'));
  assert.equal(connectionNotes([{ ...implication(['c'], 'd'), kind: 'prerequisite' }], graph), '');
});

it('groups the whole graph in an overview and shares concurrent review requests', async () => {
  const large: GraphSnapshotLite = {
    propositions: Array.from({ length: 81 }, (_, index) => ({ id: `n${index}`, name: `Node ${index}`, statement: `Statement ${index}`, aliases: [] })), logicalEdges: [],
  };
  const handlers = new Map<string, (input?: unknown) => unknown>();
  const requests: WorkerStartOptions[] = [];
  const ctx = {
    signal: new AbortController().signal,
    cleanup() {},
    handle(name: string, handler: (input?: unknown) => unknown) { handlers.set(name, handler); return () => {}; },
    workers: {
      register(definition: { instructions: string }) { assert.ok(definition.instructions.includes('calling submit_result')); return () => {}; },
      start(_id: string, options: WorkerStartOptions) { requests.push(options); return { id: `task${requests.length}` }; },
      async wait() {},
      get(id: string) { return { status: 'succeeded', result: id === 'task1' ? { batches: [{ ids: large.propositions.map(node => node.id) }] } : { connections: [implication(['n0'], 'n80')] } }; },
    },
  };
  registerGraphConnections(ctx as unknown as BackendContext, {
    safeGraph: () => large,
    resolveModel: async () => ({ spec: { provider: 'test', id: 'model' } }),
  } as unknown as ExamHarnessService);
  const first = handlers.get('review-graph-connections')!();
  const second = handlers.get('review-graph-connections')!();
  assert.equal(first, second);
  const result = await first as { reviewedConcepts: number; connections: ConnectionProposal[]; markdown: string };
  assert.equal(requests.length, 2);
  assert.deepEqual(requests.map(request => request.input), [{ stage: 'overview', concepts: 81 }, { stage: 'review', block: 1, total: 1 }]);
  assert.equal(result.reviewedConcepts, 81);
  assert.equal(result.connections.length, 1);
  assert.ok(result.markdown.includes('Statement 80'));
  assert.ok(requests[1]!.prompt.includes('"id":"n0"'));
  assert.ok(requests[1]!.prompt.includes('"id":"n80"'));
});

it('does not propose an existing multi-premise chain again', () => {
  const withChain = { ...graph, chains: [{ premises: ['a', 'b'], conclusion: 'c' }] };
  assert.deepEqual(filterConnections({ connections: [implication(['b', 'a'], 'c')] }, withChain), []);
});

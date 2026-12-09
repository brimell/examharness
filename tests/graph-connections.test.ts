import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importGraphConnections } from '../src/backend/graph-connection-import.ts';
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
  assert.ok(notes.includes('Fact a. Fact b.')); 
  assert.ok(notes.includes('Therefore, Fact c.'));
  assert.ok(!notes.includes('Fact d.'));
  assert.equal(connectionNotes([{ ...implication(['c'], 'd'), kind: 'prerequisite' }], graph), '');
});

it('reviews the whole graph in one request and saves its connections', async t => {
  const large: GraphSnapshotLite = {
    propositions: Array.from({ length: 201 }, (_, index) => ({ id: `n${index}`, name: `Node ${index}`, statement: `Statement ${index}`, aliases: [] })), logicalEdges: [],
  };
  const directory = nativeGraph(large);
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const handlers = new Map<string, (input?: unknown) => unknown>();
  const requests: WorkerStartOptions[] = [];
  const ctx = {
    signal: new AbortController().signal,
    learning: { directory },
    cleanup() {},
    handle(name: string, handler: (input?: unknown) => unknown) { handlers.set(name, handler); return () => {}; },
    workers: {
      register(definition: { instructions: string }) { assert.ok(definition.instructions.includes('calling submit_result')); return () => {}; },
      start(_id: string, options: WorkerStartOptions) { requests.push(options); return { id: `task${requests.length}` }; },
      async wait() {},
      get(_id: string) { return { status: 'succeeded', result: { connections: [implication(['n0'], 'n200')] } }; },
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
  assert.equal(requests.length, 1);
  assert.deepEqual(requests.map(request => request.input), [{ stage: 'review', concepts: 201 }]);
  assert.equal(result.reviewedConcepts, 201);
  assert.equal(result.connections.length, 1);
  assert.ok(result.markdown.includes('Statement 200'));
  assert.ok(requests[0]!.prompt.includes('"id":"n0"'));
  assert.ok(requests[0]!.prompt.includes('"id":"n200"'));
});

it('does not propose an existing multi-premise chain again', () => {
  const withChain = { ...graph, chains: [{ premises: ['a', 'b'], conclusion: 'c' }] };
  assert.deepEqual(filterConnections({ connections: [implication(['b', 'a'], 'c')] }, withChain), []);
});

function nativeGraph(snapshot: GraphSnapshotLite) {
  const directory = mkdtempSync(join(tmpdir(), 'eh-connections-'));
  mkdirSync(join(directory, 'graph'));
  const write = (name: string, text: string) => writeFileSync(join(directory, 'graph', name), text);
  write('format.json', '{"version":1}');
  write('sources.json', '{}');
  write('nodes.jsonl', snapshot.propositions.map(n => JSON.stringify({ ...n, provenance: [], createdAt: '2026-01-01T00:00:00.000Z' })).join('\n') + '\n');
  write('chains.jsonl', (snapshot.chains ?? []).map((c, i) => JSON.stringify({ ...c, id: `arg_${i}`, provenance: [], createdAt: '2026-01-01T00:00:00.000Z' })).join('\n'));
  return directory;
}

it('imports exact endpoints without another model call, rejects invalid chains and makes retries idempotent', t => {
  const directory = nativeGraph(graph);
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const proposals = [implication(['a', 'b'], 'c'), implication(['missing'], 'c'), implication(['c'], 'c'), { ...implication(['c'], 'd'), kind: 'prerequisite' as const }];
  assert.deepEqual(importGraphConnections(directory, proposals), { addedChains: 1, alreadyPresent: 0, rejected: 2 });
  const path = join(directory, 'graph', 'chains.jsonl');
  const saved = readFileSync(path, 'utf8');
  const chain = JSON.parse(saved.trim());
  assert.deepEqual(chain.premises, ['a', 'b']);
  assert.equal(chain.conclusion, 'c');
  assert.equal(chain.provenance[0].chatId, 'src_examharness_connections');
  assert.deepEqual(importGraphConnections(directory, proposals), { addedChains: 0, alreadyPresent: 1, rejected: 2 });
  assert.equal(readFileSync(path, 'utf8'), saved);
  assert.equal(importGraphConnections(directory, [implication(['c'], 'a')]).addedChains, 0);
  writeFileSync(join(directory, 'graph', 'format.json'), '{"version":2}');
  assert.throws(() => importGraphConnections(directory, [implication(['c'], 'd')]), /format 1/);
  assert.equal(readFileSync(path, 'utf8'), saved);
});

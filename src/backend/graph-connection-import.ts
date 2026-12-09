import { appendFileSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { filterConnections, type ConnectionProposal } from '../core/graph-connections.ts';
import type { GraphSnapshotLite } from './host.ts';

interface NativeRecord {
  id: string;
  name: string;
  statement: string;
  aliases: string[];
  premises: string[];
  conclusion: string;
  provenance: { chatId: string; messageId?: string }[];
  createdAt: string;
}

function readOptional(path: string, fallback: string): string {
  try { return readFileSync(path, 'utf8'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
    throw error;
  }
}

const SOURCE_ID = 'src_examharness_connections';

/** Native format-v1 adapter: append existing-ID assertions in one synchronous turn.
 * No second model extraction is needed: review results already contain exact endpoints.
 * Re-read disk before validating, so retries and concurrent host additions are respected.
 */
export function importGraphConnections(directory: string, proposals: ConnectionProposal[]) {
  const graphDir = join(directory, 'graph');
  const format = JSON.parse(readFileSync(join(graphDir, 'format.json'), 'utf8'));
  if (format.version !== 1) throw new Error('Connection import requires LearnHarness graph format 1.');
  const readLines = (name: string): NativeRecord[] => readOptional(join(graphDir, name), '').split('\n').filter(line => line.trim()).map(line => JSON.parse(line));
  const nodes = readLines('nodes.jsonl');
  const chains = readLines('chains.jsonl');
  // Fail closed if the native shape changes instead of repairing host data.
  if (nodes.some(n => typeof n.id !== 'string' || typeof n.statement !== 'string' || !Array.isArray(n.provenance)) || chains.some(c => !Array.isArray(c.premises) || typeof c.conclusion !== 'string')) throw new Error('Unsupported native graph records.');
  const graph: GraphSnapshotLite = {
    propositions: nodes.map(n => ({ id: n.id, name: n.name, statement: n.statement, aliases: n.aliases ?? [] })),
    chains: chains.map(c => ({ premises: c.premises, conclusion: c.conclusion })),
    logicalEdges: chains.flatMap(c => c.premises.map((from: string) => ({ from, to: c.conclusion }))),
  };
  const implications = proposals.filter(item => item.kind === 'implication');
  const accepted = filterConnections({ connections: implications }, graph);
  const key = (premises: string[], conclusion: string) => JSON.stringify([[...new Set(premises)].sort(), conclusion]);
  const existing = new Set(chains.map(c => key(c.premises, c.conclusion)));
  const alreadyPresent = implications.filter(c => existing.has(key(c.premises, c.conclusion))).length;
  if (!accepted.length) return { addedChains: 0, alreadyPresent, rejected: implications.length - alreadyPresent };
  const now = new Date().toISOString();
  const provenance = [{ chatId: SOURCE_ID, messageId: '' }];
  const sourcesPath = join(graphDir, 'sources.json');
  const sources = JSON.parse(readOptional(sourcesPath, '{}'));
  if (!sources || Array.isArray(sources) || typeof sources !== 'object') throw new Error('Unsupported graph source records.');
  sources[SOURCE_ID] = { ...sources[SOURCE_ID], id: SOURCE_ID, filePath: 'ExamHarness connection reviews', importedAt: now };
  const temporary = `${sourcesPath}.${randomUUID()}.tmp`;
  writeFileSync(temporary, JSON.stringify(sources, null, '\t') + '\n');
  renameSync(temporary, sourcesPath);
  // Link existing endpoints to this source without minting or changing propositions.
  const endpoints = new Set(accepted.flatMap(c => [...c.premises, c.conclusion]));
  const assertions = [...endpoints].filter(id => !nodes.some(n => n.id === id && n.provenance.some((p) => p.chatId === SOURCE_ID))).map(id => ({ ...nodes.find(n => n.id === id)!, provenance }));
  const append = (name: string, records: unknown[]) => {
    if (!records.length) return;
    const path = join(graphDir, name);
    const content = readOptional(path, '');
    appendFileSync(path, `${content && !content.endsWith('\n') ? '\n' : ''}${records.map(r => JSON.stringify(r)).join('\n')}\n`);
  };
  append('nodes.jsonl', assertions);
  append('chains.jsonl', accepted.map(c => ({ id: `arg_${createHash('sha256').update(key(c.premises, c.conclusion)).digest('hex').slice(0, 12)}`, premises: c.premises, conclusion: c.conclusion, createdAt: now, provenance })));
  const saved = new Set(readLines('chains.jsonl').map(c => key(c.premises, c.conclusion)));
  if (accepted.some(c => !saved.has(key(c.premises, c.conclusion)))) throw new Error('Connection import could not be verified.');
  return { addedChains: accepted.length, alreadyPresent, rejected: implications.length - accepted.length - alreadyPresent };
}

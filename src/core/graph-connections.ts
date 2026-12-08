import type { GraphSnapshotLite } from '../backend/host.ts';

export interface ConnectionProposal {
  premises: string[];
  conclusion: string;
  reason: string;
  kind: 'implication' | 'prerequisite';
}

export const connectionSchema = {
  type: 'object', additionalProperties: false, required: ['connections'],
  properties: { connections: { type: 'array', items: {
    type: 'object', additionalProperties: false, required: ['premises', 'conclusion', 'reason', 'kind'],
    properties: {
      premises: { type: 'array', minItems: 1, items: { type: 'string' } },
      conclusion: { type: 'string' }, reason: { type: 'string' },
      kind: { type: 'string', enum: ['implication', 'prerequisite'] },
    },
  } } },
};

/** Validate identities, deduplicate proposals, and reject cycles against existing and new edges. */
export function filterConnections(raw: unknown, graph: GraphSnapshotLite): ConnectionProposal[] {
  if (!raw || typeof raw !== 'object' || !('connections' in raw) || !Array.isArray(raw.connections)) throw new Error('Invalid connection review result.');
  const ids = new Set(graph.propositions.map(node => node.id));
  const edges = new Map<string, Set<string>>();
  for (const edge of graph.logicalEdges) {
    if (!edges.has(edge.from)) edges.set(edge.from, new Set());
    edges.get(edge.from)!.add(edge.to);
  }
  const reaches = (from: string, to: string) => {
    const pending = [from], visited = new Set<string>();
    while (pending.length) {
      const id = pending.pop()!;
      if (id === to) return true;
      if (visited.has(id)) continue;
      visited.add(id);
      pending.push(...(edges.get(id) ?? []));
    }
    return false;
  };
  const seen = new Set<string>((graph.chains ?? []).map(chain => JSON.stringify(['implication', [...new Set(chain.premises)].sort(), chain.conclusion])));
  const accepted: ConnectionProposal[] = [];
  for (const item of raw.connections) {
    if (!item || typeof item !== 'object') continue;
    const candidate = item as ConnectionProposal;
    if (!Array.isArray(candidate.premises) || !candidate.premises.length || !ids.has(candidate.conclusion) || typeof candidate.reason !== 'string' || !candidate.reason.trim() || !['implication', 'prerequisite'].includes(candidate.kind)) continue;
    const premises = [...new Set(candidate.premises)];
    if (premises.some(id => !ids.has(id) || reaches(candidate.conclusion, id))) continue;
    const key = JSON.stringify([candidate.kind, [...premises].sort(), candidate.conclusion]);
    if (seen.has(key)) continue;
    // A direct existing single-premise implication needs no new assertion.
    if (candidate.kind === 'implication' && premises.length === 1 && edges.get(premises[0]!)?.has(candidate.conclusion)) continue;
    seen.add(key);
    accepted.push({ ...candidate, premises });
    // Include advisory dependencies in cycle checks, while keeping them out of imports.
    for (const id of premises) {
      if (!edges.has(id)) edges.set(id, new Set());
      edges.get(id)!.add(candidate.conclusion);
    }
  }
  return accepted;
}

export function connectionNotes(connections: ConnectionProposal[], graph: GraphSnapshotLite): string {
  const nodes = new Map(graph.propositions.map(node => [node.id, node]));
  return connections.filter(item => item.kind === 'implication').map((item, index) => {
    const premises = item.premises.map(id => nodes.get(id)!.statement);
    return `## Reasoning chain ${index + 1}\n\nPremises (jointly required):\n${premises.map(text => `- ${text}`).join('\n')}\n\nTherefore: ${nodes.get(item.conclusion)!.statement}\n\nJustification: ${item.reason}`;
  }).join('\n\n');
}

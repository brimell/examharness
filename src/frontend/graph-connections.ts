import type { UiHelpers } from './dom.ts';
import { el, errMsg } from './dom.ts';
import type { ConnectionProposal } from '../core/graph-connections.ts';

interface Review {
  reviewedConcepts: number;
  markdown: string;
  connections: (ConnectionProposal & { premiseNames: string[]; conclusionName: string })[];
}
interface ReviewState {
  running: boolean;
  message: string;
  report: Review | null;
  events: EventTarget;
}
const states = new WeakMap<object, ReviewState>();

/** Global graph review: the report and operation survive subject navigation. */
export function mountGraphConnections(parent: HTMLElement, ui: UiHelpers, signal: AbortSignal): void {
  let state = states.get(ui.ctx);
  if (!state) {
    state = { running: false, message: '', report: null, events: new EventTarget() };
    states.set(ui.ctx, state);
  }
  const current = state;
  const panel = el('section', 'eh-stack-sm');
  const actions = el('div', 'eh-row');
  const status = el('p', 'eh-muted');
  status.setAttribute('role', 'status');
  const report = el('details', 'eh-details');
  panel.append(actions, status, report);
  parent.append(panel);
  const update = () => current.events.dispatchEvent(new Event('updated'));
  const button = ui.button(actions, 'Find connections and dependencies', async () => {
    if (current.running) return;
    current.running = true;
    current.report = null;
    current.message = 'Reviewing concepts across all subjects and existing graph sources. This can take a little while.';
    update();
    try {
      const result = await ui.ctx.call<Review>('review-graph-connections');
      current.report = result;
      if (!result.markdown.trim()) {
        current.message = `Reviewed ${result.reviewedConcepts} concepts. No new justified implications found. Learning prerequisites, if any, are listed below.`;
        return;
      }
      current.message = 'Importing proposed reasoning chains; the host auditor checks matches to existing concepts…';
      update();
      const form = new FormData();
      form.append('files', new File([`# Connections across subjects\n\n${result.markdown}`], `Connections across subjects ${crypto.randomUUID()}.md`, { type: 'text/markdown' }));
      const response = await fetch('/api/graph/import', { method: 'POST', body: form, signal: ui.ctx.signal });
      if (!response.ok) throw new Error(`Connection import failed (${response.status}). The review is retained below.`);
      const body: unknown = await response.json();
      const data = body as { results?: { ok: boolean; error?: string; stats?: { chains?: number; nodes?: number } }[] };
      if (!data?.results || data.results.length !== 1 || data.results[0]?.ok !== true) throw new Error(data?.results?.[0]?.error ?? 'Connection import did not complete.');
      const stats = data.results[0].stats;
      if (stats?.chains === 0) throw new Error('The graph importer added no reasoning chains. The proposals remain listed below; they may already exist or the importer may have declined them.');
      current.message = `Reviewed ${result.reviewedConcepts} concepts. Graph import completed.${typeof stats?.chains === 'number' ? ` Host reported ${stats.chains} new reasoning chains.` : ''} Proposed links and their justifications are listed below; the host may reject or reuse proposals.`;
    } catch (error) {
      current.message = `Connection review/import failed: ${errMsg(error)}`;
    } finally {
      current.running = false;
      update();
    }
  }, signal, { title: 'Review the entire graph for justified cross-topic and cross-subject reasoning chains. Learning prerequisites are reported separately.' });
  const render = () => {
    button.update({ disabled: current.running });
    status.textContent = current.message;
    report.textContent = '';
    report.hidden = !current.report;
    if (!current.report) return;
    const implications = current.report.connections.filter(item => item.kind === 'implication');
    const prerequisites = current.report.connections.filter(item => item.kind === 'prerequisite');
    report.append(el('summary', undefined, `Connection review: ${implications.length} proposed implications · ${prerequisites.length} learning prerequisites`));
    report.append(el('p', 'eh-muted', 'Learning prerequisites are advisory and are not added as graph implications. Proposed implications are checked by the host importer; this list does not certify that every proposal was merged.'));
    for (const connection of current.report.connections) {
      const row = el('div', 'eh-subcard');
      row.append(el('strong', undefined, `${connection.kind === 'implication' ? 'Proposed implication' : 'Learning prerequisite'}: ${connection.premiseNames.join(' + ')} → ${connection.conclusionName}`));
      row.append(el('p', undefined, connection.reason));
      report.append(row);
    }
  };
  current.events.addEventListener('updated', render, { signal });
  render();
}

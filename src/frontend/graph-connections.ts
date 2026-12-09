import type { UiHelpers } from './dom.ts';
import { el, errMsg } from './dom.ts';
import type { ConnectionProposal } from '../core/graph-connections.ts';

interface Review {
  reviewedConcepts: number;
  addedChains: number;
  alreadyPresent: number;
  rejected: number;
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
      current.message = `Reviewed ${result.reviewedConcepts} concepts. Verified ${result.addedChains} new reasoning chains in the graph; ${result.alreadyPresent} already present.${result.rejected ? ` ${result.rejected} proposals were rejected during validation.` : ''} Learning prerequisites are listed below.`;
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
    report.append(el('p', 'eh-muted', 'Learning prerequisites are advisory and are not added as graph implications. Reasoning chains are validated against the current graph and saved using their existing concept IDs. The status above reports verified additions.'));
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

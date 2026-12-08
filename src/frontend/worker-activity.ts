import type { FrontendContext } from '../backend/host.ts';
import type { WorkerActivityView } from '../core/dto.ts';
import { clear, el } from './dom.ts';

const labels: Record<string, string> = {
  'examharness-generate-exam-v1': 'Exam generation',
  'examharness-extract-paper-v1': 'Paper extraction',
  'examharness-mark-answer-v1': 'Answer marking',
  'examharness-chat-builder-v1': 'Chatbot',
  'examharness-syllabus-coverage-v1': 'Syllabus coverage',
  'examharness-known-concepts-v1': 'Concept preparation',
  'examharness-graph-overview-v1': 'Graph overview',
  'examharness-graph-connections-v1': 'Graph connections',
};

/** Poll independently of page renders, including workers without progress notifications. */
export function mountWorkerActivity(parent: HTMLElement, ctx: FrontendContext, signal: AbortSignal): void {
  const panel = el('details', 'eh-card');
  const summary = el('summary', 'eh-label', 'Worker activity');
  const body = el('div', 'eh-stack-sm');
  body.append(el('p', 'eh-muted', 'Live status, completed turns and activity reported by LearnHarness. Private model thinking is not exposed by the worker API.'));
  const status = el('p', 'eh-muted', 'Loading worker activity…');
  status.setAttribute('role', 'status');
  const list = el('div', 'eh-stack-sm');
  body.append(status, list);
  panel.append(summary, body);
  parent.append(panel);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = false;
  let previous = '';
  const load = async () => {
    if (pending || signal.aborted) return;
    pending = true;
    if (timer !== undefined) clearTimeout(timer);
    try {
      const tasks = await ctx.call<WorkerActivityView[]>('get-worker-activity');
      if (signal.aborted) return;
      const active = tasks.filter(t => t.status === 'queued' || t.status === 'running');
      summary.textContent = `Worker activity (${active.length} active)`;
      status.textContent = tasks.length ? 'Updates automatically every second.' : 'No worker activity yet.';
      const visible = [...active, ...tasks.filter(t => t.status !== 'queued' && t.status !== 'running').slice(-20).reverse()];
      const key = JSON.stringify(visible);
      if (key !== previous) {
        previous = key;
        clear(list);
        for (const task of visible) {
          const row = el('div', 'eh-stack-sm');
          row.append(el('strong', '', `${labels[task.definitionId] ?? 'Worker'} · ${task.status} · ${task.turns} completed turns`));
          row.append(el('div', 'eh-muted', task.id));
          row.append(el('p', '', task.activity || (task.status === 'running' ? 'Waiting for the worker to report activity…' : task.status)));
          if (task.error) row.append(el('p', 'eh-flash is-error', task.error));
          list.append(row);
        }
      }
    } catch {
      if (!signal.aborted) status.textContent = 'Worker activity unavailable. Retrying…';
    } finally {
      pending = false;
      if (!signal.aborted) timer = setTimeout(() => { void load(); }, 1000);
    }
  };
  const stop = ctx.onResync(() => { void load(); });
  signal.addEventListener('abort', () => { if (timer !== undefined) clearTimeout(timer); stop(); }, { once: true });
  void load();
}

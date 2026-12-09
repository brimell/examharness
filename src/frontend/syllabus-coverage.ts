import type { Subject } from '../core/types.ts';
import { summariseSyllabusCoverage, type SyllabusCoverageItem, type SyllabusCoverageReport } from '../core/syllabus-coverage.ts';
import { clear, el, errMsg, lifetime, type UiHelpers } from './dom.ts';
import { knowledgeProgress, refreshSyllabusProgress } from './progress.ts';

/** Use the host's native chat creation and same-tab opening-prompt handoff. */
export async function openSyllabusTeachingPage(item: SyllabusCoverageItem, signal: AbortSignal, openSession: (id: string) => void): Promise<void> {
  const response = await fetch('/api/chats', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: `Learn ${item.topicName} — ${item.subjectName}` }),
    signal,
  });
  if (!response.ok) throw new Error('Could not create a teaching page. Please try again.');
  const result: unknown = await response.json();
  if (!result || typeof result !== 'object' || !('id' in result) || typeof result.id !== 'string' || !result.id) throw new Error('The teaching page did not return a valid session ID.');
  if (signal.aborted) return;
  // LearnHarness consumes this entry as turn one when the new teaching page mounts.
  // Keeping the full prompt out of the URL also supports long syllabus objectives.
  const key = `lh.openingPrompt.${result.id}`;
  const value = JSON.stringify({ text: item.teachingPrompt, attempted: false });
  try {
    sessionStorage.setItem(key, value);
    if (sessionStorage.getItem(key) !== value) throw new Error('Opening prompt was not saved.');
  } catch {
    throw new Error('Could not prepare the teaching prompt. Allow session storage and try again.');
  }
  openSession(result.id);
}

function renderReport(body: HTMLElement, report: SyllabusCoverageReport, ui: UiHelpers, signal: AbortSignal): void {
  clear(body);
  const gaps = report.items.filter(item => item.status !== 'covered');
  const covered = report.items.length - gaps.length;
  knowledgeProgress(body, summariseSyllabusCoverage(report.items, report), 'Syllabus knowledge coverage');
  body.append(el('p', 'eh-muted', `${covered} of ${report.items.length} syllabus elements are covered by knowledge evidence or your already-known overrides. ${gaps.length} need attention or further evidence. Checked ${new Date(report.checkedAt).toLocaleString()}.`));
  body.append(el('p', 'eh-muted', 'This checks knowledge evidence, not whether a topic has been assessed. You can tick Already known in Syllabus Topics to override a topic. Learning materials alone do not demonstrate knowledge.'));
  for (const limitation of report.limitations) body.append(el('p', 'eh-flash', limitation));
  if (!gaps.length) {
    body.append(el('p', undefined, 'No uncovered syllabus elements were identified in the available evidence.'));
    return;
  }
  for (const subjectId of new Set(gaps.map(item => item.subjectId))) {
    const items = gaps.filter(item => item.subjectId === subjectId);
    const section = el('section', 'eh-stack-sm');
    section.append(el('h3', 'eh-h3', items[0]!.subjectName));
    knowledgeProgress(section, summariseSyllabusCoverage(report.items.filter(item => item.subjectId === subjectId), report));
    for (const item of items) {
      const row = el('div', 'eh-subcard');
      const heading = el('div', 'eh-spread');
      heading.append(el('strong', undefined, item.topicName));
      ui.badge(heading, item.status === 'missing' ? 'Not covered' : item.status === 'partial' ? 'Partially covered' : 'Coverage unknown', signal);
      row.append(heading);
      if (item.objective) row.append(el('p', undefined, item.objective));
      row.append(el('p', 'eh-muted', item.reason));
      const actions = el('div', 'eh-row');
      const error = el('p', 'eh-flash is-error');
      error.hidden = true;
      error.setAttribute('role', 'alert');
      ui.button(actions, 'Learn this', async () => {
        error.textContent = '';
        error.hidden = true;
        try { await openSyllabusTeachingPage(item, signal, id => ui.ctx.app.openSession(id)); }
        catch (err) { if (!signal.aborted) { error.textContent = errMsg(err); error.hidden = false; } }
      }, signal, { variant: 'default', title: `Open a new teaching page to learn ${item.objective ?? item.topicName}.` });
      ui.button(actions, 'I know this', async () => {
        error.textContent = '';
        error.hidden = true;
        try {
          const form = new FormData();
          const text = `# ${item.subjectName}: ${item.topicName}\n\n${item.objective ?? item.description ?? item.topicName}`;
          form.append('files', new File([text], 'known-syllabus-concept.md', { type: 'text/markdown' }));
          const response = await fetch('/api/graph/import', { method: 'POST', body: form, signal });
          if (!response.ok) throw new Error('Could not add this concept to the knowledge graph. Please try again.');
          const result: unknown = await response.json();
          if (!result || typeof result !== 'object' || !('results' in result) || !Array.isArray(result.results) || result.results.length !== 1 || result.results[0]?.ok !== true) throw new Error('Could not add this concept to the knowledge graph. Please try again.');
          await ui.ctx.call('start-syllabus-coverage', { subjectId: item.subjectId });
          coverageEvents.dispatchEvent(new Event('updated'));
          refreshSyllabusProgress();
          if (!signal.aborted) ui.setFlash('Concept added to the knowledge graph. Syllabus coverage is being refreshed.');
        } catch (err) { if (!signal.aborted) { error.textContent = errMsg(err); error.hidden = false; } }
      }, signal, { title: `Add ${item.objective ?? item.topicName} to your knowledge graph.` });
      row.append(actions, error);
      section.append(row);
    }
    body.append(section);
  }
}

const coverageEvents = new EventTarget();

/** Start/reuse background work without opening a dialog or changing the route. */
export async function startSyllabusCoverage(ui: UiHelpers, signal: AbortSignal, subject?: Subject): Promise<void> {
  await ui.ctx.call('start-syllabus-coverage', { subjectId: subject?.id ?? null });
  coverageEvents.dispatchEvent(new Event('updated'));
  if (!signal.aborted) ui.setFlash('Syllabus coverage check started. Results appear under Syllabus gaps on the subject page.');
}

/** Keep saved reports and running-check status on the page; navigation only ends observation. */
export function mountSyllabusCoverage(parent: HTMLElement, ui: UiHelpers, signal: AbortSignal, subject?: Subject): void {
  const section = el('details', 'eh-panel eh-details');
  section.append(el('summary', undefined, 'Syllabus gaps'));
  const status = el('p', 'eh-muted', 'Loading syllabus coverage…');
  status.setAttribute('role', 'status');
  const body = el('div', 'eh-stack-sm');
  const content = el('div', 'eh-stack-sm eh-mt-sm');
  content.append(status, body);
  section.append(content);
  parent.append(section);
  let version = 0;
  let reportScope: AbortController | null = null;
  const render = (report: SyllabusCoverageReport) => {
    reportScope?.abort();
    reportScope = lifetime(signal);
    renderReport(body, report, ui, reportScope.signal);
  };
  const load = async () => {
    const current = ++version;
    const alive = () => !signal.aborted && current === version;
    try {
      const [active, saved] = await Promise.all([
        ui.ctx.call<{ taskId: string } | null>('get-active-syllabus-coverage', { subjectId: subject?.id ?? null }),
        ui.ctx.call<SyllabusCoverageReport | null>('get-saved-syllabus-coverage', { subjectId: subject?.id ?? null }),
      ]);
      if (!alive()) return;
      status.setAttribute('role', 'status');
      if (saved) render(saved);
      else { reportScope?.abort(); clear(body); }
      if (!active) {
        status.textContent = saved ? '' : 'Use “Identify syllabus elements not covered” to check your syllabus.';
        return;
      }
      status.textContent = 'Checking syllabus coverage in the background. You can continue using the app.';
      while (alive()) {
        const result = await ui.ctx.call<{ status: string; error?: string; report: SyllabusCoverageReport | null }>('get-syllabus-coverage', active);
        if (!alive()) return;
        if (result.status === 'succeeded' && result.report) {
          status.textContent = '';
          refreshSyllabusProgress();
          render(result.report);
          return;
        }
        if (['failed', 'cancelled', 'interrupted'].includes(result.status)) throw new Error(result.error ?? `Coverage analysis ${result.status}. Click Identify syllabus elements not covered to retry.`);
        await new Promise<void>(resolve => {
          const finish = () => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve(); };
          const timer = setTimeout(finish, 750);
          signal.addEventListener('abort', finish, { once: true });
        });
      }
    } catch (err) {
      if (alive()) {
        status.textContent = errMsg(err);
        status.setAttribute('role', 'alert');
      }
    }
  };
  const update = () => { void load(); };
  coverageEvents.addEventListener('updated', update);
  const stopNotifications = ui.ctx.onNotification(event => {
    if (event.topic === 'syllabus-coverage-completed') update();
  });
  signal.addEventListener('abort', () => {
    coverageEvents.removeEventListener('updated', update);
    stopNotifications();
    reportScope?.abort();
  }, { once: true });
  update();
}

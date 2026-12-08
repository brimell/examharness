import type { Subject } from '../core/types.ts';
import { summariseSyllabusCoverage, type SyllabusCoverageItem, type SyllabusCoverageReport } from '../core/syllabus-coverage.ts';
import { clear, el, errMsg, type UiHelpers } from './dom.ts';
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
  body.append(el('p', 'eh-muted', `${covered} of ${report.items.length} syllabus elements have supporting knowledge evidence. ${gaps.length} need attention or further evidence. Checked ${new Date(report.checkedAt).toLocaleString()}.`));
  body.append(el('p', 'eh-muted', 'This checks knowledge evidence, not whether a topic has been assessed. Learning materials alone do not demonstrate knowledge.'));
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
      row.append(actions, error);
      section.append(row);
    }
    body.append(section);
  }
}

export function openSyllabusCoverage(ui: UiHelpers, parentSignal: AbortSignal, subject?: Subject): void {
  ui.openModal(subject ? `Syllabus gaps — ${subject.name}` : 'Syllabus gaps — all subjects', parentSignal, ({ body, footer, signal, setError }) => {
    let taskId: string | null = null;
    let complete = false;
    let running = false;
    signal.addEventListener('abort', () => {
      if (taskId && !complete) void ui.ctx.call('cancel-syllabus-coverage', { taskId }).catch(() => {});
    }, { once: true });
    const run = async (useSaved = false) => {
      if (running) return;
      running = true;
      complete = false;
      setError(null);
      clear(body);
      const status = el('p', 'eh-muted', 'Checking syllabus topics and learning objectives against your knowledge evidence…');
      status.setAttribute('role', 'status');
      body.append(status);
      try {
        if (useSaved) {
          const saved = await ui.ctx.call<SyllabusCoverageReport | null>('get-saved-syllabus-coverage', { subjectId: subject?.id ?? null });
          if (signal.aborted) return;
          if (saved) {
            complete = true;
            renderReport(body, saved, ui, signal);
            return;
          }
        }
        const started = await ui.ctx.call<{ taskId: string }>('start-syllabus-coverage', { subjectId: subject?.id ?? null });
        taskId = started.taskId;
        if (signal.aborted) {
          await ui.ctx.call('cancel-syllabus-coverage', { taskId });
          return;
        }
        while (!signal.aborted) {
          const result = await ui.ctx.call<{ status: string; error?: string; report: SyllabusCoverageReport | null }>('get-syllabus-coverage', { taskId });
          if (signal.aborted) return;
          if (result.status === 'succeeded' && result.report) {
            complete = true;
            refreshSyllabusProgress();
            renderReport(body, result.report, ui, signal);
            return;
          }
          if (['failed', 'cancelled', 'interrupted'].includes(result.status)) throw new Error(result.error ?? `Coverage analysis ${result.status}. Run the check again to retry.`);
          await new Promise<void>(resolve => {
            const finish = () => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve(); };
            const timer = setTimeout(finish, 750);
            signal.addEventListener('abort', finish, { once: true });
          });
        }
      } catch (err) {
        if (!signal.aborted) {
          status.textContent = 'The syllabus coverage check could not be completed.';
          setError(errMsg(err));
        }
      } finally { running = false; }
    };
    ui.button(footer, 'Check again', run, signal, { title: 'Refresh the structured syllabus coverage report using current knowledge evidence.' });
    void run(true);
  });
}

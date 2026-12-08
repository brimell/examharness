import type { SyllabusProgress, SyllabusProgressData } from '../core/syllabus-coverage.ts';
import { clear, el, type UiHelpers } from './dom.ts';

const progressEvents = new EventTarget();
export function refreshSyllabusProgress(): void { progressEvents.dispatchEvent(new Event('updated')); }

/** One shared request per view; reports update bars without rebuilding/closing the modal. */
export function syllabusProgressSource(ui: UiHelpers, signal: AbortSignal) {
  const listeners = new Set<(data: SyllabusProgressData | null) => void>();
  let request = 0;
  const load = () => {
    const current = ++request;
    void ui.ctx.call<SyllabusProgressData>('get-syllabus-progress').then(
      data => { if (!signal.aborted && current === request) for (const listener of listeners) listener(data); },
      () => { if (!signal.aborted && current === request) for (const listener of listeners) listener(null); },
    );
  };
  progressEvents.addEventListener('updated', load);
  const stopNotifications = ui.ctx.onNotification(event => {
    if (event.topic === 'syllabus-coverage-completed') load();
  });
  signal.addEventListener('abort', () => { stopNotifications(); progressEvents.removeEventListener('updated', load); listeners.clear(); }, { once: true });
  load();
  return { watch(listener: (data: SyllabusProgressData | null) => void) { listeners.add(listener); } };
}

/** A determinate bar with a visible denominator and a matching accessible description. */
export function progressBar(parent: HTMLElement, label: string, covered: number, total: number, detail: string): void {
  const count = Math.min(Math.max(0, covered), Math.max(0, total));
  const percent = total > 0 ? Math.round(count / total * 100) : 0;
  const wrap = el('div', 'eh-coverage-progress');
  const header = el('div', 'eh-spread');
  header.append(el('span', 'eh-label', label), el('strong', undefined, total ? `${percent}%` : 'No syllabus'));
  const track = el('div', 'eh-progress-track');
  track.setAttribute('role', 'progressbar');
  track.setAttribute('aria-label', label);
  track.setAttribute('aria-valuemin', '0');
  track.setAttribute('aria-valuemax', String(total || 1));
  track.setAttribute('aria-valuenow', String(count));
  track.setAttribute('aria-valuetext', total ? `${count} of ${total} (${percent}%). ${detail}` : 'No syllabus defined.');
  const fill = el('div', 'eh-progress-fill');
  fill.style.width = `${percent}%`;
  track.append(fill);
  wrap.append(header, track, el('div', 'eh-muted', detail));
  parent.append(wrap);
}

export function knowledgeProgress(parent: HTMLElement, progress: SyllabusProgress, label = 'Knowledge coverage'): void {
  const { total, covered, partial, missing, unknown, checkedAt } = progress;
  if (!total) {
    progressBar(parent, label, 0, 0, 'Add syllabus topics or learning objectives to track coverage.');
  } else if (checkedAt === null) {
    const wrap = el('div', 'eh-coverage-progress');
    wrap.append(el('span', 'eh-label', label), el('div', 'eh-progress-track is-unchecked'), el('div', 'eh-muted', 'Not checked yet — identify syllabus elements not covered to calculate progress.'));
    parent.append(wrap);
  } else {
    progressBar(parent, label, covered, total, `${covered}/${total} elements covered · ${partial} partial · ${missing} not covered · ${unknown} unknown`);
  }
}

export function mountKnowledgeProgress(parent: HTMLElement, source: ReturnType<typeof syllabusProgressSource>, subjectId?: string): void {
  const slot = el('div');
  slot.append(el('span', 'eh-muted', 'Loading knowledge coverage…'));
  parent.append(slot);
  source.watch(data => {
    clear(slot);
    const progress = subjectId ? data?.subjects[subjectId] : data?.overall;
    if (progress) knowledgeProgress(slot, progress, subjectId ? 'Knowledge coverage' : 'Knowledge coverage — all subjects');
    else slot.append(el('span', 'eh-muted', 'Knowledge coverage unavailable. Run the syllabus coverage check to retry.'));
  });
}

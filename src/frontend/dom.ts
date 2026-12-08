import type { ButtonProps, FrontendContext, WidgetHandle } from '../backend/host.ts';
import type { AppSnapshot } from '../core/dto.ts';

export type NavTab = 'overview' | 'subjects' | 'library' | 'chatbot' | 'practice' | 'results' | 'analytics' | 'settings';

export interface RouteState {
  tab: NavTab;
  subjectId: string | null;
  examId: string | null;
  attemptId: string | null;
  jobId: string | null;
}

export interface UiHelpers {
  ctx: FrontendContext;
  route: RouteState;
  navigate(patch: Partial<RouteState>): void;
  mutate<T = AppSnapshot>(op: string, input?: unknown, signal?: AbortSignal): Promise<T | null>;
  setFlash(text: string | null, kind?: 'info' | 'error'): void;
  button(parent: HTMLElement, label: string, onClick: () => void | Promise<void>, signal: AbortSignal, opts?: Partial<ButtonProps>): WidgetHandle<ButtonProps>;
  badge(parent: HTMLElement, text: string, signal: AbortSignal, color?: string): WidgetHandle<{ text: string; color?: string }>;
  markdown(parent: HTMLElement, text: string, signal: AbortSignal): WidgetHandle<{ text: string }>;
  openModal(
    title: string,
    parentSignal: AbortSignal,
    build: (api: {
      body: HTMLElement;
      footer: HTMLElement;
      signal: AbortSignal;
      setError(msg: string | null): void;
      close(): void;
    }) => void,
  ): void;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  if (tag === 'button' && text) node.title = buttonTooltip(text);
  return node;
}

/** Shared defaults cover every button; callers can supply a more specific title. */
export function buttonTooltip(label: string): string {
  const descriptions: Record<string, string> = {
    '↑': 'Move this question up within its section.',
    '↓': 'Move this question down within its section.',
    'Identify syllabus elements not covered': 'Ask the chatbot to identify missing or partially covered syllabus topics and learning objectives.',
    'Extract current knowledge': 'Match existing knowledge-graph concepts to subjects and syllabus topics.',
    'Generate via Chatbot': 'Open the chatbot to create subjects or examinations from your materials.',
    'Generate with Chatbot': 'Open the chatbot to create subjects or examinations from your materials.',
    'Generate AI Exam': 'Configure an AI-generated examination grounded in this subject’s syllabus and documents.',
    'New Manual Exam': 'Create an examination and enter its questions and marking criteria manually.',
    'Import Past Paper': 'Open the subject’s document importer to upload a past examination paper.',
    'Extract Exam': 'Turn this document into an examination draft for review.',
    'Start Extraction': 'Start extracting questions and marking criteria from the selected document.',
    'Clear chat': 'Remove the saved chatbot conversation.',
    'Attach': 'Choose documents to include with your chatbot message.',
    'Send': 'Send your message and attachments to the chatbot.',
    'Cancel': 'Cancel the current operation.',
    'Close': 'Close this dialog.',
    'Remove': 'Remove this item from the current list.',
    'Delete': 'Delete this item.',
    'Delete Subject': 'Permanently delete this subject, its documents, examinations and attempt history.',
    'Discard': 'Discard this generated draft.',
    'Preview': 'Preview the contents of this document.',
    'Review': 'View this attempt’s answers, marks and feedback.',
    'Review Draft': 'Review the generated examination before saving it.',
    'Resume': 'Continue your in-progress assessment.',
    'Abandon': 'End this attempt without completing it.',
    'Practice': 'Start an untimed practice session with feedback.',
    'Show Hint': 'Reveal a hint for the current question.',
    'Flag for Review': 'Mark this question so you can return to it later.',
    '⚑ Flagged': 'Remove the review flag from this question.',
    '← Previous': 'Go to the previous question.',
    'Next →': 'Go to the next question.',
    'Submit': 'Review the submission summary before submitting your answers.',
    'Finish & Submit…': 'Review the submission summary before submitting your answers.',
    'Confirm & Submit': 'Submit your answers for marking and finish this attempt.',
    'Override Mark': 'Manually correct the awarded mark and feedback for this question.',
    'Retry AI Mark': 'Ask the AI marker to mark this response again.',
    'Retry AI Marking': 'Retry AI marking for this attempt.',
    'Start Targeted Revision': 'Create a revision set focused on high-priority topics.',
    'Use LearnHarness Default': 'Use the default LearnHarness model instead of the ExamHarness model selection.',
    'Export All Data (JSON)': 'Download a JSON backup of all ExamHarness data.',
    'Import JSON Bundle…': 'Choose an ExamHarness JSON backup to import.',
  };
  return descriptions[label] ?? `${label.replace(/^[←→]\s*/, '').replace(/[…]+$/, '')}.`;
}

export function clear(node: HTMLElement): void {
  while (node.firstChild) node.firstChild.remove();
}

export function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function lifetime(...signals: AbortSignal[]): AbortController {
  const controller = new AbortController();
  const abort = () => controller.abort();
  for (const s of signals) {
    if (s.aborted) {
      controller.abort();
      return controller;
    }
    s.addEventListener('abort', abort, { once: true });
  }
  controller.signal.addEventListener('abort', () => {
    for (const s of signals) s.removeEventListener('abort', abort);
  }, { once: true });
  return controller;
}

export function bindHandle<T extends { dispose(): void }>(handle: T, signal: AbortSignal): T {
  if (signal.aborted) handle.dispose();
  else signal.addEventListener('abort', () => handle.dispose(), { once: true });
  return handle;
}

export function fmtPct(fractionOrNull: number | null | undefined, digits = 0): string {
  if (fractionOrNull === null || fractionOrNull === undefined || !Number.isFinite(fractionOrNull)) return '—';
  return `${(fractionOrNull * 100).toFixed(digits)}%`;
}

export function fmtScorePct(percentOrNull: number | null | undefined): string {
  if (percentOrNull === null || percentOrNull === undefined || !Number.isFinite(percentOrNull)) return '—';
  return `${percentOrNull.toFixed(1)}%`;
}

export function fmtDate(ms: number | null | undefined): string {
  if (!ms) return '—';
  try {
    return new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

export function fmtDateTime(ms: number | null | undefined): string {
  if (!ms) return '—';
  try {
    return new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return new Date(ms).toISOString();
  }
}

export function labeledInput(
  parent: HTMLElement,
  label: string,
  value: string,
  opts: { type?: string; placeholder?: string; hint?: string; min?: string; max?: string; step?: string } = {},
): HTMLInputElement {
  const wrap = el('label', 'eh-field');
  wrap.append(el('span', 'eh-label', label));
  const input = el('input', 'eh-input');
  input.type = opts.type ?? 'text';
  input.value = value;
  if (opts.placeholder) input.placeholder = opts.placeholder;
  if (opts.min !== undefined) input.min = opts.min;
  if (opts.max !== undefined) input.max = opts.max;
  if (opts.step !== undefined) input.step = opts.step;
  wrap.append(input);
  if (opts.hint) wrap.append(el('span', 'eh-field-hint', opts.hint));
  parent.append(wrap);
  return input;
}

export function labeledTextarea(
  parent: HTMLElement,
  label: string,
  value: string,
  opts: { rows?: number; placeholder?: string; mono?: boolean; hint?: string } = {},
): HTMLTextAreaElement {
  const wrap = el('label', 'eh-field');
  wrap.append(el('span', 'eh-label', label));
  const area = el('textarea', opts.mono ? 'eh-input eh-mono' : 'eh-input');
  area.rows = opts.rows ?? 4;
  area.value = value;
  if (opts.placeholder) area.placeholder = opts.placeholder;
  wrap.append(area);
  if (opts.hint) wrap.append(el('span', 'eh-field-hint', opts.hint));
  parent.append(wrap);
  return area;
}

export function labeledSelect(
  parent: HTMLElement,
  label: string,
  options: { value: string; label: string }[],
  selected: string,
): HTMLSelectElement {
  const wrap = el('label', 'eh-field');
  wrap.append(el('span', 'eh-label', label));
  const sel = el('select', 'eh-input');
  for (const opt of options) {
    const o = el('option', undefined, opt.label);
    o.value = opt.value;
    if (opt.value === selected) o.selected = true;
    sel.append(o);
  }
  wrap.append(sel);
  parent.append(wrap);
  return sel;
}

export function checkboxRow(parent: HTMLElement, label: string, checked: boolean): HTMLInputElement {
  const wrap = el('label', 'eh-check');
  const box = el('input');
  box.type = 'checkbox';
  box.checked = checked;
  wrap.append(box, el('span', undefined, label));
  parent.append(wrap);
  return box;
}

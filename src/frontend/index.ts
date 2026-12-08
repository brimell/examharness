import type { ButtonProps, FrontendContext, WidgetHandle } from '../backend/host.ts';
import type { AppSnapshot } from '../core/dto.ts';
import {
  bindHandle, buttonTooltip, clear, el, errMsg, lifetime, type NavTab, type RouteState, type UiHelpers,
} from './dom.ts';
import { mountWorkerActivity } from './worker-activity.ts';
import { renderOverview } from './overview.ts';
import { renderSubjects } from './subjects.ts';
import { renderLibrary } from './library.ts';
import { renderChatbot, type ChatbotDraft } from './chatbot.ts';
import { renderPractice } from './runner.ts';
import { renderResults } from './results.ts';
import { renderAnalytics } from './analytics-view.ts';
import { renderSettingsView } from './settings-view.ts';

const VIEW_ID = 'examharness';
const EXAM_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h9l4 4v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M14 3v5h5"/><path d="M8.5 12.5l1.8 1.8 4.2-4.2"/><path d="M8.5 17.5h7"/></svg>';

const NAV_TABS: readonly { id: NavTab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'subjects', label: 'Subjects' },
  { id: 'library', label: 'Exam Library' },
  { id: 'chatbot', label: 'Chatbot' },
  { id: 'practice', label: 'Practice' },
  { id: 'results', label: 'Results' },
  { id: 'analytics', label: 'Analytics' },
  { id: 'settings', label: 'Settings' },
];

export function activate(ctx: FrontendContext): () => void {
  for (const method of ['mountButton', 'mountBadge', 'mountMarkdown', 'mountKnowledgePicker', 'mountModelPicker', 'mountSettingsRows', 'openDialog'] as const) {
    if (typeof ctx.ui?.[method] !== 'function') {
      throw new Error(`ExamHarness requires ctx.ui.${method}. Update LearnHarness to 0.8.0 or newer.`);
    }
  }

  let snapshot: AppSnapshot | null = null;
  let refreshing: Promise<void> | null = null;
  let refreshQueued = false;
  const route: RouteState = { tab: 'overview', subjectId: null, examId: null, attemptId: null, jobId: null };
  const listeners = new Set<(snap: AppSnapshot | null, error?: string) => void>();

  const publish = (next: AppSnapshot) => {
    if (!next || ctx.signal.aborted) return;
    if (snapshot && next.revision < snapshot.revision) return;
    snapshot = next;
    for (const fn of listeners) fn(next);
  };

  const broadcastError = (error: unknown) => {
    const text = errMsg(error);
    for (const fn of listeners) fn(snapshot, text);
  };

  const refresh = (): Promise<void> => {
    if (!listeners.size || ctx.signal.aborted) return Promise.resolve();
    if (refreshing) {
      refreshQueued = true;
      return refreshing;
    }
    refreshing = (async () => {
      do {
        refreshQueued = false;
        try {
          const fresh = await ctx.call<AppSnapshot>('get-state', {});
          if (listeners.size && !ctx.signal.aborted) publish(fresh);
        } catch (err) {
          if (listeners.size && !ctx.signal.aborted) broadcastError(err);
        }
      } while (refreshQueued && listeners.size && !ctx.signal.aborted);
    })().finally(() => { refreshing = null; });
    return refreshing;
  };

  const subscribe = (fn: (snap: AppSnapshot | null, error?: string) => void, signal: AbortSignal) => {
    listeners.add(fn);
    signal.addEventListener('abort', () => listeners.delete(fn), { once: true });
    if (snapshot) fn(snapshot);
    void refresh();
  };

  const makeUiHelpers = (
    onRouteChange: () => void,
    setFlashFn: (text: string | null, kind?: 'info' | 'error') => void,
  ): UiHelpers => {
    const button = (
      parent: HTMLElement,
      label: string,
      onClick: () => void | Promise<void>,
      signal: AbortSignal,
      opts: Partial<ButtonProps> = {},
    ): WidgetHandle<ButtonProps> => {
      const slot = el('span', 'eh-btn-slot');
      slot.title = opts.title ?? buttonTooltip(label);
      parent.append(slot);
      let busy = false;
      let userDisabled = Boolean(opts.disabled);
      const handle = bindHandle(
        ctx.ui.mountButton(slot, {
          label,
          size: 'sm',
          variant: 'outline',
          ...opts,
          title: slot.title,
          onClick: async () => {
            if (busy || userDisabled || signal.aborted) return;
            busy = true;
            handle.update({ disabled: true });
            try {
              await onClick();
            } catch (err) {
              if (!signal.aborted) setFlashFn(errMsg(err), 'error');
            } finally {
              busy = false;
              if (!signal.aborted) handle.update({ disabled: userDisabled });
            }
          },
        }, { signal }),
        signal,
      );
      return {
        update(props) {
          if (Object.hasOwn(props, 'disabled')) userDisabled = Boolean(props.disabled);
          if (props.title !== undefined) slot.title = props.title;
          else if (props.label !== undefined) slot.title = opts.title ?? buttonTooltip(props.label);
          handle.update({ ...props, title: slot.title, disabled: busy || userDisabled });
        },
        dispose: () => handle.dispose(),
      };
    };

    const badge = (parent: HTMLElement, text: string, signal: AbortSignal, color?: string) => {
      const slot = el('span', 'eh-badge-slot');
      parent.append(slot);
      return bindHandle(
        ctx.ui.mountBadge(slot, color ? { text, color } : { text }, { signal }),
        signal,
      );
    };

    const markdown = (parent: HTMLElement, text: string, signal: AbortSignal) => {
      const slot = el('div', 'eh-markdown');
      parent.append(slot);
      return bindHandle(ctx.ui.mountMarkdown(slot, { text: text || '' }, { signal }), signal);
    };

    const mutate = async <T = AppSnapshot>(op: string, input: unknown = {}, signal?: AbortSignal): Promise<T | null> => {
      try {
        setFlashFn(null);
        const res = await ctx.call<T>(op, input);
        if (signal?.aborted || ctx.signal.aborted) return null;
        if (res && typeof res === 'object') {
          if ('revision' in (res as Record<string, unknown>) && 'subjects' in (res as Record<string, unknown>)) {
            publish(res as unknown as AppSnapshot);
          } else if ('state' in (res as Record<string, unknown>)) {
            const embedded = (res as unknown as { state: AppSnapshot }).state;
            if (embedded && typeof embedded === 'object' && 'revision' in embedded) publish(embedded);
          }
        }
        return res;
      } catch (err) {
        if (!signal?.aborted && !ctx.signal.aborted) setFlashFn(errMsg(err), 'error');
        return null;
      }
    };

    const openModal: UiHelpers['openModal'] = (title, parentSignal, build) => {
      let dialogHandle: WidgetHandle<unknown> | null = null;
      dialogHandle = bindHandle(
        ctx.ui.openDialog({
          title,
          content(modalHost, hostSignal) {
            const scope = lifetime(parentSignal, hostSignal, ctx.signal);
            const wrap = el('div', 'eh-root eh-modal');
            const heading = el('h2', 'eh-h2 eh-modal-title', title);
            const errNode = el('p', 'eh-flash is-error');
            errNode.hidden = true;
            errNode.setAttribute('role', 'alert');
            const body = el('div', 'eh-modal-body eh-stack-sm');
            const footer = el('div', 'eh-modal-footer eh-row');
            const setError = (msg: string | null) => {
              errNode.textContent = msg ?? '';
              errNode.hidden = !msg;
            };
            const modalUi: UiHelpers = {
              ...helpers,
              setFlash(msg, kind) {
                if (kind === 'error') setError(msg);
                else setFlashFn(msg, kind);
              },
            };
            const prevSetFlash = setFlashFn;
            build({
              body,
              footer,
              signal: scope.signal,
              setError,
              close: () => dialogHandle?.dispose(),
            });
            void modalUi;
            void prevSetFlash;
            button(footer, 'Close', () => dialogHandle?.dispose(), scope.signal, { variant: 'ghost' });
            wrap.append(heading, errNode, body, footer);
            modalHost.append(wrap);
            return () => {
              scope.abort();
              wrap.remove();
            };
          },
        }, { signal: parentSignal }),
        parentSignal,
      );
    };

    const helpers: UiHelpers = {
      ctx,
      route,
      navigate(patch) {
        if (patch.tab === 'subjects' && !Object.hasOwn(patch, 'subjectId')) route.subjectId = null;
        Object.assign(route, patch);
        setFlashFn(null);
        onRouteChange();
      },
      mutate,
      setFlash: setFlashFn,
      button,
      badge,
      markdown,
      openModal,
    };
    return helpers;
  };

  // Dedicated ExamHarness view
  const unregisterView = ctx.registerView({
    id: VIEW_ID,
    name: 'ExamHarness',
    mount(container, mountSignal) {
      const mountScope = lifetime(mountSignal, ctx.signal);
      const root = el('div', 'eh-root eh-page');

      // Principal navigation bar
      const nav = el('nav', 'eh-tabs');
      nav.setAttribute('role', 'tablist');
      nav.setAttribute('aria-label', 'ExamHarness navigation');
      const tabButtons = new Map<NavTab, HTMLButtonElement>();

      const flash = el('div', 'eh-flash');
      flash.hidden = true;
      flash.setAttribute('role', 'status');

      const main = el('main', 'eh-main');
      main.append(el('p', 'eh-muted', 'Loading ExamHarness…'));

      root.append(nav, flash);
      mountWorkerActivity(root, ctx, mountScope.signal);
      root.append(main);
      container.append(root);

      let tabScope: AbortController | null = null;
      let activeTabSync: ((next: AppSnapshot) => boolean) | null = null;
      let renderedTabKey = '';
      // The draft outlives tab renders so navigation preserves unsent messages.
      const chatbotDraft: ChatbotDraft = { text: '', attachments: [] };

      const setFlash = (text: string | null, kind: 'info' | 'error' = 'info') => {
        if (mountScope.signal.aborted) return;
        flash.textContent = text ?? '';
        flash.hidden = !text;
        flash.className = kind === 'error' ? 'eh-flash is-error' : 'eh-flash is-info';
      };

      const ui = makeUiHelpers(() => renderCurrent(true), setFlash);

      NAV_TABS.forEach((t, idx) => {
        const btn = el('button', 'eh-tab', t.label);
        btn.title = `Open ${t.label}.`;
        btn.type = 'button';
        btn.setAttribute('role', 'tab');
        btn.addEventListener('click', () => ui.navigate({ tab: t.id }), { signal: mountScope.signal });
        btn.addEventListener('keydown', e => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            e.preventDefault();
            const nextIdx = (idx + (e.key === 'ArrowRight' ? 1 : NAV_TABS.length - 1)) % NAV_TABS.length;
            const nextTab = NAV_TABS[nextIdx]!;
            tabButtons.get(nextTab.id)?.focus();
            ui.navigate({ tab: nextTab.id });
          }
        }, { signal: mountScope.signal });
        tabButtons.set(t.id, btn);
        nav.append(btn);
      });

      const updateTabsChrome = (snap: AppSnapshot | null) => {
        const inProgCount = snap?.attempts.filter(a => a.status === 'in-progress').length ?? 0;
        const chatGenerating = snap?.chatMessages.some(m => m.role === 'assistant' && (m.status === 'queued' || m.status === 'running')) ?? false;
        for (const t of NAV_TABS) {
          const btn = tabButtons.get(t.id)!;
          const active = route.tab === t.id;
          btn.classList.toggle('is-active', active);
          btn.setAttribute('aria-selected', active ? 'true' : 'false');
          btn.tabIndex = active ? 0 : -1;
          if (t.id === 'practice') {
            btn.textContent = inProgCount > 0 ? `Practice (${inProgCount} active)` : 'Practice';
          } else if (t.id === 'chatbot') {
            btn.textContent = chatGenerating ? 'Chatbot (generating…)' : 'Chatbot';
          }
        }
      };

      function renderCurrent(forceFullRebuild = false) {
        if (mountScope.signal.aborted) return;
        updateTabsChrome(snapshot);
        if (!snapshot) return;
        root.classList.toggle('eh-page-chat', route.tab === 'chatbot');

        const key = route.tab === 'chatbot'
          ? 'chatbot'
          : `${route.tab}:${route.subjectId ?? ''}:${route.examId ?? ''}:${route.attemptId ?? ''}:${route.jobId ?? ''}`;
        if (!forceFullRebuild && key === renderedTabKey && activeTabSync?.(snapshot)) {
          return;
        }
        // Saving a topic rebuilds this view. Preserve every scrolling ancestor,
        // including the host pane, so browser anchoring cannot move the viewport.
        const scrollPositions: { element: HTMLElement; top: number; left: number }[] = [];
        if (!forceFullRebuild && key === renderedTabKey && route.tab === 'subjects') {
          for (let element: HTMLElement | null = main; element; element = element.parentElement) {
            scrollPositions.push({ element, top: element.scrollTop, left: element.scrollLeft });
          }
        }
        renderedTabKey = key;
        activeTabSync = null;
        tabScope?.abort();
        tabScope = lifetime(mountScope.signal);
        clear(main);

        switch (route.tab) {
          case 'overview':
            renderOverview(main, snapshot, ui, tabScope.signal);
            break;
          case 'subjects':
            renderSubjects(main, snapshot, ui, tabScope.signal);
            break;
          case 'library':
            renderLibrary(main, snapshot, ui, tabScope.signal);
            break;
          case 'chatbot': {
            const ctrl = renderChatbot(main, snapshot, ui, tabScope.signal, chatbotDraft);
            activeTabSync = ctrl.trySyncChatbot;
            break;
          }
          case 'practice': {
            const ctrl = renderPractice(main, snapshot, ui, tabScope.signal);
            activeTabSync = ctrl.trySyncActiveAttempt;
            break;
          }
          case 'results':
            renderResults(main, snapshot, ui, tabScope.signal);
            break;
          case 'analytics':
            renderAnalytics(main, snapshot, ui, tabScope.signal);
            break;
          case 'settings':
            renderSettingsView(main, snapshot, ui, tabScope.signal);
            break;
        }
        for (const { element, top, left } of scrollPositions) {
          element.scrollTop = top;
          element.scrollLeft = left;
        }
      }

      subscribe((snap, error) => {
        if (error) setFlash(error, 'error');
        if (snap) renderCurrent(false);
      }, mountScope.signal);

      return () => {
        tabScope?.abort();
        mountScope.abort();
        root.remove();
      };
    },
  });

  // Dedicated Settings page (gear icon / Settings → ExamHarness)
  const unregisterSettings = ctx.registerSettings((container, settingsSignal) => {
    const scope = lifetime(settingsSignal, ctx.signal);
    const root = el('div', 'eh-root eh-settings-host');
    const flash = el('div', 'eh-flash');
    flash.hidden = true;
    const body = el('div', 'eh-stack');
    body.append(el('p', 'eh-muted', 'Loading settings…'));
    root.append(flash, body);
    container.append(root);

    let innerScope: AbortController | null = null;
    const setFlash = (text: string | null, kind: 'info' | 'error' = 'info') => {
      if (scope.signal.aborted) return;
      flash.textContent = text ?? '';
      flash.hidden = !text;
      flash.className = kind === 'error' ? 'eh-flash is-error' : 'eh-flash is-info';
    };
    const ui = makeUiHelpers(() => {}, setFlash);

    let mountedOnce = false;
    subscribe((snap, error) => {
      if (error) setFlash(error, 'error');
      if (snap && !mountedOnce) {
        mountedOnce = true;
        innerScope?.abort();
        innerScope = lifetime(scope.signal);
        clear(body);
        renderSettingsView(body, snap, ui, innerScope.signal);
      }
    }, scope.signal);

    return () => {
      innerScope?.abort();
      scope.abort();
      root.remove();
    };
  });

  // Register action & placements (sidebar + graph + keyboard shortcut support)
  const unregisterOpenAction = ctx.registerAction({
    id: 'open-examharness',
    name: 'Exam Harness',
    icon: EXAM_ICON,
    shortcut: { scope: 'app' },
    run() {
      ctx.app.openView(VIEW_ID);
    },
  });
  const unplaceSidebar = ctx.placeAction({
    id: 'examharness-sidebar',
    actionId: 'open-examharness',
    location: 'sidebar',
  });
  const unplaceGraph = ctx.placeAction({
    id: 'examharness-graph',
    actionId: 'open-examharness',
    location: 'graph',
  });

  const stopNotif = ctx.onNotification(event => {
    // Inline reports and coverage bars consume this event without rebuilding the page.
    if (event.topic !== 'syllabus-coverage-completed') void refresh();
  });
  const stopResync = ctx.onResync(() => { void refresh(); });

  const cleanup = () => {
    stopNotif();
    stopResync();
    unplaceGraph();
    unplaceSidebar();
    unregisterOpenAction();
    unregisterSettings();
    unregisterView();
    listeners.clear();
  };
  ctx.cleanup(cleanup);
  return cleanup;
}

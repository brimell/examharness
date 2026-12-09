import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { activate as activateBackend } from '../src/backend/index.ts';
import { activate as activateFrontend } from '../src/frontend/index.ts';
import type { BackendContext, FrontendContext, WidgetHandle } from '../src/backend/host.ts';

/* Minimal zero-dependency DOM shim for exercising the real frontend view mounts in Node. */
class FakeClassList {
  private set = new Set<string>();
  private owner: FakeElement;
  constructor(owner: FakeElement) {
    this.owner = owner;
  }
  syncFrom(cls: string) {
    this.set = new Set(cls.split(/\s+/).filter(Boolean));
  }
  private commit() {
    this.owner._rawClass = [...this.set].join(' ');
  }
  add(...tokens: string[]) { for (const t of tokens) if (t) this.set.add(t); this.commit(); }
  remove(...tokens: string[]) { for (const t of tokens) this.set.delete(t); this.commit(); }
  toggle(token: string, force?: boolean) {
    const on = force !== undefined ? force : !this.set.has(token);
    if (on) this.set.add(token); else this.set.delete(token);
    this.commit();
    return on;
  }
  contains(token: string) { return this.set.has(token); }
}

class FakeElement extends EventTarget {
  tagName: string;
  _rawClass = '';
  classList = new FakeClassList(this);
  children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  scrollTop = 0;
  scrollHeight = 1000;
  clientHeight = 300;
  hidden = false;
  disabled = false;
  checked = false;
  selected = false;
  spellcheck = true;
  tabIndex = 0;
  type = '';
  name = '';
  value = '';
  placeholder = '';
  title = '';
  rows = 3;
  min = '';
  max = '';
  step = '';
  inputMode = '';
  accept = '';
  href = '';
  download = '';
  private _text = '';

  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
  }
  get className() { return this._rawClass; }
  set className(v: string) { this._rawClass = v; this.classList.syncFrom(v); }
  get firstChild(): FakeElement | null { return this.children[0] ?? null; }
  get childNodes(): FakeElement[] { return this.children; }
  get textContent(): string {
    return this._text + this.children.map(c => c.textContent).join('');
  }
  set textContent(v: string) {
    this.children = [];
    this._text = String(v);
  }
  setAttribute(k: string, v: string) { this.attributes.set(k, String(v)); }
  getAttribute(k: string) { return this.attributes.get(k) ?? null; }
  append(...nodes: (FakeElement | string)[]) {
    for (const n of nodes) {
      const child = typeof n === 'string' ? Object.assign(new FakeElement('#text'), { textContent: n }) : n;
      if (child.parentNode) child.remove();
      child.parentNode = this;
      this.children.push(child);
    }
  }
  prepend(...nodes: (FakeElement | string)[]) {
    const items = nodes.map(n => (typeof n === 'string' ? Object.assign(new FakeElement('#text'), { textContent: n }) : n));
    for (const c of items) { if (c.parentNode) c.remove(); c.parentNode = this; }
    this.children.unshift(...items);
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter(c => c !== this);
    this.parentNode = null;
  }
  click() { this.dispatchEvent(new Event('click')); }
  focus() {}
  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const match = (node: FakeElement): boolean => {
      if (selector.startsWith('.')) return node.classList.contains(selector.slice(1));
      return node.tagName === selector.toUpperCase();
    };
    const visit = (node: FakeElement) => {
      for (const c of node.children) {
        if (match(c)) out.push(c);
        visit(c);
      }
    };
    visit(this);
    return out;
  }
}

function installFakeDom() {
  const win = new EventTarget();
  const doc = {
    body: new FakeElement('body'),
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
  };
  (globalThis as any).document = doc;
  (globalThis as any).window = win;
  return { doc, win };
}

describe('Frontend lifecycle, 8-tab navigation and full-stack integration', () => {
  it('activates, registers view/actions/settings, renders all 8 tabs against real backend and cleans up on disable', async () => {
    installFakeDom();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'examharness-ui-'));
    try {
      const backendAbort = new AbortController();
      const handlers = new Map<string, (input: unknown) => unknown>();
      const notifListeners = new Set<(e: { topic: string }) => void>();

      const backendCtx: BackendContext = {
        manifest: { id: 'examharness', version: '0.1.0' },
        dataDirectory: tmpDir,
        signal: backendAbort.signal,
        cleanup() {},
        learning: {
          graph: () => ({
            propositions: [{ id: 'n_1', name: 'Two’s complement', statement: 'Negative weight MSB.', aliases: [] }],
            logicalEdges: [],
            sessions: { s_1: 'Binary Session' },
            nodeSessions: { n_1: ['s_1'] },
          }),
        },
        inference: {
          async catalog() {
            return {
              models: [{ id: 'm1', name: 'Model 1', provider: 'p1', supportedLevels: [] }],
              defaults: { model: { provider: 'p1', id: 'm1' } },
              slots: {},
            };
          },
        },
        workers: {
          register: () => () => {},
          start: (_id, opts) => ({ id: 't1', requestId: opts.requestId, definitionId: _id, status: 'queued', input: opts.input, turns: 0 }),
          list: () => [],
          get: () => ({ id: 't1', requestId: 'r1', definitionId: 'd1', status: 'queued', input: {}, turns: 0 }),
          subscribe: () => () => {},
          wait: () => new Promise(() => {}),
          cancel: () => {},
        },
        registerInstructions: () => () => {},
        registerTools: () => () => {},
        handle(name, fn) { handlers.set(name, fn); return () => handlers.delete(name); },
        events: {
          emit(topic) { for (const l of notifListeners) l({ topic }); },
        },
      };

      const stopBackend = activateBackend(backendCtx);

      // Seed example fixtures and one marked attempt so every tab has rich data to render
      await handlers.get('load-example-fixtures')!({});
      const initSnap: any = await handlers.get('get-state')!({});
      const examId = initSnap.exams[0].id;
      const started: any = await handlers.get('start-attempt')!({ examId, mode: 'practice' });
      const firstQ = initSnap.exams[0].latestVersion.sections[0].questions[0];
      await handlers.get('save-response')!({
        attemptId: started.attemptId,
        questionId: firstQ.id,
        answer: { kind: 'choice', optionIds: [firstQ.options[0].id] },
      });
      await handlers.get('submit-attempt')!({ attemptId: started.attemptId });

      // Now wire FrontendContext
      const frontendAbort = new AbortController();
      type ViewReg = { id: string; name: string; mount: (c: any, s: AbortSignal) => any };
      type SettingsReg = (c: any, s: AbortSignal) => any;
      const regs: { view: ViewReg | null; settings: SettingsReg | null } = { view: null, settings: null };
      const actions: string[] = [];
      const placements: string[] = [];
      let activeWidgets = 0;

      const makeWidget = <P>(container: any, props: P, signal: AbortSignal, text?: string): WidgetHandle<P> => {
        activeWidgets++;
        let disposed = false;
        if (text) container.textContent = text;
        const h: WidgetHandle<P> = {
          update(next) { Object.assign(props as object, next); },
          dispose() {
            if (!disposed) { disposed = true; activeWidgets--; }
          },
        };
        signal.addEventListener('abort', () => h.dispose(), { once: true });
        return h;
      };

      const frontendCtx: FrontendContext = {
        manifest: { id: 'examharness', name: 'ExamHarness', version: '0.1.0' },
        signal: frontendAbort.signal,
        cleanup() {},
        registerView(v) { regs.view = v; return () => { regs.view = null; }; },
        registerAction(a) { actions.push(a.id); return () => {}; },
        placeAction(p) { placements.push(`${p.location}:${p.actionId}`); return () => {}; },
        refreshActions() {},
        registerSettings(m) { regs.settings = m; return () => { regs.settings = null; }; },
        ui: {
          mountButton(c, p, o) {
            const b = new FakeElement('button');
            b.textContent = p.label;
            b.addEventListener('click', () => { void p.onClick(); });
            c.append(b as unknown as Node);
            return makeWidget(c, p, o.signal);
          },
          mountBadge: (c, p, o) => makeWidget(c, p, o.signal, p.text),
          mountMarkdown: (c, p, o) => makeWidget(c, p, o.signal, p.text),
          mountKnowledgePicker: (c, p, o) => makeWidget(c, p, o.signal, `Concepts(${p.value.length})`),
          mountModelPicker: (c, p, o) => makeWidget(c, p, o.signal, 'ModelPicker'),
          mountSettingsRows: (c, p, o) => makeWidget(c, p, o.signal, `SettingsRows(${p.rows.length})`),
          openMenu: (_a, p, o) => makeWidget(new FakeElement('div'), p, o.signal),
          openDialog: (p, o) => makeWidget(new FakeElement('div'), p, o.signal, p.title),
        },
        async call<T = unknown>(op: string, input?: unknown): Promise<T> {
          const fn = handlers.get(op);
          if (!fn) throw new Error(`Missing backend op ${op}`);
          return (await fn(input)) as T;
        },
        documents: {
          async toMarkdown(file) { return { name: file.name, markdown: '# Converted', notices: [] }; },
        },
        onNotification(fn) { notifListeners.add(fn as any); return () => notifListeners.delete(fn as any); },
        onResync: () => () => {},
        app: {
          pathname: () => '/plugins/examharness',
          openView: () => {},
          openSettings: () => {},
          openSession: () => {},
          openHome: () => {},
        },
      };

      const stopFrontend = activateFrontend(frontendCtx);
      assert.equal(regs.view?.id, 'examharness');
      assert.deepEqual(actions, ['open-examharness']);
      assert.deepEqual(placements, ['sidebar:open-examharness', 'graph:open-examharness']);
      assert.ok(regs.settings);

      // Mount main view
      const viewHost = new FakeElement('div') as unknown as HTMLElement;
      const mountAbort = new AbortController();
      const unmountView = regs.view!.mount(viewHost, mountAbort.signal);
      await new Promise(r => setTimeout(r, 20));

      const tabs = (viewHost as unknown as FakeElement).querySelectorAll('.eh-tab');
      assert.equal(tabs.length, 8);
      const tabLabels = tabs.map(t => t.textContent);
      assert.deepEqual(tabLabels, ['Overview', 'Subjects', 'Exam Library', 'Chatbot', 'Practice', 'Results', 'Analytics', 'Settings']);

      // Overview rendered Computer Systems
      assert.match((viewHost as unknown as FakeElement).textContent, /Computer Systems/);

      // Subjects starts with summaries and opens details only after selecting a subject.
      const host = viewHost as unknown as FakeElement;
      tabs[1]!.click();
      assert.match(host.textContent, /Select a subject to view/);
      assert.doesNotMatch(host.textContent, /Documents & Past-Paper Ingestion/);
      assert.equal(host.querySelectorAll('select').length, 0);
      const subjectLink = host.querySelectorAll('.eh-link-btn').find(b => b.textContent === 'Computer Systems');
      assert.ok(subjectLink);
      subjectLink.click();
      assert.match(host.textContent, /Documents & Past-Paper Ingestion/);
      tabs[0]!.click();
      tabs[1]!.click();
      assert.match(host.textContent, /Select a subject to view/);
      assert.doesNotMatch(host.textContent, /Documents & Past-Paper Ingestion/);

      // Click through all 8 tabs and verify each renders cleanly without throwing or leaking
      for (const tab of tabs) {
        tab.click();
        await new Promise(r => setTimeout(r, 10));
        assert.ok((viewHost as unknown as FakeElement).textContent.length > 40);
      }

      // Returning to the chatbot restores an earlier reading position, including zero.
      await handlers.get('send-chat-message')!({ text: 'Create a subject about binary arithmetic.' });
      await new Promise(r => setTimeout(r, 30));
      for (const position of [175, 0]) {
        tabs[3]!.click();
        const thread = host.querySelectorAll('.eh-chat-thread')[0]!;
        thread.scrollTop = position;
        tabs[0]!.click();
        tabs[3]!.click();
        assert.equal(host.querySelectorAll('.eh-chat-thread')[0]!.scrollTop, position);
      }

      // Also exercise dedicated Settings page mount
      const settingsHost = new FakeElement('div') as unknown as HTMLElement;
      const settingsAbort = new AbortController();
      const unmountSettings = regs.settings!(settingsHost, settingsAbort.signal);
      await new Promise(r => setTimeout(r, 15));
      assert.match((settingsHost as unknown as FakeElement).textContent, /ExamHarness Settings/);

      // Unmount both views -> every scoped widget handle must be disposed (activeWidgets === 0)!
      settingsAbort.abort();
      if (typeof unmountSettings === 'function') unmountSettings();
      mountAbort.abort();
      if (typeof unmountView === 'function') unmountView();
      assert.equal(activeWidgets, 0);

      stopFrontend();
      stopBackend();
      backendAbort.abort();
      frontendAbort.abort();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

it('renders saved syllabus gaps as individual teaching actions and retains the report when opening fails', async () => {
  installFakeDom();
  const { mountSyllabusCoverage } = await import('../src/frontend/syllabus-coverage.ts');
  const { coverageReport, syllabusElements } = await import('../src/core/syllabus-coverage.ts');
  const { createExampleFixtures } = await import('../src/core/fixtures.ts');
  const subject = createExampleFixtures(1).subject;
  const elements = syllabusElements([subject]).slice(0, 2);
  const report = coverageReport({ items: [{ elementId: elements[0]!.id, status: 'partial', reason: 'Learn the remaining mechanism.', conceptIds: ['known'] }] }, elements, new Set(['known']), [], 1);
  const body = new FakeElement('div');
  const abort = new AbortController();
  const originalFetch = globalThis.fetch;
  const ui = {
    ctx: { onNotification: () => () => {}, call: async (operation: string) => {
      if (operation === 'get-active-syllabus-coverage') return null;
      assert.equal(operation, 'get-saved-syllabus-coverage');
      return report;
    }, app: { openSession: () => assert.fail('Must not navigate when creation fails') } },
    openModal: () => assert.fail('Syllabus gaps must remain inline'),
    button: (parent: FakeElement, label: string, onClick: () => Promise<void>, _signal: AbortSignal, options: any) => {
      const button = new FakeElement('button');
      button.textContent = label;
      button.title = options.title;
      button.addEventListener('click', () => { void onClick(); });
      parent.append(button);
      return { update() {}, dispose() {} };
    },
    badge: (parent: FakeElement, label: string) => parent.append(label),
  } as unknown as import('../src/frontend/dom.ts').UiHelpers;
  try {
    mountSyllabusCoverage(body as unknown as HTMLElement, ui, abort.signal, subject);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.match(body.textContent, /Partially covered/);
    assert.match(body.textContent, /Coverage unknown/);
    assert.match(body.textContent, /Learn the remaining mechanism/);
    const actions = body.querySelectorAll('button');
    assert.equal(actions.length, 4);
    assert.equal(actions.filter(button => button.title.includes('Open a new teaching page')).length, 2);
    assert.equal(actions.filter(button => button.textContent === 'I know this').length, 2);
    globalThis.fetch = async () => new Response('Failure', { status: 500 });
    actions[0]!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.match(body.textContent, /Could not create a teaching page/);
    assert.equal(body.querySelectorAll('button').length, 4);
  } finally {
    abort.abort();
    globalThis.fetch = originalFetch;
  }
});

it('renders accessible coverage bars, keeps unchecked coverage distinct, and refreshes without navigation', async () => {
  installFakeDom();
  const { knowledgeProgress, progressBar, mountKnowledgeProgress, syllabusProgressSource, refreshSyllabusProgress } = await import('../src/frontend/progress.ts');
  const summary = { total: 4, covered: 1, partial: 1, missing: 1, unknown: 1, checkedAt: 123 };
  const host = new FakeElement('div');
  knowledgeProgress(host as unknown as HTMLElement, summary);
  const bar = host.querySelectorAll('div').find(node => node.getAttribute('role') === 'progressbar')!;
  assert.equal(bar.getAttribute('aria-valuenow'), '1');
  assert.equal(bar.getAttribute('aria-valuemax'), '4');
  assert.match(bar.getAttribute('aria-valuetext')!, /25%/);
  assert.equal(bar.children[0]!.style.width, '25%');
  assert.match(host.textContent, /1 partial · 1 not covered · 1 unknown/);
  const unchecked = new FakeElement('div');
  knowledgeProgress(unchecked as unknown as HTMLElement, { ...summary, covered: 0, checkedAt: null });
  assert.match(unchecked.textContent, /Not checked yet/);
  assert.doesNotMatch(unchecked.textContent, /0%/);
  const empty = new FakeElement('div');
  progressBar(empty as unknown as HTMLElement, 'Assessment coverage', 0, 0, 'No topics.');
  assert.match(empty.textContent, /No syllabus/);
  assert.doesNotMatch(empty.textContent, /NaN/);

  let calls = 0;
  const abort = new AbortController();
  const ui = { ctx: { onNotification: () => () => {}, call: async (operation: string) => {
    assert.equal(operation, 'get-syllabus-progress');
    calls++;
    return { overall: { ...summary, covered: calls === 1 ? 1 : 2 }, subjects: {} };
  } } } as unknown as import('../src/frontend/dom.ts').UiHelpers;
  const live = new FakeElement('div');
  const source = syllabusProgressSource(ui, abort.signal);
  mountKnowledgeProgress(live as unknown as HTMLElement, source);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.match(live.textContent, /25%/);
  refreshSyllabusProgress();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.match(live.textContent, /50%/);
  abort.abort();
  refreshSyllabusProgress();
  assert.equal(calls, 2);
});

it('starts syllabus checks without popups and keeps them running when the page is left', async () => {
  installFakeDom();
  const { mountSyllabusCoverage } = await import('../src/frontend/syllabus-coverage.ts');
  const { syllabusCoverageButton } = await import('../src/frontend/knowledge.ts');
  const calls: string[] = [];
  let active = false;
  let resolveStart!: (value: { taskId: string }) => void;
  let identify!: () => void | Promise<void>;
  const ui = {
    ctx: { onNotification: () => () => {}, call: async (operation: string) => {
      calls.push(operation);
      if (operation === 'get-active-syllabus-coverage') return active ? { taskId: 'coverage_task' } : null;
      if (operation === 'get-saved-syllabus-coverage') return null;
      if (operation === 'start-syllabus-coverage') return await new Promise(resolve => { resolveStart = resolve; });
      if (operation === 'get-syllabus-coverage') return { status: 'running', report: null };
      throw new Error(`Unexpected operation: ${operation}`);
    } },
    openModal: () => assert.fail('Identify must never open a popup'),
    setFlash() {},
    button: (_parent: unknown, label: string, onClick: () => void | Promise<void>) => {
      if (label === 'Identify syllabus elements not covered') identify = onClick;
      return { update() {}, dispose() {} };
    },
  } as unknown as import('../src/frontend/dom.ts').UiHelpers;
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  const firstPage = new AbortController();
  const body = new FakeElement('div');
  mountSyllabusCoverage(body as unknown as HTMLElement, ui, firstPage.signal);
  await tick();
  assert.equal(calls.filter(operation => operation === 'start-syllabus-coverage').length, 0);
  syllabusCoverageButton(body as unknown as HTMLElement, ui, firstPage.signal);
  const started = identify();
  await tick();
  firstPage.abort();
  active = true;
  resolveStart({ taskId: 'coverage_task' });
  await started;
  assert.ok(!calls.includes('cancel-syllabus-coverage'));

  const returnedPage = new AbortController();
  const returnedBody = new FakeElement('div');
  mountSyllabusCoverage(returnedBody as unknown as HTMLElement, ui, returnedPage.signal);
  await tick();
  assert.match(returnedBody.textContent, /Checking syllabus coverage in the background/);
  assert.equal(calls.filter(operation => operation === 'start-syllabus-coverage').length, 1);
  assert.equal(calls.filter(operation => operation === 'get-syllabus-coverage').length, 1);
  returnedPage.abort();
  await tick();
  assert.ok(!calls.includes('cancel-syllabus-coverage'));
});

it('shows live worker activity and ignores responses after the monitor closes', async () => {
  installFakeDom();
  const { mountWorkerActivity } = await import('../src/frontend/worker-activity.ts');
  const body = new FakeElement('div');
  const abort = new AbortController();
  let resync!: () => void;
  let stopped = false;
  let finish!: (value: unknown) => void;
  let calls = 0;
  const ctx = {
    onResync(callback: () => void) { resync = callback; return () => { stopped = true; }; },
    async call(operation: string) {
      assert.equal(operation, 'get-worker-activity');
      calls++;
      if (calls > 1) return await new Promise(resolve => { finish = resolve; });
      return [{ id: 'worker-1', definitionId: 'examharness-mark-answer-v1', status: 'running', turns: 3, activity: 'Checking rubric' }];
    },
  } as unknown as FrontendContext;
  mountWorkerActivity(body as unknown as HTMLElement, ctx, abort.signal);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.match(body.textContent, /Worker activity \(1 active\)/);
  assert.match(body.textContent, /Answer marking · running · 3 completed turns/);
  assert.match(body.textContent, /Checking rubric/);
  resync();
  abort.abort();
  finish([]);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(stopped, true);
  assert.match(body.textContent, /Checking rubric/);
  assert.equal(calls, 2);
});

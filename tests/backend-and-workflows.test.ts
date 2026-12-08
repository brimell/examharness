import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { activate } from '../src/backend/index.ts';
import { openStore } from '../src/backend/store.ts';
import { createExamHarnessService } from '../src/backend/service.ts';
import type { AgentToolLite, BackendContext, TaskSnapshot, WorkerStartOptions } from '../src/backend/host.ts';
import type { AppSnapshot } from '../src/core/dto.ts';
import { questionsOf } from '../src/core/exam.ts';

function createMockBackendHost(dataDirectory: string) {
  const abortController = new AbortController();
  const cleanups: (() => void | Promise<void>)[] = [];
  const handlers = new Map<string, (input: unknown) => unknown>();
  const workerDefs = new Map<string, { validateResult?: (r: unknown, c: any) => void | Promise<void> }>();
  const tasks = new Map<string, TaskSnapshot>();
  const taskListeners = new Map<string, Set<(s: TaskSnapshot) => void>>();
  const taskWaiters = new Map<string, { resolve: () => void }[]>();
  const emitted: string[] = [];
  let registeredToolsFactory: ((context: { chatId: string; agent: 'teacher' | 'practice' | 'prober' }) => AgentToolLite[]) | null = null;

  const ctx: BackendContext = {
    manifest: { id: 'examharness', version: '0.1.0' },
    dataDirectory,
    signal: abortController.signal,
    cleanup(fn) { cleanups.push(fn); },
    learning: {
      graph: () => ({
        propositions: [
          { id: 'n_cache', name: 'Cache locality', statement: 'Spatial and temporal locality reduce AMAT.', aliases: [] },
          { id: 'n_amat', name: 'AMAT formula', statement: 'AMAT = Hit time + Miss rate × Miss penalty.', aliases: [] },
        ],
        logicalEdges: [{ from: 'n_cache', to: 'n_amat' }],
        sessions: { chat_1: 'Memory Hierarchy Session' },
        nodeSessions: { n_cache: ['chat_1'] },
      }),
    },
    inference: {
      async catalog() {
        return {
          models: [{ id: 'mock-pro', name: 'Mock Pro', provider: 'loopback', supportedLevels: ['low', 'medium'] }],
          defaults: { model: { provider: 'loopback', id: 'mock-pro' }, thinkingLevel: 'low' },
          slots: { strong: { model: { provider: 'loopback', id: 'mock-pro' } } },
        };
      },
    },
    workers: {
      register(def) {
        workerDefs.set(def.id, def);
        return () => { workerDefs.delete(def.id); };
      },
      start(definitionId: string, options: WorkerStartOptions): TaskSnapshot {
        const id = `task_${randomUUID()}`;
        const snap: TaskSnapshot = {
          id,
          requestId: options.requestId,
          definitionId,
          status: 'running',
          input: options.input,
          turns: 1,
        };
        tasks.set(id, snap);
        return structuredClone(snap);
      },
      list() { return [...tasks.values()].map(t => structuredClone(t)); },
      get(id) {
        const t = tasks.get(id);
        if (!t) throw new Error(`Unknown task ${id}`);
        return structuredClone(t);
      },
      subscribe(id, listener) {
        const set = taskListeners.get(id) ?? new Set();
        set.add(listener);
        taskListeners.set(id, set);
        const cur = tasks.get(id);
        if (cur) listener(structuredClone(cur));
        return () => { set.delete(listener); };
      },
      wait(id) {
        const cur = tasks.get(id);
        if (cur && ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(cur.status)) {
          return Promise.resolve(cur);
        }
        return new Promise<void>(resolve => {
          const list = taskWaiters.get(id) ?? [];
          list.push({ resolve });
          taskWaiters.set(id, list);
        });
      },
      cancel(id) {
        const t = tasks.get(id);
        if (t) {
          t.status = 'cancelled';
          for (const l of taskListeners.get(id) ?? []) l(structuredClone(t));
          for (const w of taskWaiters.get(id) ?? []) w.resolve();
          taskWaiters.delete(id);
        }
      },
    },
    registerInstructions() { return () => {}; },
    registerTools(contrib) {
      registeredToolsFactory = contrib.create;
      return () => { registeredToolsFactory = null; };
    },
    handle(name, handler) {
      if (handlers.has(name)) throw new Error(`Duplicate handler ${name}`);
      handlers.set(name, handler);
      return () => { handlers.delete(name); };
    },
    events: {
      emit(topic) { emitted.push(topic); },
    },
  };

  async function completeTask(taskId: string, result: unknown) {
    const t = tasks.get(taskId)!;
    const def = workerDefs.get(t.definitionId);
    if (def?.validateResult) {
      await def.validateResult(result, { taskId, input: t.input, signal: abortController.signal });
    }
    t.status = 'succeeded';
    t.result = result;
    for (const l of taskListeners.get(taskId) ?? []) l(structuredClone(t));
    for (const w of taskWaiters.get(taskId) ?? []) w.resolve();
    taskWaiters.delete(taskId);
    await new Promise(r => setTimeout(r, 10));
  }

  async function failTask(taskId: string, message: string) {
    const t = tasks.get(taskId)!;
    t.status = 'failed';
    t.error = { code: 'run_error', message };
    for (const l of taskListeners.get(taskId) ?? []) l(structuredClone(t));
    for (const w of taskWaiters.get(taskId) ?? []) w.resolve();
    taskWaiters.delete(taskId);
    await new Promise(r => setTimeout(r, 10));
  }

  async function deactivate() {
    abortController.abort();
    for (const fn of cleanups.splice(0)) await fn();
  }

  return {
    ctx,
    handlers,
    tasks,
    emitted,
    completeTask,
    failTask,
    deactivate,
    getTools: () => registeredToolsFactory?.({ chatId: 'chat_1', agent: 'teacher' }) ?? [],
  };
}

describe('Backend workflows, persistence, hybrid marking, versioning & agent guards', () => {
  it('runs full exam lifecycle, protects solutions during active attempts, recovers across restarts and preserves historical exam versions', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'examharness-test-'));
    try {
      const host1 = createMockBackendHost(tmpDir);
      activate(host1.ctx);

      const call = async <T = any>(op: string, input: unknown = {}): Promise<T> =>
        await (host1.handlers.get(op)!(input) as Promise<T>);

      // Load Computer Systems example fixtures
      let snap: AppSnapshot = await call('load-example-fixtures');
      assert.equal(snap.subjects.length, 1);
      assert.equal(snap.exams.length, 2);

      const subjectId = snap.subjects[0]!.id;
      const mixedExam = snap.exams[1]!; // Mixed objective + written + programming

      // Duplicate document import check
      const imp1 = await call('import-document', {
        subjectId,
        name: 'slides.md',
        kind: 'lecture-slides',
        markdown: '# Cache Architecture\nWrite-back with write-allocate.',
        notices: [],
      });
      assert.equal(imp1.duplicate, false);
      const imp2 = await call('import-document', {
        subjectId,
        name: 'slides-copy.md',
        kind: 'lecture-slides',
        markdown: '# Cache Architecture\nWrite-back with write-allocate.',
        notices: [],
      });
      assert.equal(imp2.duplicate, true);
      assert.equal(imp2.state.documents.length, 1);

      // Start an exam-mode attempt on Mixed Exam
      const started = await call<{ state: AppSnapshot; attemptId: string }>('start-attempt', {
        examId: mixedExam.id,
        mode: 'exam',
      });
      const attemptId = started.attemptId;
      const clientAttempt = started.state.attempts.find(a => a.id === attemptId)!;

      // Verify solution & rubric redaction while attempt is in-progress!
      const clientQs = questionsOf(clientAttempt.exam);
      const choiceQ = clientQs.find(q => q.type === 'multiple-choice')!;
      assert.equal(choiceQ.type, 'multiple-choice');
      if (choiceQ.type === 'multiple-choice') {
        assert.deepEqual(choiceQ.correctOptionIds, []);
      }
      assert.equal(choiceQ.rubric.exemplar, '');
      assert.equal(choiceQ.hint, '');

      // Verify Exam Library also locks & redacts the active paper and refuses edits mid-exam
      const lockedExamSummary = started.state.exams.find(e => e.id === mixedExam.id)!;
      assert.equal(lockedExamSummary.hasActiveExamAttempt, true);
      await assert.rejects(
        async () => call('save-exam', { subjectId, examId: mixedExam.id, version: mixedExam.latestVersion }),
        /in progress/i,
      );

      // Verify teaching agent tool refuses leaking solutions/results while attempt is in-progress
      const tools = host1.getTools();
      const resultsTool = tools.find(t => t.name === 'examharness_get_attempt_results')!;
      await assert.rejects(
        () => resultsTool.execute('tc1', { attemptId }),
        /in progress/i,
      );

      // Save answers for objective numerical Q3 (answer 3.6) and written Q6
      const numQ = clientQs.find(q => q.number === '3')!;
      const shortQ = clientQs.find(q => q.number === '6')!;
      await call('save-response', {
        attemptId,
        questionId: numQ.id,
        answer: { kind: 'number', raw: '3.6', value: 3.6 },
        flagged: true,
        elapsedDeltaMs: 14_500,
      });
      await call('save-response', {
        attemptId,
        questionId: shortQ.id,
        answer: { kind: 'text', text: 'If the ISR preempts the holder on a single core and spins on the lock, the holder can never run to release it.' },
        flagged: false,
        elapsedDeltaMs: 42_000,
      });

      // Simulate application restart mid-examination!
      await host1.deactivate();

      const host2 = createMockBackendHost(tmpDir);
      activate(host2.ctx);
      const call2 = async <T = any>(op: string, input: unknown = {}): Promise<T> =>
        await (host2.handlers.get(op)!(input) as Promise<T>);

      const recoveredSnap: AppSnapshot = await call2('get-state');
      const recoveredAttempt = recoveredSnap.attempts.find(a => a.id === attemptId)!;
      assert.equal(recoveredAttempt.status, 'in-progress');
      assert.equal(recoveredAttempt.responses[numQ.id]?.flagged, true);
      assert.equal(recoveredAttempt.responses[numQ.id]?.timeSpentMs, 14_500);

      // Submit attempt -> deterministic questions marked immediately, semantic questions dispatch AI worker tasks
      const postSubmit: AppSnapshot = await call2('submit-attempt', { attemptId });
      const submittedAttempt = postSubmit.attempts.find(a => a.id === attemptId)!;
      assert.equal(submittedAttempt.results[numQ.id]?.awarded, 4);
      assert.equal(submittedAttempt.results[numQ.id]?.method, 'deterministic');
      // Unanswered written/programming questions scored 0 deterministically without wasting LLM calls!
      const extQ = clientQs.find(q => q.number === '7')!;
      assert.equal(submittedAttempt.results[extQ.id]?.method, 'unanswered');
      assert.equal(submittedAttempt.results[extQ.id]?.awarded, 0);
      // Only answered semantic question Q6 started an AI marking worker!
      assert.equal(host2.tasks.size, 1);

      const [markingTaskId] = [...host2.tasks.keys()];
      // Simulate first AI marking failure, then retry without duplication
      await host2.failTask(markingTaskId!, 'Provider rate limit');
      let afterFail: AppSnapshot = await call2('get-state');
      assert.ok(afterFail.attempts.find(a => a.id === attemptId)!.results[shortQ.id]?.error);

      await call2('retry-marking', { attemptId, questionId: shortQ.id });
      const retryTasks = [...host2.tasks.values()].filter(t => t.status === 'running');
      assert.equal(retryTasks.length, 1);

      await host2.completeTask(retryTasks[0]!.id, {
        awardedMarks: 5,
        maxMarks: 5,
        criteria: [
          { description: 'Identifies preemption while lock is held by interrupted thread', awarded: 2, max: 2, comment: 'Clear' },
          { description: 'Explains that on a single core the interrupted holder cannot run to release the lock while the ISR spins', awarded: 3, max: 3, comment: 'Exact' },
        ],
        explanation: 'Complete and accurate uniprocessor deadlock analysis.',
        missing: [],
        misconceptions: [],
        improvements: [],
        conceptIds: ['n_cache'],
        manualReviewAdvised: false,
      });

      const markedSnap: AppSnapshot = await call2('get-state');
      const markedAttempt = markedSnap.attempts.find(a => a.id === attemptId)!;
      assert.equal(markedAttempt.status, 'marked');
      assert.equal(markedAttempt.results[shortQ.id]?.awarded, 5);
      assert.equal(markedAttempt.results[shortQ.id]?.provisional, true);

      // Manual mark override + audit trail
      const overriddenSnap: AppSnapshot = await call2('override-mark', {
        attemptId,
        questionId: shortQ.id,
        awarded: 4.5,
        reason: 'Minor terminology slip',
      });
      const overriddenRes = overriddenSnap.attempts.find(a => a.id === attemptId)!.results[shortQ.id]!;
      assert.equal(overriddenRes.awarded, 4.5);
      assert.equal(overriddenRes.method, 'manual');
      assert.equal(overriddenRes.provisional, false);
      assert.equal(overriddenRes.overrides.length, 1);
      assert.equal(overriddenRes.overrides[0]?.previousAwarded, 5);

      // Now edit the examination -> must create Version 2 while leaving the historical attempt untouched!
      const editedVersion = structuredClone(mixedExam.latestVersion);
      editedVersion.title = 'Mixed Paper — Revised Edition';
      editedVersion.sections[0]!.questions.pop();
      const savedEdit = await call2<{ state: AppSnapshot; examId: string }>('save-exam', {
        subjectId,
        examId: mixedExam.id,
        version: editedVersion,
      });
      const updatedExamSummary = savedEdit.state.exams.find(e => e.id === mixedExam.id)!;
      assert.equal(updatedExamSummary.versionCount, 2);
      assert.equal(updatedExamSummary.latestVersion.versionNumber, 2);

      const historicalAttempt = savedEdit.state.attempts.find(a => a.id === attemptId)!;
      assert.equal(historicalAttempt.exam.versionNumber, 1);
      assert.notEqual(historicalAttempt.exam.title, 'Mixed Paper — Revised Edition');

      // Now that the attempt is marked and no active exam is running, the teaching agent can inspect results
      const agentTools2 = host2.getTools();
      const resOut = await agentTools2.find(t => t.name === 'examharness_get_attempt_results')!.execute('tc2', { attemptId });
      assert.match(resOut.content[0]!.text, /Complete and accurate/);

      await host2.deactivate();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('auto-submits expired timed exam attempts and handles AI generation + draft review end-to-end', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'examharness-timer-'));
    try {
      let now = 1_765_000_000_000;
      const host = createMockBackendHost(tmpDir);
      const store = openStore(tmpDir);
      const service = createExamHarnessService(host.ctx, store, () => now);

      service.loadExampleFixtures();
      const snap0 = service.snapshot(now);
      const subjectId = snap0.subjects[0]!.id;
      const mcqExamId = snap0.exams[0]!.id;

      // Start 120-minute exam
      const { attemptId } = service.startAttempt({ examId: mcqExamId, mode: 'exam' }, now);
      // Advance clock past deadline (121 minutes)
      now += 121 * 60_000;
      const snapAfterExpiry = service.snapshot(now);
      const expiredAttempt = snapAfterExpiry.attempts.find(a => a.id === attemptId)!;
      assert.equal(expiredAttempt.status, 'marked');
      assert.equal(expiredAttempt.autoSubmitted, true);

      // AI exam generation -> review draft -> accept
      const gen = await service.startExamGeneration({
        subjectId,
        questionCount: 2,
        totalMarks: 8,
      });
      assert.ok(gen.jobId);
      const [genTaskId] = [...host.tasks.keys()];
      await host.completeTask(genTaskId!, {
        title: 'AI Generated Digital Logic Quiz',
        durationMinutes: 20,
        sections: [{
          title: 'Section A',
          questions: [
            {
              number: '1',
              type: 'single-choice',
              prompt: 'What is A + A·B equal to by absorption?',
              marks: 4,
              topic: 'Digital logic',
              options: ['A', 'B', 'A·B', '1'],
              correctOptions: [0],
            },
            {
              number: '2',
              type: 'numerical',
              prompt: 'How many rows are in a 4-input truth table?',
              marks: 4,
              topic: 'Digital logic',
              numericAnswer: 16,
              tolerance: 0,
            },
          ],
        }],
      });

      const snapWithDraft = service.snapshot(now);
      const job = snapWithDraft.jobs.find(j => j.id === gen.jobId)!;
      assert.equal(job.status, 'succeeded');
      assert.ok(job.draft);

      const accepted = service.acceptJobDraft({ jobId: job.id, version: job.draft });
      assert.equal(accepted.state.exams.length, 3);

      service.dispose();
      await host.deactivate();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});


describe('Automatic concept linking through agent tools', () => {
  it('exposes graph propositions and includes valid topic links in the subject', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'examharness-links-'));
    const host = createMockBackendHost(dir);
    try {
      activate(host.ctx);
      const tools = host.getTools();
      const graph = await tools.find(t => t.name === 'examharness_list_concepts')!.execute('list', {});
      assert.match(JSON.stringify(graph), /Spatial and temporal locality/);
      await tools.find(t => t.name === 'examharness_save_subject')!.execute('save', {
        name: 'Caches',
        topics: [{ name: 'Locality', conceptIds: ['n_cache', 'unknown', 'n_cache'] }],
      });
      const snap = await host.handlers.get('get-state')!({}) as AppSnapshot;
      assert.deepEqual(snap.subjects[0]!.conceptIds, ['n_cache']);
      assert.deepEqual(snap.subjects[0]!.topics[0]!.conceptIds, ['n_cache']);
    } finally {
      await host.deactivate();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Embedded chatbot generation', () => {
  it('creates subjects and exams with attached grounding, persists history, and handles cancellation and failures', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'examharness-chat-'));
    const host = createMockBackendHost(dir);
    const service = createExamHarnessService(host.ctx, openStore(dir));
    try {
      await assert.rejects(service.sendChatMessage({ text: ' ' }), /Type instructions/);
      const sent = await service.sendChatMessage({
        text: 'Create a Computer Systems subject and an exam from these notes.',
        subjectId: 'obsolete-selected-subject',
        attachments: [{ name: 'Notes.md', kind: 'other', markdown: 'Caches exploit locality.' }],
      });
      const task = [...host.tasks.values()].at(-1)!;
      assert.equal(task.definitionId, 'examharness-chat-builder-v1');
      assert.equal(sent.state.chatMessages.at(-1)!.status, 'running');
      assert.ok(sent.state.chatMessages.every(message => message.subjectId === null));
      service.loadExampleFixtures();
      await host.completeTask(task.id, {
        reply: 'Created your revision material.',
        subjects: [{ name: 'Chat Systems', conceptIds: ['unknown'], topics: [{ name: 'Caches', conceptIds: ['n_cache', 'n_cache', 'unknown'] }] }],
        exams: [{ title: 'Chat mock', subjectName: 'Chat Systems', sections: [{ title: 'Caches', questions: [{ type: 'numerical', prompt: 'How many bytes in 1 KiB?', marks: 1, numericAnswer: 1024, tolerance: 0 }] }] }],
      });
      const snap = service.snapshot();
      const message = snap.chatMessages.find(m => m.id === sent.messageId)!;
      assert.equal(message.status, 'succeeded');
      assert.equal(message.createdSubjects.length, 1);
      const linkedSubject = snap.subjects.find(s => s.id === message.createdSubjects[0]!.id)!;
      assert.deepEqual(linkedSubject.conceptIds, ['n_cache']);
      assert.deepEqual(linkedSubject.topics[0]!.conceptIds, ['n_cache']);
      assert.equal(message.createdExams.length, 1);
      assert.equal(message.importedDocuments.length, 1);
      assert.ok(snap.exams.some(e => e.id === message.createdExams[0]!.id));
      assert.equal(openStore(dir).get().chatMessages.length, 2);

      const cancelled = await service.sendChatMessage({ text: 'Create another exam.' });
      service.cancelChatMessage({ messageId: cancelled.messageId });
      assert.equal(service.snapshot().chatMessages.at(-1)!.status, 'cancelled');
      const failed = await service.sendChatMessage({ text: 'Try again.' });
      await host.failTask([...host.tasks.values()].at(-1)!.id, 'Provider unavailable');
      const failure = service.snapshot().chatMessages.find(m => m.id === failed.messageId)!;
      assert.equal(failure.status, 'failed');
      assert.match(failure.error!, /Provider unavailable/);
      service.clearChatHistory();
      assert.equal(service.snapshot().chatMessages.length, 0);
      assert.ok(service.snapshot().exams.some(e => e.id === message.createdExams[0]!.id));
    } finally {
      await host.deactivate();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Structured syllabus coverage workflow', () => {
  it('scopes checks, returns structured results, rejects invalid references and cancels work', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eh-coverage-'));
    const host = createMockBackendHost(dir);
    activate(host.ctx);
    const call = async <T>(name: string, input: unknown = {}): Promise<T> => await host.handlers.get(name)!(input) as T;
    try {
      let snap = await call<AppSnapshot>('load-example-fixtures');
      const original = snap.subjects[0]!;
      snap = await call<AppSnapshot>('save-subject', { ...original, id: undefined, name: 'Second subject', topics: [{ ...original.topics[0]!, id: 'second_topic' }] });
      const scoped = await call<{ taskId: string }>('start-syllabus-coverage', { subjectId: original.id });
      const input = host.tasks.get(scoped.taskId)!.input as { elements: { id: string; subjectId: string }[] };
      assert.ok(input.elements.length > original.topics.length);
      assert.ok(input.elements.every(element => element.subjectId === original.id));
      await host.completeTask(scoped.taskId, { items: [{ elementId: input.elements[0]!.id, status: 'partial', reason: 'Some learning objectives remain unsupported.', conceptIds: ['n_cache'] }] });
      const result = await call<{ status: string; report: { items: { status: string; teachingPrompt: string }[] } }>('get-syllabus-coverage', scoped);
      assert.equal(result.status, 'succeeded');
      assert.equal(result.report.items[0]!.status, 'partial');
      assert.match(result.report.items[0]!.teachingPrompt, /Computer Systems/);
      assert.ok(result.report.items.slice(1).every(item => item.status === 'unknown'));
      assert.deepEqual(await call('get-saved-syllabus-coverage', { subjectId: original.id }), result.report);
      const reopenedHost = createMockBackendHost(dir);
      activate(reopenedHost.ctx);
      assert.deepEqual(await reopenedHost.handlers.get('get-saved-syllabus-coverage')!({ subjectId: original.id }), result.report);
      await reopenedHost.deactivate();
      const progress = await call<import('../src/core/syllabus-coverage.ts').SyllabusProgressData>('get-syllabus-progress');
      assert.equal(progress.subjects[original.id]!.partial, 1);
      assert.equal(progress.overall.total, Object.values(progress.subjects).reduce((sum, value) => sum + value.total, 0));
      assert.equal(progress.overall.unknown, progress.overall.total - 1);
      const all = await call<{ taskId: string }>('start-syllabus-coverage', { subjectId: null });
      const allInput = host.tasks.get(all.taskId)!.input as typeof input;
      assert.equal(new Set(allInput.elements.map(element => element.subjectId)).size, 2);
      await assert.rejects(host.completeTask(all.taskId, { items: [{ elementId: 'invented', status: 'missing', reason: 'Gap', conceptIds: [] }] }), /unknown or duplicate/);
      await call('cancel-syllabus-coverage', all);
      assert.equal((await call<{ status: string }>('get-syllabus-coverage', all)).status, 'cancelled');
      const combined = await call<{ taskId: string }>('start-syllabus-coverage', { subjectId: null });
      const combinedInput = host.tasks.get(combined.taskId)!.input as typeof input;
      await host.completeTask(combined.taskId, { items: combinedInput.elements.map(element => ({ elementId: element.id, status: 'covered', reason: 'Supporting knowledge evidence.', conceptIds: ['n_cache'] })) });
      await call('get-syllabus-coverage', combined);
      const combinedProgress = await call<import('../src/core/syllabus-coverage.ts').SyllabusProgressData>('get-syllabus-progress');
      assert.equal(combinedProgress.overall.covered, combinedProgress.overall.total);
      assert.ok(Object.values(combinedProgress.subjects).every(subject => subject.covered === subject.total));
      const subjectReport = await call<import('../src/core/syllabus-coverage.ts').SyllabusCoverageReport>('get-saved-syllabus-coverage', { subjectId: original.id });
      assert.ok(subjectReport.items.every(item => item.subjectId === original.id && item.status === 'covered'));
      await assert.rejects(call('start-syllabus-coverage', { subjectId: 'nonexistent' }), /No subjects/);
      await assert.rejects(call('get-syllabus-coverage', { taskId: 'some-other-task' }), /not found/);
      await call('save-subject', { ...original, name: 'Updated syllabus' });
      assert.ok(await call('get-saved-syllabus-coverage', { subjectId: original.id }));
      const changedProgress = await call<import('../src/core/syllabus-coverage.ts').SyllabusProgressData>('get-syllabus-progress');
      assert.equal(changedProgress.subjects[original.id]!.covered, changedProgress.subjects[original.id]!.total);
    } finally {
      await host.deactivate();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

it('continues coverage work without an open popup, reuses active checks and saves results without frontend polling', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eh-background-coverage-'));
  const host = createMockBackendHost(dir);
  activate(host.ctx);
  const call = async <T>(operation: string, input: unknown = {}): Promise<T> => await host.handlers.get(operation)!(input) as T;
  try {
    const snap = await call<AppSnapshot>('load-example-fixtures');
    const subjectId = snap.subjects[0]!.id;
    const [first, reopened] = await Promise.all([
      call<{ taskId: string }>('start-syllabus-coverage', { subjectId }),
      call<{ taskId: string }>('start-syllabus-coverage', { subjectId }),
    ]);
    assert.equal(first.taskId, reopened.taskId);
    assert.equal(host.tasks.size, 1);
    assert.deepEqual(await call('get-active-syllabus-coverage', { subjectId }), first);
    assert.deepEqual(await call('start-syllabus-coverage', { subjectId }), first);
    assert.equal(await call('get-active-syllabus-coverage', { subjectId: null }), null);

    // No get-syllabus-coverage calls: the backend must persist completion itself.
    const input = host.tasks.get(first.taskId)!.input as { elements: { id: string }[] };
    await host.completeTask(first.taskId, { items: input.elements.map(element => ({
      elementId: element.id, status: 'missing', reason: 'No supporting knowledge evidence.', conceptIds: [],
    })) });
    const disk = JSON.parse(fs.readFileSync(path.join(dir, 'examharness.json'), 'utf8')).syllabusCoverage;
    assert.equal(disk[subjectId].items.length, input.elements.length);
    assert.ok(host.emitted.includes('syllabus-coverage-completed'));
    assert.equal(await call('get-active-syllabus-coverage', { subjectId }), null);
    assert.deepEqual(await call('get-saved-syllabus-coverage', { subjectId }), disk[subjectId]);
    const { openStore } = await import('../src/backend/store.ts');
    const { buildExport, parseExport, mergeExport, emptyState } = await import('../src/core/state.ts');
    const stored = openStore(dir).get();
    assert.deepEqual(stored.syllabusCoverage[subjectId], disk[subjectId]);
    const bundle = parseExport(buildExport(stored, 'test', () => null, [subjectId]));
    const restored = emptyState();
    const imported = mergeExport(restored, bundle, () => {});
    assert.equal(imported.added.syllabusCoverage, 1);
    assert.deepEqual(restored.syllabusCoverage[subjectId], disk[subjectId]);
    assert.equal(mergeExport(restored, bundle, () => {}).skipped.syllabusCoverage, 1);
    assert.deepEqual(buildExport(stored, 'test', () => null, ['another']).syllabusCoverage, {});
    assert.throws(() => parseExport({ ...bundle, syllabusCoverage: { [subjectId]: { items: [] } } }), /coverage/);

    // Existing standalone reports are migrated into the primary store on open.
    const oldState = structuredClone(stored) as Partial<typeof stored>;
    delete oldState.syllabusCoverage;
    fs.writeFileSync(path.join(dir, 'examharness.json'), JSON.stringify(oldState));
    fs.writeFileSync(path.join(dir, 'syllabus-coverage.json'), JSON.stringify({ [subjectId]: { fingerprint: 'legacy', report: disk[subjectId] } }));
    assert.deepEqual(openStore(dir).get().syllabusCoverage[subjectId], disk[subjectId]);
    assert.ok(fs.existsSync(path.join(dir, 'syllabus-coverage.json.bak')));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'examharness.json'), 'utf8')).syllabusCoverage[subjectId], disk[subjectId]);

  } finally {
    await host.deactivate();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


describe('Worker activity', () => {
  it('returns live plugin metadata without exposing worker payloads or unrelated workers', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'examharness-activity-'));
    const host = createMockBackendHost(directory);
    try {
      activate(host.ctx);
      const task: TaskSnapshot = {
        id: 'activity-task', requestId: 'request', definitionId: 'examharness-mark-answer-v1',
        status: 'running', turns: 2, activity: 'Checking rubric', input: { secret: 'solution' }, result: { secret: 'answer' },
      };
      host.tasks.set(task.id, task);
      host.tasks.set('unrelated', { ...task, id: 'unrelated', definitionId: 'another-plugin' });
      const read = () => host.handlers.get('get-worker-activity')!({}) as Record<string, unknown>[];
      assert.deepEqual(read(), [{ id: task.id, definitionId: task.definitionId, status: 'running', turns: 2, activity: 'Checking rubric', error: undefined }]);
      task.status = 'failed';
      task.error = { code: 'provider', message: 'Provider unavailable' };
      assert.equal(read()[0]!.status, 'failed');
      assert.equal(read()[0]!.error, 'Provider unavailable');
      assert.equal('input' in read()[0]!, false);
      assert.equal('result' in read()[0]!, false);
    } finally {
      await host.deactivate();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});

it('persists imported topic associations through the backend and returns refreshed graph concepts', async () => {
  const { knownTopicFilename } = await import('../src/core/known-topic-links.ts');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'examharness-links-'));
  const host = createMockBackendHost(directory);
  try {
    const store = openStore(directory);
    const service = createExamHarnessService(host.ctx, store);
    const snapshot = service.saveSubject({ name: 'Subject', conceptIds: ['existing'], topics: [{ id: 'topic', name: 'Topic', alreadyKnown: true, conceptIds: ['previous'] }] });
    const subject = snapshot.subjects[0]!;
    host.ctx.learning.graph = () => ({
      propositions: [{ id: 'native-node', name: 'Imported fact', statement: 'A precise fact.', aliases: [], provenance: [{ chatId: 'source' }] }],
      logicalEdges: [], fileSources: { source: knownTopicFilename(subject, subject.topics[0]!) },
    });
    const refreshed = service.linkKnownTopicConcepts({ subjectId: subject.id, topicIds: ['topic'] });
    assert.deepEqual(refreshed.subjects[0]!.conceptIds, ['existing', 'native-node']);
    assert.deepEqual(refreshed.subjects[0]!.topics[0]!.conceptIds, ['previous', 'native-node']);
    assert.equal(refreshed.graph.concepts[0]!.id, 'native-node');
    const persisted = openStore(directory).get().subjects[0]!;
    assert.deepEqual(persisted.conceptIds, refreshed.subjects[0]!.conceptIds);
    service.dispose();
  } finally {
    await host.deactivate();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

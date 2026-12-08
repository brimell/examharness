import { registerGraphConnections, WORKER_GRAPH_CONNECTIONS, WORKER_GRAPH_OVERVIEW } from './graph-connections.ts';
import { registerKnownConcepts, WORKER_KNOWN_CONCEPTS } from './known-topics.ts';
import type { BackendContext } from './host.ts';
import { openStore } from './store.ts';
import { WORKER_GENERATE_EXAM, WORKER_EXTRACT_PAPER, WORKER_MARK_ANSWER, WORKER_CHAT_BUILDER, createExamHarnessService } from './service.ts';
import { registerAgentIntegration } from './agent-tools.ts';
import { WORKER_SYLLABUS_COVERAGE, registerSyllabusCoverage } from './syllabus-coverage.ts';

export function activate(ctx: BackendContext): () => void {
  const store = openStore(ctx.dataDirectory);
  const service = createExamHarnessService(ctx, store);
  service.reconcile();
  registerAgentIntegration(ctx, service);
  registerSyllabusCoverage(ctx, store, service);
  registerKnownConcepts(ctx, store, service);
  registerGraphConnections(ctx, service);

  const handle = (name: string, fn: (input: unknown) => unknown) => {
    ctx.cleanup(ctx.handle(name, (input = {}) => {
      if (ctx.signal.aborted) throw new Error('ExamHarness is disabled.');
      return fn(input);
    }));
  };

  handle('get-worker-activity', () => {
    const definitions = new Set([WORKER_GENERATE_EXAM, WORKER_EXTRACT_PAPER, WORKER_MARK_ANSWER, WORKER_CHAT_BUILDER, WORKER_SYLLABUS_COVERAGE, WORKER_KNOWN_CONCEPTS, WORKER_GRAPH_CONNECTIONS, WORKER_GRAPH_OVERVIEW]);
    return ctx.workers.list().filter(task => definitions.has(task.definitionId)).map(task => ({
      id: task.id, definitionId: task.definitionId, status: task.status, turns: task.turns,
      activity: task.activity, error: task.error?.message,
    }));
  });
  handle('get-state', () => service.snapshot());
  handle('get-catalog', () => ctx.inference.catalog());
  handle('reconcile', () => { service.reconcile(); return service.snapshot(); });
  handle('save-settings', input => service.saveSettings(input));
  handle('save-subject', input => service.saveSubject(input));
  handle('link-known-topic-concepts', input => service.linkKnownTopicConcepts(input));
  handle('delete-subject', input => service.deleteSubject(input));
  handle('import-document', input => service.importDocument(input));
  handle('read-document', input => service.readDocument(input));
  handle('delete-document', input => service.deleteDocument(input));
  handle('save-exam', input => service.saveExam(input));
  handle('archive-exam', input => service.archiveExam(input));
  handle('delete-exam', input => service.deleteExam(input));
  handle('start-exam-generation', input => service.startExamGeneration(input, 'user'));
  handle('start-paper-extraction', input => service.startPaperExtraction(input));
  handle('accept-job-draft', input => service.acceptJobDraft(input));
  handle('cancel-job', input => service.cancelJob(input));
  handle('discard-job', input => service.discardJob(input));
  handle('send-chat-message', input => service.sendChatMessage(input));
  handle('cancel-chat-message', input => service.cancelChatMessage(input));
  handle('clear-chat-history', () => service.clearChatHistory());
  handle('create-targeted-exam', input => service.createTargetedExam(input));
  handle('start-attempt', input => service.startAttempt(input));
  handle('save-response', input => service.saveResponse(input));
  handle('check-practice-question', input => service.checkPracticeQuestion(input));
  handle('submit-attempt', input => service.submitAttempt(input));
  handle('abandon-attempt', input => service.abandonAttempt(input));
  handle('retry-marking', input => service.retryMarking(input));
  handle('override-mark', input => service.overrideMark(input));
  handle('load-example-fixtures', () => service.loadExampleFixtures());
  handle('export-data', input => service.exportData(input));
  handle('import-data', input => service.importData(input));

  const cleanup = () => service.dispose();
  ctx.cleanup(cleanup);
  return cleanup;
}

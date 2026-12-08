import type { BackendContext } from './host.ts';
import { openStore } from './store.ts';
import { createExamHarnessService } from './service.ts';
import { registerAgentIntegration } from './agent-tools.ts';
import { registerSyllabusCoverage } from './syllabus-coverage.ts';

export function activate(ctx: BackendContext): () => void {
  const store = openStore(ctx.dataDirectory);
  const service = createExamHarnessService(ctx, store);
  service.reconcile();
  registerAgentIntegration(ctx, service);
  registerSyllabusCoverage(ctx, store, service);

  const handle = (name: string, fn: (input: unknown) => unknown) => {
    ctx.cleanup(ctx.handle(name, (input = {}) => {
      if (ctx.signal.aborted) throw new Error('ExamHarness is disabled.');
      return fn(input);
    }));
  };

  handle('get-state', () => service.snapshot());
  handle('get-catalog', () => ctx.inference.catalog());
  handle('reconcile', () => { service.reconcile(); return service.snapshot(); });
  handle('save-settings', input => service.saveSettings(input));
  handle('save-subject', input => service.saveSubject(input));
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

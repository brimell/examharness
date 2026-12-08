import { mountModelSelection } from './model-selection.ts';
import type { ButtonProps, WidgetHandle } from '../backend/host.ts';
import type { AppSnapshot, ChatMessageView } from '../core/dto.ts';
import { type DocumentKind } from '../core/types.ts';
import { randomId } from '../core/ids.ts';
import {
  clear, el, errMsg, fmtDateTime, lifetime, type UiHelpers,
} from './dom.ts';

const KIND_LABELS: Record<string, string> = {
  'syllabus': 'Course syllabus',
  'lecture-slides': 'Lecture slides / notes',
  'revision-notes': 'Revision notes',
  'past-paper': 'Past examination paper',
  'sample-questions': 'Sample questions',
  'mark-scheme': 'Mark scheme',
  'examiner-report': 'Examiner report',
  'regulations': 'Assessment regulations',
  'other': 'Other study data',
};

interface QueuedAttachment {
  id: string;
  name: string;
  kind: DocumentKind;
  markdown: string;
  notices: string[];
}

export interface ChatbotDraft {
  text: string;
  attachments: QueuedAttachment[];
  scrollTop?: number;
}

function threadSignature(snap: AppSnapshot): string {
  return snap.chatMessages
    .map(m => `${m.id}:${m.status}:${m.activity ?? ''}:${m.text.length}:${m.error ?? ''}:${m.createdSubjects.length}:${m.createdExams.length}`)
    .join('|')
    + `::exams=${snap.exams.map(e => e.id).join(',')}`
    + `::subs=${snap.subjects.map(s => `${s.id}:${s.name}`).join(',')}`;
}

export function renderChatbot(
  container: HTMLElement,
  initialSnap: AppSnapshot,
  ui: UiHelpers,
  signal: AbortSignal,
  draft: ChatbotDraft,
): { trySyncChatbot(next: AppSnapshot): boolean } {
  let snap = initialSnap;
  const queuedAttachments = draft.attachments;
  let convertingFiles = false;

  // Keep the composer mounted across progress updates to preserve drafts and files.
  const header = el('div', 'eh-spread eh-chat-header');
  header.append(el('h2', 'eh-h2', 'Chatbot'));
  const clearBtnHandle: WidgetHandle<ButtonProps> = ui.button(header, 'Clear chat', async () => {
    await ui.mutate('clear-chat-history', {}, signal);
  }, signal, { variant: 'ghost', disabled: snap.chatMessages.length === 0 });
  container.append(header);

  const threadPanel = el('section', 'eh-chat-thread');
  threadPanel.setAttribute('aria-live', 'polite');
  threadPanel.setAttribute('aria-label', 'Conversation');
  container.append(threadPanel);
  // The draft survives tab navigation; capture before the thread is removed.
  signal.addEventListener('abort', () => {
    draft.scrollTop = threadPanel.scrollTop;
  }, { once: true });

  const composerPanel = el('section', 'eh-chat-composer eh-stack-sm');
  const inputArea = el('textarea', 'eh-chat-textarea');
  inputArea.rows = 3;
  inputArea.value = draft.text;
  inputArea.addEventListener('input', () => {
    draft.text = inputArea.value;
  }, { signal });
  inputArea.setAttribute('aria-label', 'Message');
  inputArea.placeholder = 'Ask to create subjects or exams. Paste notes or drop files here…';
  composerPanel.append(inputArea);

  const fileInput = el('input');
  fileInput.type = 'file';
  fileInput.multiple = true;
  fileInput.hidden = true;
  fileInput.accept = '.pdf,.md,.markdown,.txt,application/pdf,text/plain,text/markdown';
  const convertStatus = el('span', 'eh-muted');
  convertStatus.setAttribute('role', 'status');
  const attachChipsHost = el('div', 'eh-row eh-chat-attachments');
  let attachScope = lifetime(signal);

  const renderQueuedAttachments = () => {
    attachScope.abort();
    attachScope = lifetime(signal);
    clear(attachChipsHost);
    if (!queuedAttachments.length) {
      attachChipsHost.hidden = true;
      return;
    }
    attachChipsHost.hidden = false;
    queuedAttachments.forEach((att, idx) => {
      const chip = el('div', 'eh-chat-chip eh-row');
      chip.append(
        el('strong', undefined, att.name),
      );
      ui.button(chip, 'Remove', () => {
        queuedAttachments.splice(idx, 1);
        renderQueuedAttachments();
        syncButtonStates();
      }, attachScope.signal, { variant: 'ghost', size: 'xs' });
      attachChipsHost.append(chip);
    });
  };

  const addFiles = async (files: File[]) => {
    if (convertingFiles || signal.aborted) return;
    const supported = files.filter(file => /\.(pdf|md|markdown|txt)$/i.test(file.name));
    if (supported.length !== files.length) ui.setFlash('Use PDF, Markdown or text files.', 'error');
    if (queuedAttachments.length + supported.length > 8) {
      ui.setFlash('Attach up to 8 files per message.', 'error');
      return;
    }
    convertingFiles = true;
    syncButtonStates();
    try {
      for (const file of supported) {
        convertStatus.textContent = `Converting ${file.name}…`;
        const converted = await ui.ctx.documents.toMarkdown(file, { signal });
        if (signal.aborted) return;
        if (!converted.markdown.trim()) continue;
        queuedAttachments.push({
          id: randomId(),
          name: converted.name || file.name,
          kind: 'other',
          markdown: converted.markdown,
          notices: converted.notices,
        });
      }
      fileInput.value = '';
      convertStatus.textContent = '';
      renderQueuedAttachments();
    } catch (err) {
      convertStatus.textContent = '';
      if (!signal.aborted) ui.setFlash(errMsg(err), 'error');
    } finally {
      convertingFiles = false;
      if (!signal.aborted) { renderQueuedAttachments(); syncButtonStates(); }
    }
  };
  fileInput.addEventListener('change', () => {
    void addFiles(Array.from(fileInput.files ?? []));
  }, { signal });
  let dragDepth = 0;
  composerPanel.addEventListener('dragenter', event => {
    event.preventDefault();
    dragDepth++;
    composerPanel.classList.add('is-dragging');
  }, { signal });
  composerPanel.addEventListener('dragover', event => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  }, { signal });
  composerPanel.addEventListener('dragleave', event => {
    event.preventDefault();
    if (--dragDepth <= 0) composerPanel.classList.remove('is-dragging');
  }, { signal });
  composerPanel.addEventListener('drop', event => {
    event.preventDefault();
    dragDepth = 0;
    composerPanel.classList.remove('is-dragging');
    void addFiles(Array.from(event.dataTransfer?.files ?? []));
  }, { signal });
  renderQueuedAttachments();
  composerPanel.append(attachChipsHost, fileInput);
  const modelRow = el('div', 'eh-row');
  modelRow.setAttribute('aria-label', 'Model selection');
  const modelSelection = mountModelSelection(modelRow, snap.settings, ui, signal, { showDefaultButton: false });
  composerPanel.append(modelRow);
  const sendBar = el('div', 'eh-spread');
  const attachActions = el('div', 'eh-row');
  const attachBtnHandle = ui.button(attachActions, 'Attach', () => fileInput.click(), signal, { variant: 'ghost' });
  attachActions.append(convertStatus);
  sendBar.append(attachActions);
  const sendBtns = el('div', 'eh-row');

  const hasInFlightTurn = () => snap.chatMessages.some(m => m.role === 'assistant' && (m.status === 'queued' || m.status === 'running'));

  const submitMessage = async () => {
    if (convertingFiles || hasInFlightTurn()) return;
    const text = inputArea.value.trim();
    if (!text && !queuedAttachments.length) {
      ui.setFlash('Enter a prompt/data or attach a document before sending.', 'error');
      return;
    }
    const attachmentsPayload = queuedAttachments.map(a => ({
      name: a.name,
      kind: a.kind,
      markdown: a.markdown,
      notices: a.notices,
    }));
    const res = await ui.mutate<{ state: AppSnapshot; messageId: string }>('send-chat-message', {
      text,
      includeSubjectDocuments: true,
      saveAttachmentsAsDocuments: true,
      attachments: attachmentsPayload,
    }, signal);
    if (res) {
      draft.text = '';
      inputArea.value = '';
      queuedAttachments.splice(0);
      renderQueuedAttachments();
      syncButtonStates();
    }
  };

  const sendBtnHandle: WidgetHandle<ButtonProps> = ui.button(
    sendBtns,
    'Send',
    submitMessage,
    signal,
    { variant: 'default' },
  );
  sendBar.append(sendBtns);
  composerPanel.append(sendBar);
  container.append(composerPanel);

  inputArea.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void submitMessage();
    }
  }, { signal });

  function syncButtonStates() {
    const busy = hasInFlightTurn() || convertingFiles;
    attachBtnHandle.update({ disabled: convertingFiles });
    sendBtnHandle.update({
      disabled: busy,
      label: hasInFlightTurn() ? 'Generating…' : 'Send',
    });
    clearBtnHandle.update({
      disabled: snap.chatMessages.length === 0 || hasInFlightTurn(),
    });
  }

  let threadScope = lifetime(signal);
  let lastRenderedSig = '';

  function renderThread() {
    const sig = threadSignature(snap);
    if (sig === lastRenderedSig) return;
    const firstRender = lastRenderedSig === '';
    const previousTop = firstRender ? draft.scrollTop : threadPanel.scrollTop;
    const followLatest = firstRender
      ? previousTop === undefined
      : threadPanel.scrollHeight - threadPanel.clientHeight - threadPanel.scrollTop <= 24;
    lastRenderedSig = sig;

    threadScope.abort();
    threadScope = lifetime(signal);
    const ts = threadScope.signal;
    clear(threadPanel);

    if (!snap.chatMessages.length) {
      threadPanel.hidden = true;
      return;
    }

    threadPanel.hidden = false;
    const list = el('div', 'eh-stack-sm');
    for (const msg of snap.chatMessages) {
      list.append(renderMessageBubble(msg, ts));
    }
    threadPanel.append(list);
    threadPanel.scrollTop = followLatest ? threadPanel.scrollHeight : previousTop ?? 0;
  }

  function renderMessageBubble(msg: ChatMessageView, ts: AbortSignal): HTMLElement {
    const isUser = msg.role === 'user';
    const card = el('article', isUser ? 'eh-chat-msg is-user' : 'eh-chat-msg is-assistant');
    const meta = el('div', 'eh-spread eh-chat-msg-head');
    const who = el('div', 'eh-row');
    who.append(
      el('strong', undefined, isUser ? 'You' : 'ExamHarness Chatbot'),
      el('span', 'eh-muted', fmtDateTime(msg.createdAt)),
    );
    if (!isUser && msg.status !== 'succeeded') {
      const statusLabel = msg.status === 'running' || msg.status === 'queued'
        ? (msg.activity ? `Generating (${msg.activity})` : 'Generating…')
        : msg.status;
      ui.badge(who, statusLabel, ts, msg.status === 'failed' ? '#ef4444' : undefined);
    }

    const rightMeta = el('div', 'eh-row');
    if (!isUser && (msg.status === 'queued' || msg.status === 'running')) {
      ui.button(rightMeta, 'Cancel', async () => {
        await ui.mutate('cancel-chat-message', { messageId: msg.id }, ts);
      }, ts, { variant: 'ghost', size: 'xs' });
    }
    meta.append(who, rightMeta);
    card.append(meta);

    if (isUser) {
      if (msg.text) {
        card.append(el('div', 'eh-pre-wrap', msg.text));
      }
      if (msg.attachments.length) {
        const attRow = el('div', 'eh-row eh-mt-xs');
        for (const a of msg.attachments) {
          ui.badge(attRow, `${a.name} (${KIND_LABELS[a.kind] ?? a.kind}, ${(a.characters / 1000).toFixed(1)}k chars)`, ts);
        }
        card.append(attRow);
      }
      return card;
    }

    // Assistant message body
    if (msg.status === 'queued' || msg.status === 'running') {
      card.append(
        el('p', 'eh-muted eh-mt-xs', msg.activity
          ? `Working: ${msg.activity}`
          : 'Analysing your data and generating structured subjects, syllabus topics and examination questions…'),
      );
      return card;
    }

    if (msg.status === 'failed' || msg.status === 'interrupted') {
      card.append(el('p', 'eh-text-warn eh-mt-xs', msg.error || msg.text || 'Generation failed.'));
      return card;
    }

    if (msg.text) {
      const mdWrap = el('div', 'eh-mt-xs');
      ui.markdown(mdWrap, msg.text, ts);
      card.append(mdWrap);
    }

    // Generated subjects, documents & exams cards
    if (msg.createdSubjects.length || msg.createdExams.length || msg.importedDocuments.length) {
      const artifacts = el('div', 'eh-stack-xs eh-mt-sm');

      for (const subRef of msg.createdSubjects) {
        const exists = snap.subjects.some(s => s.id === subRef.id);
        const row = el('div', 'eh-subcard eh-spread');
        const info = el('div', 'eh-row');
        info.append(el('strong', undefined, subRef.name));
        ui.badge(info, subRef.action === 'created' ? 'Subject created' : 'Subject updated', ts, '#22c55e');
        info.append(el('span', 'eh-muted', `${subRef.topicCount} syllabus topic${subRef.topicCount === 1 ? '' : 's'}`));
        const btns = el('div', 'eh-row');
        if (exists) {
          ui.button(btns, 'Open Subject', () => ui.navigate({ tab: 'subjects', subjectId: subRef.id }), ts);
          ui.button(btns, 'Exam Library', () => ui.navigate({ tab: 'library', subjectId: subRef.id }), ts, { variant: 'ghost' });
        }
        row.append(info, btns);
        artifacts.append(row);
      }

      if (msg.importedDocuments.length) {
        const docRow = el('div', 'eh-row');
        for (const d of msg.importedDocuments) {
          ui.badge(docRow, `${d.duplicate ? 'Linked existing' : 'Saved document'}: ${d.name}`, ts);
        }
        artifacts.append(docRow);
      }

      for (const exRef of msg.createdExams) {
        const liveExam = snap.exams.find(e => e.id === exRef.id && !e.archived);
        const row = el('div', 'eh-subcard eh-spread');
        const info = el('div', 'eh-row');
        info.append(el('strong', undefined, exRef.title));
        ui.badge(info, `${exRef.questionCount} Q · ${exRef.totalMarks} marks`, ts, '#22c55e');
        info.append(el('span', 'eh-muted', exRef.subjectName));
        const btns = el('div', 'eh-row');
        if (liveExam) {
          ui.button(btns, 'Sit Examination', async () => {
            const started = await ui.mutate<{ state: AppSnapshot; attemptId: string }>('start-attempt', {
              examId: exRef.id,
              mode: 'exam',
            }, ts);
            if (started) ui.navigate({ tab: 'practice', subjectId: exRef.subjectId, attemptId: started.attemptId });
          }, ts, { variant: 'default' });
          ui.button(btns, 'Practice', async () => {
            const started = await ui.mutate<{ state: AppSnapshot; attemptId: string }>('start-attempt', {
              examId: exRef.id,
              mode: 'practice',
            }, ts);
            if (started) ui.navigate({ tab: 'practice', subjectId: exRef.subjectId, attemptId: started.attemptId });
          }, ts);
          ui.button(btns, 'View in Library', () => {
            ui.navigate({ tab: 'library', subjectId: exRef.subjectId, examId: exRef.id });
          }, ts, { variant: 'ghost' });
        }
        row.append(info, btns);
        artifacts.append(row);
      }

      card.append(artifacts);
    }

    if (msg.warnings.length) {
      const details = el('details', 'eh-details eh-mt-xs');
      details.append(el('summary', undefined, `Generation notes (${msg.warnings.length})`));
      const ul = el('ul', 'eh-compact-list');
      for (const w of msg.warnings) ul.append(el('li', 'eh-muted', w));
      details.append(ul);
      card.append(details);
    }

    return card;
  }

  syncButtonStates();
  renderThread();

  return {
    trySyncChatbot(next: AppSnapshot): boolean {
      snap = next;
      modelSelection.sync(next.settings);
      syncButtonStates();
      renderThread();
      return true;
    },
  };
}

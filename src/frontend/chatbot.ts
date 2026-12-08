import type { ButtonProps, WidgetHandle } from '../backend/host.ts';
import type { AppSnapshot, ChatMessageView } from '../core/dto.ts';
import { DOCUMENT_KINDS, type DocumentKind } from '../core/types.ts';
import { randomId } from '../core/ids.ts';
import {
  checkboxRow, clear, el, errMsg, fmtDateTime, lifetime, type UiHelpers,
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

const STARTER_PROMPTS: readonly { label: string; template: string }[] = [
  {
    label: 'Create subject + mock exam from pasted syllabus',
    template: 'Create a new subject and a 6-question mixed mock examination (single-choice, numerical, short-text and extended-text) based on this syllabus data:\n\nSubject: \nExam date: \nTarget grade: A\nTopics & notes:\n- ',
  },
  {
    label: 'Generate exam from pasted lecture notes',
    template: 'Using the data below, create or update the relevant subject topics and generate an 8-question practice examination testing conceptual understanding and problem-solving:\n\n',
  },
  {
    label: 'Build quick revision quiz on specific topics',
    template: 'Generate a focused 5-question revision paper (with step-by-step marking rubrics) based on the following key concepts and formulas:\n\n',
  },
];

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
): { trySyncChatbot(next: AppSnapshot): boolean } {
  let snap = initialSnap;
  let selectedSubjectId: string = snap.subjects.some(s => s.id === ui.route.subjectId)
    ? (ui.route.subjectId ?? '')
    : '';
  const queuedAttachments: QueuedAttachment[] = [];
  let convertingFiles = false;

  // 1. Header & Context Controls
  const headerPanel = el('section', 'eh-panel');
  const headTop = el('div', 'eh-spread');
  const titleWrap = el('div');
  titleWrap.append(
    el('h2', 'eh-h2', 'Chatbot — Generate Subjects & Examinations'),
    el('p', 'eh-muted', 'Type instructions, paste syllabuses, lecture notes or sample questions, or attach files to automatically generate subjects, syllabus topics and ready-to-sit examinations.'),
  );
  const headActions = el('div', 'eh-row');
  const clearBtnHandle: WidgetHandle<ButtonProps> = ui.button(headActions, 'Clear Chat', async () => {
    await ui.mutate('clear-chat-history', {}, signal);
  }, signal, { variant: 'ghost', disabled: snap.chatMessages.length === 0 });
  headTop.append(titleWrap, headActions);

  const controlsBar = el('div', 'eh-spread eh-mt-sm eh-chat-controls');
  const targetWrap = el('label', 'eh-row');
  targetWrap.append(el('span', 'eh-label', 'Target subject:'));
  const subjectSelect = el('select', 'eh-input eh-select-wide');
  subjectSelect.setAttribute('aria-label', 'Target subject context');
  subjectSelect.addEventListener('change', () => {
    selectedSubjectId = subjectSelect.value;
    ui.route.subjectId = selectedSubjectId || null;
  }, { signal });
  targetWrap.append(subjectSelect);

  const includeDocsCheck = checkboxRow(
    controlsBar,
    'Ground on existing subject documents & knowledge graph',
    true,
  );
  controlsBar.prepend(targetWrap);
  headerPanel.append(headTop, controlsBar);
  container.append(headerPanel);

  // 2. Conversation Thread Panel
  const threadPanel = el('section', 'eh-panel eh-chat-thread');
  threadPanel.setAttribute('aria-live', 'polite');
  container.append(threadPanel);

  // 3. Composer Panel (kept mounted across worker progress ticks so typed input is preserved)
  const composerPanel = el('section', 'eh-panel eh-chat-composer eh-stack-sm');
  const inputLabel = el('label', 'eh-field');
  inputLabel.append(el('span', 'eh-label', 'Message & study data (syllabus, notes, topics, equations or instructions)'));
  const inputArea = el('textarea', 'eh-input eh-chat-textarea');
  inputArea.rows = 5;
  inputArea.placeholder = 'e.g. "Here is my Distributed Systems syllabus: Consensus & Raft (35%), Replication (30%), Logical Clocks (20%), Fault Tolerance (15%). Exam date 2027-05-20, target grade First (A). Create this subject and generate a 10-question mock exam with MCQs, numerical and extended written questions."';
  inputLabel.append(inputArea);
  composerPanel.append(inputLabel);

  // File attachment bar
  const attachCard = el('div', 'eh-subcard eh-stack-xs');
  const attachRow = el('div', 'eh-row');
  const kindSelect = el('select', 'eh-input eh-select-inline');
  kindSelect.setAttribute('aria-label', 'Attachment category');
  for (const k of DOCUMENT_KINDS) {
    const opt = el('option', undefined, KIND_LABELS[k] ?? k);
    opt.value = k;
    if (k === 'syllabus') opt.selected = true;
    kindSelect.append(opt);
  }
  const fileInput = el('input');
  fileInput.type = 'file';
  fileInput.multiple = true;
  fileInput.accept = '.pdf,.md,.markdown,.txt,application/pdf,text/plain,text/markdown';
  const convertStatus = el('span', 'eh-muted');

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
        el('span', 'eh-muted', `${KIND_LABELS[att.kind] ?? att.kind} · ${(att.markdown.length / 1000).toFixed(1)}k chars`),
      );
      ui.button(chip, 'Remove', () => {
        queuedAttachments.splice(idx, 1);
        renderQueuedAttachments();
        syncButtonStates();
      }, attachScope.signal, { variant: 'ghost', size: 'xs' });
      attachChipsHost.append(chip);
    });
  };

  ui.button(attachRow, 'Attach File(s)', async () => {
    const files = fileInput.files ? Array.from(fileInput.files) : [];
    if (!files.length) {
      ui.setFlash('Choose one or more PDF, Markdown or plain-text files to attach.', 'error');
      return;
    }
    convertingFiles = true;
    syncButtonStates();
    try {
      for (const file of files) {
        convertStatus.textContent = `Converting ${file.name}…`;
        const converted = await ui.ctx.documents.toMarkdown(file, { signal });
        if (signal.aborted) return;
        if (!converted.markdown.trim()) continue;
        queuedAttachments.push({
          id: randomId(),
          name: converted.name || file.name,
          kind: kindSelect.value as DocumentKind,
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
      if (!signal.aborted) syncButtonStates();
    }
  }, signal, { variant: 'outline' });

  attachRow.prepend(kindSelect, fileInput);
  attachRow.append(convertStatus);
  const saveDocsCheck = checkboxRow(attachCard, 'Save attached files as grounding documents on the subject', true);
  attachCard.prepend(attachRow, attachChipsHost);
  renderQueuedAttachments();
  composerPanel.append(attachCard);

  // Send row
  const sendBar = el('div', 'eh-spread');
  sendBar.append(el('span', 'eh-muted', 'Uses your configured LearnHarness model (may incur provider cost). Press Ctrl/Cmd + Enter to send.'));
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
      subjectId: selectedSubjectId || null,
      includeSubjectDocuments: includeDocsCheck.checked,
      saveAttachmentsAsDocuments: saveDocsCheck.checked,
      attachments: attachmentsPayload,
    }, signal);
    if (res) {
      inputArea.value = '';
      queuedAttachments.splice(0);
      renderQueuedAttachments();
      syncButtonStates();
    }
  };

  const sendBtnHandle: WidgetHandle<ButtonProps> = ui.button(
    sendBtns,
    'Send & Generate',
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

  function syncSubjectDropdown() {
    if (selectedSubjectId && !snap.subjects.some(s => s.id === selectedSubjectId)) {
      selectedSubjectId = '';
    }
    clear(subjectSelect);
    const autoOpt = el('option', undefined, 'Auto — Create new or match existing subject');
    autoOpt.value = '';
    if (!selectedSubjectId) autoOpt.selected = true;
    subjectSelect.append(autoOpt);
    for (const sub of snap.subjects) {
      const opt = el('option', undefined, `${sub.name} (${sub.topics.length} topics)`);
      opt.value = sub.id;
      if (sub.id === selectedSubjectId) opt.selected = true;
      subjectSelect.append(opt);
    }
  }

  function syncButtonStates() {
    const busy = hasInFlightTurn() || convertingFiles;
    sendBtnHandle.update({
      disabled: busy,
      label: hasInFlightTurn() ? 'Generating…' : 'Send & Generate',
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
    lastRenderedSig = sig;

    threadScope.abort();
    threadScope = lifetime(signal);
    const ts = threadScope.signal;
    clear(threadPanel);

    if (!snap.chatMessages.length) {
      const empty = el('div', 'eh-stack-sm eh-chat-empty');
      empty.append(
        el('h3', 'eh-h3', 'Start by providing your syllabus, notes or study data'),
        el('p', 'eh-muted', 'Paste course outlines, lecture notes, topic breakdowns or past questions below — or attach PDF/Markdown/text files — and tell the chatbot what subjects and examinations to build.'),
      );
      const starters = el('div', 'eh-row');
      for (const sp of STARTER_PROMPTS) {
        ui.button(starters, sp.label, () => {
          inputArea.value = sp.template;
          inputArea.focus();
        }, ts, { variant: 'outline' });
      }
      empty.append(starters);
      threadPanel.append(empty);
      return;
    }

    const list = el('div', 'eh-stack-sm');
    for (const msg of snap.chatMessages) {
      list.append(renderMessageBubble(msg, ts));
    }
    threadPanel.append(list);
    threadPanel.scrollTop = threadPanel.scrollHeight;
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
    if (msg.subjectId) {
      const subName = snap.subjects.find(s => s.id === msg.subjectId)?.name;
      if (subName) ui.badge(who, subName, ts);
    }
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

  syncSubjectDropdown();
  syncButtonStates();
  renderThread();

  return {
    trySyncChatbot(next: AppSnapshot): boolean {
      snap = next;
      syncSubjectDropdown();
      syncButtonStates();
      renderThread();
      return true;
    },
  };
}

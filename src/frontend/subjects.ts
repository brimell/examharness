import { mountGraphConnections } from './graph-connections.ts';
import { importKnownTopics } from './known-topics.ts';
import { knowledgeExtractionButton, syllabusCoverageButton } from './knowledge.ts';
import type { AppSnapshot } from '../core/dto.ts';
import { DOCUMENT_KINDS, type GradeBoundary, type Subject, type SyllabusTopic } from '../core/types.ts';
import { randomId } from '../core/ids.ts';
import { mountKnowledgeProgress, progressBar, syllabusProgressSource } from './progress.ts';
import { mountSyllabusCoverage } from './syllabus-coverage.ts';
import {
  bindHandle, el, errMsg, fmtDate, fmtScorePct, labeledInput, labeledSelect, labeledTextarea,
  type UiHelpers,
} from './dom.ts';

const KIND_LABELS: Record<string, string> = {
  'past-paper': 'Past examination paper',
  'mark-scheme': 'Mark scheme',
  'examiner-report': 'Examiner report',
  'lecture-slides': 'Lecture slides',
  'syllabus': 'Course syllabus',
  'revision-notes': 'Revision notes',
  'sample-questions': 'Sample questions',
  'regulations': 'Assessment regulations',
  'other': 'Other document',
};

function openSubjectModal(existing: Subject | null, snap: AppSnapshot, ui: UiHelpers, parentSignal: AbortSignal): void {
  ui.openModal(existing ? `Edit Subject — ${existing.name}` : 'Create Subject', parentSignal, ({ body, footer, signal, setError, close }) => {
    const nameIn = labeledInput(body, 'Subject name', existing?.name ?? '', { placeholder: 'e.g. Computer Systems (COMP2001)' });
    const descIn = labeledTextarea(body, 'Description', existing?.description ?? '', { rows: 2 });
    const row1 = el('div', 'eh-grid-2');
    const dateIn = labeledInput(row1, 'Examination date (YYYY-MM-DD)', existing?.examDate ?? '', { type: 'date' });
    const targetIn = labeledInput(row1, 'Target grade', existing?.targetGrade ?? snap.settings.defaultTargetGrade, { placeholder: 'e.g. First (A) or 70%' });
    body.append(row1);
    const structIn = labeledTextarea(body, 'Assessment structure & regulations', existing?.assessmentStructure ?? '', {
      rows: 2,
      placeholder: 'e.g. 2-hour unseen closed-book paper, Section A compulsory, Section B choose 2 of 3.',
    });

    // Knowledge graph concept picker
    let conceptIds: string[] = [...(existing?.conceptIds ?? [])];
    const kgField = el('div', 'eh-field');
    kgField.append(el('span', 'eh-label', 'Associated LearnHarness knowledge-graph concepts'));
    const kgSlot = el('div', 'eh-row');
    const pickerHandle = bindHandle(
      ui.ctx.ui.mountKnowledgePicker(kgSlot, {
        value: conceptIds,
        onChange(ids) {
          conceptIds = [...ids];
          pickerHandle.update({ value: conceptIds });
        },
      }, { signal }),
      signal,
    );
    kgField.append(kgSlot);
    body.append(kgField);

    // Syllabus topics editor
    const topics: SyllabusTopic[] = existing
      ? structuredClone(existing.topics)
      : [{ id: randomId(), name: '', description: '', weight: 10, conceptIds: [], learningObjectives: [] }];
    const topicsSection = el('div', 'eh-field');
    const topicsHead = el('div', 'eh-spread');
    topicsHead.append(el('span', 'eh-label', 'Syllabus topics, weightings & learning objectives'));
    const topicsList = el('div', 'eh-stack-sm');

    const renderTopicRows = () => {
      while (topicsList.firstChild) topicsList.firstChild.remove();
      topics.forEach((topic, idx) => {
        const box = el('div', 'eh-subcard');
        const top = el('div', 'eh-grid-topic');
        const tName = el('input', 'eh-input');
        tName.placeholder = `Topic ${idx + 1} name`;
        tName.value = topic.name;
        tName.addEventListener('input', () => { topic.name = tName.value; }, { signal });

        const tWeight = el('input', 'eh-input');
        tWeight.type = 'number';
        tWeight.min = '0';
        tWeight.step = '1';
        tWeight.placeholder = 'Weight';
        tWeight.value = String(topic.weight);
        tWeight.addEventListener('input', () => { topic.weight = Number(tWeight.value) || 0; }, { signal });

        const removeWrap = el('div');
        ui.button(removeWrap, 'Remove', () => {
          topics.splice(idx, 1);
          renderTopicRows();
        }, signal, { variant: 'ghost' });

        top.append(tName, tWeight, removeWrap);
        const objArea = el('textarea', 'eh-input eh-mt-xs');
        objArea.rows = 2;
        objArea.placeholder = 'Learning objectives (one per line)';
        objArea.value = topic.learningObjectives.join('\n');
        objArea.addEventListener('input', () => {
          topic.learningObjectives = objArea.value.split('\n').map(s => s.trim()).filter(Boolean);
        }, { signal });

        box.append(top, objArea);
        topicsList.append(box);
      });
    };
    ui.button(topicsHead, 'Add Topic', () => {
      topics.push({ id: randomId(), name: '', description: '', weight: 10, conceptIds: [], learningObjectives: [] });
      renderTopicRows();
    }, signal, { variant: 'outline' });
    renderTopicRows();
    topicsSection.append(topicsHead, topicsList);
    body.append(topicsSection);

    // Grade boundaries editor
    const boundaries: GradeBoundary[] = existing
      ? structuredClone(existing.gradeBoundaries)
      : [
          { grade: 'First (A)', minPercent: 70 },
          { grade: '2:1 (B)', minPercent: 60 },
          { grade: '2:2 (C)', minPercent: 50 },
          { grade: 'Third (D)', minPercent: 40 },
          { grade: 'Fail (F)', minPercent: 0 },
        ];
    const gbField = el('div', 'eh-field');
    const gbHead = el('div', 'eh-spread');
    gbHead.append(el('span', 'eh-label', 'Grade boundaries (minimum %)'));
    const gbList = el('div', 'eh-stack-xs');
    const renderBoundaryRows = () => {
      while (gbList.firstChild) gbList.firstChild.remove();
      boundaries.forEach((b, idx) => {
        const r = el('div', 'eh-grid-boundary');
        const gIn = el('input', 'eh-input');
        gIn.placeholder = 'Grade';
        gIn.value = b.grade;
        gIn.addEventListener('input', () => { b.grade = gIn.value; }, { signal });
        const pIn = el('input', 'eh-input');
        pIn.type = 'number';
        pIn.min = '0';
        pIn.max = '100';
        pIn.value = String(b.minPercent);
        pIn.addEventListener('input', () => { b.minPercent = Number(pIn.value); }, { signal });
        const delSlot = el('div');
        ui.button(delSlot, 'Remove', () => { boundaries.splice(idx, 1); renderBoundaryRows(); }, signal, { variant: 'ghost' });
        r.append(gIn, pIn, delSlot);
        gbList.append(r);
      });
    };
    ui.button(gbHead, 'Add Boundary', () => {
      boundaries.push({ grade: '', minPercent: 0 });
      renderBoundaryRows();
    }, signal, { variant: 'outline' });
    renderBoundaryRows();
    gbField.append(gbHead, gbList);
    body.append(gbField);

    ui.button(footer, existing ? 'Save Changes' : 'Create Subject', async () => {
      setError(null);
      const nonEmptyTopics = topics.filter(t => t.name.trim().length > 0);
      const res = await ui.mutate('save-subject', {
        ...(existing ? { id: existing.id } : {}),
        name: nameIn.value,
        description: descIn.value,
        examDate: dateIn.value || null,
        targetGrade: targetIn.value,
        assessmentStructure: structIn.value,
        conceptIds,
        topics: nonEmptyTopics,
        gradeBoundaries: boundaries.filter(b => b.grade.trim().length > 0),
      }, signal);
      if (res) {
        const created = !existing ? res.subjects.at(-1)?.id : existing.id;
        if (created) ui.navigate({ subjectId: created });
        close();
      }
    }, signal, { variant: 'default' });
  });
}

export function renderSubjects(container: HTMLElement, snap: AppSnapshot, ui: UiHelpers, signal: AbortSignal): void {
  const topBar = el('div', 'eh-spread eh-toolbar');
  const subject = snap.subjects.find(s => s.id === ui.route.subjectId);
  const navigation = el('div');
  if (subject) {
    ui.button(navigation, '← All Subjects', () => ui.navigate({ subjectId: null }), signal, { variant: 'ghost' });
  } else {
    navigation.append(el('h2', 'eh-h2', `Subjects (${snap.subjects.length})`));
  }
  const actions = el('div', 'eh-row');
  ui.button(actions, 'New Subject', () => openSubjectModal(null, snap, ui, signal), signal, { variant: 'default' });
  ui.button(actions, 'Generate via Chatbot', () => ui.navigate({ tab: 'chatbot', subjectId: ui.route.subjectId }), signal, { variant: 'outline' });
  topBar.append(navigation, actions);
  container.append(topBar);

  if (!snap.subjects.length) {
    const empty = el('div', 'eh-panel eh-empty');
    empty.append(
      el('h3', 'eh-h3', 'No subjects configured'),
      el('p', 'eh-muted', 'Create your first subject manually, or paste your syllabus and lecture notes into the Chatbot to generate subjects and mock examinations automatically.'),
    );
    container.append(empty);
    return;
  }

  const syllabusProgress = syllabusProgressSource(ui, signal);
  if (!subject) {
    container.append(el('p', 'eh-muted', 'Select a subject to view its syllabus, documents and examination history.'));
    const list = el('div', 'eh-stack');
    for (const item of snap.subjects) {
      const summary = el('section', 'eh-panel');
      const heading = el('div', 'eh-spread');
      const title = el('h3', 'eh-h3');
      const link = el('button', 'eh-link-btn', item.name);
      link.title = `View the syllabus, documents and examination history for ${item.name}.`;
      link.type = 'button';
      link.addEventListener('click', () => ui.navigate({ subjectId: item.id }), { signal });
      title.append(link);
      heading.append(title);
      syllabusCoverageButton(heading, ui, signal, item);
      ui.button(heading, 'View Subject', () => ui.navigate({ subjectId: item.id }), signal, { variant: 'outline' });
      summary.append(heading);
      if (item.description) summary.append(el('p', 'eh-muted', item.description));
      const metadata = el('dl', 'eh-meta-strip');
      const analytics = snap.analytics[item.id];
      const exams = snap.exams.filter(e => e.subjectId === item.id && !e.archived).length;
      const documents = snap.documents.filter(d => d.subjectId === item.id).length;
      for (const [label, value] of [
        ['Examination Date', item.examDate || 'Not set'],
        ['Target Grade', item.targetGrade || 'Not set'],
        ['Assessment Coverage', `${analytics?.coverage.covered ?? 0}/${item.topics.length} topics assessed`],
        ['Resources', `${exams} examinations · ${documents} documents`],
      ]) {
        const entry = el('div');
        entry.append(el('dt', undefined, label), el('dd', undefined, value));
        metadata.append(entry);
      }
      summary.append(metadata);
      const progress = el('div', 'eh-grid-2');
      mountKnowledgeProgress(progress, syllabusProgress, item.id);
      progressBar(progress, 'Assessment coverage', analytics?.coverage.covered ?? 0, item.topics.length, `${analytics?.coverage.covered ?? 0}/${item.topics.length} topics assessed`);
      summary.append(progress);
      list.append(summary);
    }
    container.append(list);
    return;
  }
  const an = snap.analytics[subject.id];

  // Subject header summary card
  const headerPanel = el('section', 'eh-panel');
  const headRow = el('div', 'eh-spread');
  const titleBlock = el('div');
  titleBlock.append(
    el('h2', 'eh-h2', subject.name),
    subject.description ? el('p', 'eh-muted', subject.description) : el('span'),
  );
  const headActions = el('div', 'eh-row');
  syllabusCoverageButton(headActions, ui, signal, subject);
  ui.button(headActions, 'Edit Subject & Syllabus', () => openSubjectModal(subject, snap, ui, signal), signal);
  ui.button(headActions, 'Exam Library', () => ui.navigate({ tab: 'library', subjectId: subject.id }), signal);
  ui.button(headActions, 'Delete', () => {
    ui.openModal(`Delete ${subject.name}?`, signal, ({ body, footer, signal: ms, close }) => {
      body.append(el('p', undefined, `Deleting "${subject.name}" permanently removes its syllabus, imported documents, examinations and historical attempt records.`));
      ui.button(footer, 'Delete Subject', async () => {
        const res = await ui.mutate('delete-subject', { id: subject.id }, ms);
        if (res) {
          ui.navigate({ subjectId: null });
          close();
        }
      }, ms, { variant: 'destructive' });
    });
  }, signal, { variant: 'ghost' });
  headRow.append(titleBlock, headActions);
  headerPanel.append(headRow);

  const metaStrip = el('dl', 'eh-meta-strip');
  const addMeta = (dt: string, dd: string) => {
    const item = el('div');
    item.append(el('dt', undefined, dt), el('dd', undefined, dd));
    metaStrip.append(item);
  };
  addMeta('Examination Date', subject.examDate ? `${subject.examDate}${an?.daysToExam !== null && an?.daysToExam !== undefined ? ` (${an.daysToExam} days)` : ''}` : 'Not set');
  addMeta('Target Grade', subject.targetGrade || 'Not set');
  addMeta('Grade Boundaries', subject.gradeBoundaries.map(b => `${b.grade} ≥${b.minPercent}%`).join(', ') || 'None');
  addMeta('Assessment Structure', subject.assessmentStructure || 'Not specified');
  headerPanel.append(metaStrip);
  const progress = el('div', 'eh-grid-2');
  mountKnowledgeProgress(progress, syllabusProgress, subject.id);
  progressBar(progress, 'Assessment coverage', an?.coverage.covered ?? 0, subject.topics.length, `${an?.coverage.covered ?? 0}/${subject.topics.length} topics assessed`);
  headerPanel.append(progress);
  container.append(headerPanel);

  // Stack full content sections so each has room on small screens.
  const grid = el('div', 'eh-two-col');

  // Syllabus topics and knowledge graph concepts.
  const leftStack = el('div', 'eh-stack');

  const syllabusPanel = el('section', 'eh-panel');
  const sylHead = el('div', 'eh-spread eh-panel-head');
  sylHead.append(el('h3', 'eh-h3', `Syllabus Topics (${subject.topics.length})`));
  ui.button(sylHead, 'Edit Topics', () => openSubjectModal(subject, snap, ui, signal), signal, { variant: 'ghost' });
  syllabusPanel.append(sylHead);

  if (!subject.topics.length) {
    syllabusPanel.append(el('p', 'eh-muted', 'No syllabus topics defined yet. Add topics and weightings to track syllabus coverage and topic mastery.'));
  } else {
    const graphActions = el('div', 'eh-row');
    ui.button(graphActions, 'Add already known concepts to the graph', async () => {
      ui.setFlash('Adding already known concepts to the knowledge graph…');
      try {
        await importKnownTopics(subject, subject.topics, ui.ctx.signal, topic => ui.ctx.call<{ markdown: string }>('prepare-known-topic', { subjectId: subject.id, topicId: topic.id }), message => {
          if (!signal.aborted) ui.setFlash(message);
        }, async topicIds => {
          const linked = await ui.mutate('link-known-topic-concepts', { subjectId: subject.id, topicIds }, ui.ctx.signal);
          if (!linked) throw new Error('Concepts were imported, but their subject links could not be saved. Please retry.');
        });
        if (!signal.aborted) ui.setFlash('Already known concepts added and linked to the subject.');
      } catch (error) {
        if (!signal.aborted) ui.setFlash(errMsg(error), 'error');
      }
    }, signal, { disabled: !subject.topics.some(topic => topic.alreadyKnown), title: 'Add concepts from all topics marked Already known to the knowledge graph.' });
    syllabusPanel.append(graphActions);
    const totalW = subject.topics.reduce((n, t) => n + Math.max(0, t.weight), 0);
    const tbl = el('table', 'eh-table');
    const thead = el('thead');
    const tr = el('tr');
    for (const h of ['Topic', 'Weight', 'Learning Objectives', 'Assessed']) tr.append(el('th', undefined, h));
    const knownHeader = el('th');
    knownHeader.append(el('div', undefined, 'Already known'));
    const selectAllLabel = el('label', 'eh-row');
    const selectAll = el('input');
    selectAll.type = 'checkbox';
    selectAll.setAttribute('aria-label', 'Mark all syllabus topics as already known');
    const knownCount = subject.topics.filter(topic => topic.alreadyKnown === true).length;
    const resetSelectAll = () => {
      selectAll.checked = knownCount === subject.topics.length;
      selectAll.indeterminate = knownCount > 0 && knownCount < subject.topics.length;
    };
    resetSelectAll();
    selectAllLabel.append(selectAll, el('span', undefined, 'Select all'));
    knownHeader.append(selectAllLabel);
    tr.append(knownHeader);
    const topicCheckboxes: HTMLInputElement[] = [];
    const saveKnown = async (topics: Subject['topics']) => {
      for (const checkbox of [selectAll, ...topicCheckboxes]) checkbox.disabled = true;
      const saved = await ui.mutate('save-subject', { ...subject, topics }, signal);
      if (!saved && !signal.aborted) {
        resetSelectAll();
        topicCheckboxes.forEach((checkbox, index) => {
          checkbox.checked = subject.topics[index]!.alreadyKnown === true;
        });
        for (const checkbox of [selectAll, ...topicCheckboxes]) checkbox.disabled = false;
      }
    };
    selectAll.addEventListener('change', async () => {
      const alreadyKnown = selectAll.checked;
      for (const checkbox of topicCheckboxes) checkbox.checked = alreadyKnown;
      await saveKnown(subject.topics.map(topic => ({ ...topic, alreadyKnown })));
    }, { signal });
    thead.append(tr);
    const tbody = el('tbody');
    for (const topic of subject.topics) {
      const ti = an?.topics.find(x => x.topicId === topic.id);
      const row = el('tr');
      const share = totalW > 0 ? `${Math.round((topic.weight / totalW) * 100)}%` : '—';
      row.append(
        el('td', undefined, topic.name),
        el('td', undefined, share),
        el('td', 'eh-muted', topic.learningObjectives.join('; ') || topic.description || '—'),
        el('td', undefined, ti?.covered ? `${ti.mastery.count} q` : 'Not yet'),
      );
      const knownCell = el('td');
      const known = el('input');
      known.type = 'checkbox';
      known.checked = topic.alreadyKnown === true;
      known.setAttribute('aria-label', `Already know ${topic.name}`);
      known.title = 'Override knowledge coverage for this topic and all its objectives. Untick to use knowledge evidence again.';
      topicCheckboxes.push(known);
      known.addEventListener('change', async () => {
        await saveKnown(subject.topics.map(item => item.id === topic.id ? { ...item, alreadyKnown: known.checked } : item));
      }, { signal });
      knownCell.append(known);
      row.append(knownCell);
      tbody.append(row);
    }
    tbl.append(thead, tbody);
    syllabusPanel.append(tbl);
  }
  leftStack.append(syllabusPanel);

  // Associated Knowledge Graph Concepts
  const kgPanel = el('section', 'eh-panel');
  const kgHead = el('div', 'eh-spread eh-panel-head');
  kgHead.append(el('h3', 'eh-h3', `Associated Knowledge-Graph Concepts (${subject.conceptIds.length})`));
  const pickerWrap = el('div');
  const quickPicker = bindHandle(
    ui.ctx.ui.mountKnowledgePicker(pickerWrap, {
      value: subject.conceptIds,
      async onChange(ids) {
        quickPicker.update({ value: ids });
        await ui.mutate('save-subject', {
          id: subject.id,
          name: subject.name,
          description: subject.description,
          examDate: subject.examDate,
          targetGrade: subject.targetGrade,
          assessmentStructure: subject.assessmentStructure,
          topics: subject.topics,
          gradeBoundaries: subject.gradeBoundaries,
          conceptIds: [...ids],
        }, signal);
      },
    }, { signal }),
    signal,
  );
  const kgActions = el('div', 'eh-row');
  knowledgeExtractionButton(kgActions, ui, signal, subject);
  kgActions.append(pickerWrap);
  kgHead.append(kgActions);
  kgPanel.append(kgHead);
  mountGraphConnections(kgPanel, ui, signal);

  const conceptMap = new Map(snap.graph.concepts.map(c => [c.id, c]));
  if (!subject.conceptIds.length) {
    kgPanel.append(el('p', 'eh-muted', 'The chatbot automatically links relevant concepts from your LearnHarness knowledge graph when creating or updating a subject. Ask it to link concepts for this subject, or use the picker to adjust links.'));
  } else {
    const list = el('div', 'eh-stack-sm');
    for (const cid of subject.conceptIds) {
      const node = conceptMap.get(cid);
      const row = el('div', 'eh-list-row');
      const top = el('div', 'eh-spread');
      top.append(el('strong', undefined, node?.name ?? cid));
      if (node?.sessionIds.length) {
        const btnWrap = el('div');
        ui.button(btnWrap, 'Open Teaching Session', () => ui.ctx.app.openSession(node.sessionIds[0]!), signal, { variant: 'ghost' });
        top.append(btnWrap);
      }
      row.append(top);
      if (node?.statement) row.append(el('div', 'eh-muted', node.statement));
      list.append(row);
    }
    kgPanel.append(list);
  }
  leftStack.append(kgPanel);
  grid.append(leftStack);

  // Document ingestion and historical attempts.
  const rightStack = el('div', 'eh-stack');

  const docPanel = el('section', 'eh-panel');
  docPanel.append(
    el('h3', 'eh-h3', 'Documents & Past-Paper Ingestion'),
    el('p', 'eh-muted', 'Import PDF, Markdown or plain-text past papers, mark schemes, lecture notes and syllabuses using LearnHarness’s local converter.'),
  );

  const uploadForm = el('div', 'eh-subcard eh-stack-sm');
  const kindSel = labeledSelect(
    uploadForm,
    'Document category',
    DOCUMENT_KINDS.map(k => ({ value: k, label: KIND_LABELS[k] ?? k })),
    'past-paper',
  );
  const fileRow = el('div', 'eh-row');
  const fileInput = el('input');
  fileInput.type = 'file';
  fileInput.accept = '.pdf,.md,.markdown,.txt,application/pdf,text/plain,text/markdown';
  const uploadStatus = el('span', 'eh-muted');

  ui.button(fileRow, 'Import File', async () => {
    const file = fileInput.files?.[0];
    if (!file) {
      ui.setFlash('Select a PDF, Markdown or UTF-8 text file first.', 'error');
      return;
    }
    uploadStatus.textContent = `Converting ${file.name}…`;
    try {
      const converted = await ui.ctx.documents.toMarkdown(file, { signal });
      if (signal.aborted) return;
      const res = await ui.mutate<{ state: AppSnapshot; duplicate: boolean }>('import-document', {
        subjectId: subject.id,
        name: converted.name || file.name,
        kind: kindSel.value,
        markdown: converted.markdown,
        notices: converted.notices,
      }, signal);
      fileInput.value = '';
      uploadStatus.textContent = '';
      if (res?.duplicate) {
        ui.setFlash(`"${file.name}" matches an existing document in this subject (not duplicated).`, 'info');
      } else if (res) {
        const noticeText = converted.notices.length ? ` (${converted.notices.join('; ')})` : '';
        ui.setFlash(`Imported "${file.name}"${noticeText}.`, 'info');
      }
    } catch (err) {
      uploadStatus.textContent = '';
      if (!signal.aborted) ui.setFlash(errMsg(err), 'error');
    }
  }, signal, { variant: 'default' });
  fileRow.prepend(fileInput);
  fileRow.append(uploadStatus);
  uploadForm.append(fileRow);
  docPanel.append(uploadForm);

  const subjectDocs = snap.documents.filter(d => d.subjectId === subject.id);
  if (!subjectDocs.length) {
    docPanel.append(el('p', 'eh-muted eh-mt-sm', 'No documents imported for this subject yet.'));
  } else {
    const docList = el('div', 'eh-stack-sm eh-mt-sm');
    const markSchemes = subjectDocs.filter(d => d.kind === 'mark-scheme');
    for (const doc of subjectDocs) {
      const item = el('div', 'eh-list-row');
      const top = el('div', 'eh-spread');
      const left = el('div');
      left.append(
        el('strong', undefined, doc.name),
        el('div', 'eh-muted', `${KIND_LABELS[doc.kind] ?? doc.kind} · ${(doc.characters / 1000).toFixed(1)}k chars · ${fmtDate(doc.importedAt)}`),
      );
      if (doc.notices.length) {
        left.append(el('div', 'eh-muted', `Notices: ${doc.notices.join('; ')}`));
      }
      const btns = el('div', 'eh-row');
      ui.button(btns, 'Preview', async () => {
        try {
          const loaded = await ui.ctx.call<{ id: string; markdown: string }>('read-document', { id: doc.id });
          if (signal.aborted) return;
          ui.openModal(doc.name, signal, ({ body, signal: ms }) => {
            const box = el('div', 'eh-doc-preview');
            ui.markdown(box, loaded.markdown.slice(0, 40_000), ms);
            body.append(box);
          });
        } catch (err) {
          ui.setFlash(errMsg(err), 'error');
        }
      }, signal, { variant: 'ghost' });

      if (doc.kind === 'past-paper' || doc.kind === 'sample-questions') {
        ui.button(btns, 'Extract Exam', () => {
          ui.openModal(`Extract Examination — ${doc.name}`, signal, ({ body, footer, signal: ms, close }) => {
            body.append(el('p', 'eh-muted', 'Structured model extraction parses questions, sections, marks and options without inventing missing material. You will review and edit the extracted draft before saving.'));
            const msOptions = [{ value: '', label: 'None (questions only — set answers in review)' }, ...markSchemes.map(m => ({ value: m.id, label: m.name }))];
            const msSelect = labeledSelect(body, 'Corresponding mark scheme (optional)', msOptions, markSchemes[0]?.id ?? '');
            ui.button(footer, 'Start Extraction', async () => {
              const started = await ui.mutate<{ state: AppSnapshot; jobId: string }>('start-paper-extraction', {
                subjectId: subject.id,
                paperDocumentId: doc.id,
                markSchemeDocumentId: msSelect.value || null,
              }, ms);
              if (started) {
                close();
                ui.navigate({ tab: 'library', subjectId: subject.id, jobId: started.jobId });
              }
            }, ms, { variant: 'default' });
          });
        }, signal);
      }

      ui.button(btns, 'Delete', async () => {
        await ui.mutate('delete-document', { id: doc.id }, signal);
      }, signal, { variant: 'ghost' });

      top.append(left, btns);
      item.append(top);
      docList.append(item);
    }
    docPanel.append(docList);
  }
  rightStack.append(docPanel);

  // Subject historical attempts
  const histPanel = el('section', 'eh-panel');
  histPanel.append(el('h3', 'eh-h3', 'Historical Attempts in This Subject'));
  const subjectAttempts = snap.attempts
    .filter(a => a.subjectId === subject.id && a.status !== 'in-progress')
    .sort((a, b) => (b.submittedAt ?? 0) - (a.submittedAt ?? 0));
  if (!subjectAttempts.length) {
    histPanel.append(el('p', 'eh-muted', 'No completed attempts for this subject yet.'));
  } else {
    const list = el('div', 'eh-stack-xs');
    for (const a of subjectAttempts.slice(0, 6)) {
      const sum = snap.attemptSummaries[a.id];
      const r = el('div', 'eh-spread eh-list-row');
      r.append(
        el('span', undefined, `${a.exam.title} (${a.mode})`),
        el('span', 'eh-muted', `${fmtScorePct(sum?.percent)} · ${sum?.grade ?? '—'} · ${fmtDate(a.submittedAt)}`),
      );
      ui.button(r, 'Results', () => ui.navigate({ tab: 'results', subjectId: subject.id, attemptId: a.id }), signal, { variant: 'ghost' });
      list.append(r);
    }
    histPanel.append(list);
  }
  rightStack.append(histPanel);

  grid.append(rightStack);
  container.append(grid);
  mountSyllabusCoverage(container, ui, signal, subject);
}

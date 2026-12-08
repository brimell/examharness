import { knowledgeExtractionButton, syllabusCoverageButton } from './knowledge.ts';
import type { AppSnapshot } from '../core/dto.ts';
import { mountKnowledgeProgress, progressBar, syllabusProgressSource } from './progress.ts';
import { el, fmtDate, fmtDateTime, fmtPct, fmtScorePct, type UiHelpers } from './dom.ts';

export function renderOverview(container: HTMLElement, snap: AppSnapshot, ui: UiHelpers, signal: AbortSignal): void {
  if (!snap.subjects.length) {
    const empty = el('section', 'eh-panel eh-empty');
    empty.append(
      el('h2', 'eh-h2', 'Examination Preparation'),
      el('p', 'eh-muted', 'Create a subject representing a university module, school subject or professional qualification, link your LearnHarness knowledge-graph concepts and documents, or paste your syllabus/notes into the Chatbot to generate subjects and mock examinations automatically.'),
    );
    const actions = el('div', 'eh-row');
    ui.button(actions, 'Generate with Chatbot', () => ui.navigate({ tab: 'chatbot' }), signal, { variant: 'default' });
    ui.button(actions, 'Create Subject', () => ui.navigate({ tab: 'subjects' }), signal);
    ui.button(actions, 'Load Computer Systems Example', async () => {
      await ui.mutate('load-example-fixtures', {}, signal);
    }, signal);
    ui.button(actions, 'Import Backup JSON', () => ui.navigate({ tab: 'settings' }), signal, { variant: 'ghost' });
    empty.append(actions);
    container.append(empty);
    return;
  }

  // Active attempts banner
  const activeAttempts = snap.attempts.filter(a => a.status === 'in-progress');
  if (activeAttempts.length) {
    const banner = el('section', 'eh-banner');
    for (const att of activeAttempts) {
      const row = el('div', 'eh-spread');
      const left = el('div');
      left.append(
        el('strong', undefined, `In-progress ${att.mode === 'exam' ? 'Examination' : att.mode === 'targeted' ? 'Targeted Revision' : 'Practice'}: ${att.exam.title}`),
        el('span', 'eh-muted eh-inline-gap', `Started ${fmtDateTime(att.startedAt)}`),
      );
      const right = el('div', 'eh-row');
      ui.button(right, 'Resume', () => ui.navigate({ tab: 'practice', attemptId: att.id, subjectId: att.subjectId }), signal, { variant: 'default' });
      row.append(left, right);
      banner.append(row);
    }
    container.append(banner);
  }

  // Active or review-ready background jobs
  const notableJobs = snap.jobs.filter(j => ['queued', 'running', 'succeeded'].includes(j.status));
  if (notableJobs.length) {
    const jobsBox = el('section', 'eh-panel');
    jobsBox.append(el('h3', 'eh-h3', 'Background Generation & Import Tasks'));
    for (const j of notableJobs) {
      const subName = snap.subjects.find(s => s.id === j.subjectId)?.name ?? 'Subject';
      const row = el('div', 'eh-spread eh-list-row');
      const desc = `${j.kind === 'extract-paper' ? 'Past-paper extraction' : 'AI exam generation'} · ${subName}`;
      const info = el('div', 'eh-row');
      info.append(el('span', undefined, desc));
      ui.badge(info, j.status === 'succeeded' ? 'Ready for review' : j.status, signal, j.status === 'succeeded' ? '#22c55e' : undefined);
      const actions = el('div', 'eh-row');
      if (j.status === 'succeeded') {
        ui.button(actions, 'Review Draft', () => ui.navigate({ tab: 'library', subjectId: j.subjectId, jobId: j.id }), signal, { variant: 'default' });
      } else {
        ui.button(actions, 'Cancel', async () => { await ui.mutate('cancel-job', { jobId: j.id }, signal); }, signal, { variant: 'ghost' });
      }
      row.append(info, actions);
      jobsBox.append(row);
    }
    container.append(jobsBox);
  }

  // Top KPI strip across subjects
  const allMarked = snap.attempts
    .filter(a => a.status === 'marked')
    .sort((a, b) => (b.submittedAt ?? 0) - (a.submittedAt ?? 0));
  const recentFive = allMarked.slice(0, 5);
  const recentMeanPct = recentFive.length
    ? recentFive.reduce((n, a) => n + (snap.attemptSummaries[a.id]?.percent ?? 0), 0) / recentFive.length
    : null;
  const totalTopics = snap.subjects.reduce((n, s) => n + s.topics.length, 0);
  const coveredTopics = snap.subjects.reduce((n, s) => n + (snap.analytics[s.id]?.coverage.covered ?? 0), 0);
  const syllabusProgress = syllabusProgressSource(ui, signal);

  const upcoming = snap.subjects
    .filter(s => s.examDate !== null)
    .map(s => ({ subject: s, days: snap.analytics[s.id]?.daysToExam ?? null }))
    .sort((a, b) => (a.days ?? 9999) - (b.days ?? 9999));

  const kpis = el('section', 'eh-kpi-grid');
  const addKpi = (label: string, value: string, detail: string) => {
    const cell = el('div', 'eh-kpi');
    cell.append(el('div', 'eh-kpi-label', label), el('div', 'eh-kpi-value', value), el('div', 'eh-muted', detail));
    kpis.append(cell);
  };
  addKpi(
    'Upcoming Examination',
    upcoming[0] ? upcoming[0].subject.name : 'No dates set',
    upcoming[0]
      ? `${upcoming[0].subject.examDate} (${upcoming[0].days !== null ? (upcoming[0].days >= 0 ? `${upcoming[0].days}d remaining` : `${Math.abs(upcoming[0].days)}d ago`) : ''})`
      : 'Set exam dates in Subjects',
  );
  addKpi(
    'Recent Performance',
    fmtScorePct(recentMeanPct),
    recentFive.length ? `Mean of last ${recentFive.length} marked attempt${recentFive.length === 1 ? '' : 's'}` : 'No marked attempts yet',
  );
  addKpi(
    'Assessment Coverage',
    totalTopics ? `${coveredTopics} / ${totalTopics} topics` : '0 topics',
    totalTopics ? `${Math.round((coveredTopics / totalTopics) * 100)}% of syllabus topics assessed` : 'Define topics in Subjects',
  );
  addKpi(
    'Examination Library',
    `${snap.exams.filter(e => !e.archived).length} paper${snap.exams.filter(e => !e.archived).length === 1 ? '' : 's'}`,
    `${snap.subjects.length} subject${snap.subjects.length === 1 ? '' : 's'} · ${snap.documents.length} source document${snap.documents.length === 1 ? '' : 's'}`,
  );
  container.append(kpis);
  const coveragePanel = el('section', 'eh-panel');
  coveragePanel.append(el('h3', 'eh-h3', 'Syllabus progress'));
  const coverageGrid = el('div', 'eh-grid-2');
  mountKnowledgeProgress(coverageGrid, syllabusProgress);
  progressBar(coverageGrid, 'Assessment coverage — all subjects', coveredTopics, totalTopics, `${coveredTopics}/${totalTopics} topics assessed with marked questions`);
  coveragePanel.append(coverageGrid);
  container.append(coveragePanel);

  // Two-column main grid: Subjects & Target Grades / Recommended Next Assessment + Weakest Topics
  const twoCol = el('div', 'eh-two-col');

  // Left: Subjects, Target Grades, Coverage & Upcoming Dates
  const subPanel = el('section', 'eh-panel');
  const subHead = el('div', 'eh-spread eh-panel-head');
  subHead.append(el('h3', 'eh-h3', 'Subjects, Target Grades & Coverage'));
  const subHeadBtns = el('div', 'eh-row');
  syllabusCoverageButton(subHeadBtns, ui, signal);
  knowledgeExtractionButton(subHeadBtns, ui, signal);
  ui.button(subHeadBtns, 'Generate with Chatbot', () => ui.navigate({ tab: 'chatbot' }), signal, { variant: 'outline' });
  ui.button(subHeadBtns, 'Manage Subjects', () => ui.navigate({ tab: 'subjects' }), signal, { variant: 'ghost' });
  subHead.append(subHeadBtns);
  subPanel.append(subHead);

  const subTable = el('table', 'eh-table');
  const subThead = el('thead');
  const htr = el('tr');
  for (const h of ['Subject', 'Exam Date', 'Target', 'Syllabus progress', 'Latest', 'Readiness', '']) {
    htr.append(el('th', undefined, h));
  }
  subThead.append(htr);
  const subTbody = el('tbody');
  for (const s of snap.subjects) {
    const an = snap.analytics[s.id];
    const tr = el('tr');
    const nameTd = el('td');
    const link = el('button', 'eh-link-btn', s.name);
    link.title = `View the syllabus, documents and examination history for ${s.name}.`;
    link.type = 'button';
    link.addEventListener('click', () => ui.navigate({ tab: 'subjects', subjectId: s.id }), { signal });
    nameTd.append(link);

    const dateText = s.examDate
      ? `${s.examDate}${an?.daysToExam !== null && an?.daysToExam !== undefined ? ` (${an.daysToExam}d)` : ''}`
      : '—';
    const latestPct = an?.targetGap?.latestPercent ?? (an?.attempts.filter(a => a.complete).at(-1)?.percent ?? null);
    const readinessText = an?.readiness.status === 'estimated' ? fmtPct(an.readiness.value) : 'Insufficient data';

    const actTd = el('td', 'eh-td-actions');
    const subjectExams = snap.exams.filter(e => e.subjectId === s.id && !e.archived);
    if (subjectExams.length) {
      ui.button(actTd, 'Practice', () => ui.navigate({ tab: 'practice', subjectId: s.id, examId: subjectExams[0]?.id ?? null }), signal);
    } else {
      ui.button(actTd, 'Add Exam', () => ui.navigate({ tab: 'library', subjectId: s.id }), signal);
    }

    const coverageTd = el('td');
    mountKnowledgeProgress(coverageTd, syllabusProgress, s.id);
    progressBar(coverageTd, 'Assessment coverage', an?.coverage.covered ?? 0, s.topics.length, `${an?.coverage.covered ?? 0}/${s.topics.length} topics assessed`);
    tr.append(
      nameTd,
      el('td', undefined, dateText),
      el('td', undefined, s.targetGrade || '—'),
      coverageTd,
      el('td', undefined, fmtScorePct(latestPct)),
      el('td', 'eh-muted', readinessText),
      actTd,
    );
    subTbody.append(tr);
  }
  subTable.append(subThead, subTbody);
  subPanel.append(subTable);
  twoCol.append(subPanel);

  // Right: Recommended Next Assessment & Weakest Topics
  const rightCol = el('div', 'eh-stack');

  const recPanel = el('section', 'eh-panel');
  recPanel.append(el('h3', 'eh-h3', 'Recommended Next Assessment'));
  const primarySubject = upcoming[0]?.subject ?? snap.subjects[0]!;
  const primaryAn = snap.analytics[primarySubject.id];
  const primaryExams = snap.exams.filter(e => e.subjectId === primarySubject.id && !e.archived);
  const topPriority = primaryAn?.priorities[0];

  if (!primaryExams.length) {
    recPanel.append(
      el('p', undefined, `${primarySubject.name} has no examination papers yet. Generate a syllabus-grounded mock paper via the Chatbot or Exam Library, or import a past paper to establish baseline evidence.`),
    );
    const row = el('div', 'eh-row');
    ui.button(row, 'Generate via Chatbot', () => ui.navigate({ tab: 'chatbot', subjectId: primarySubject.id }), signal, { variant: 'default' });
    ui.button(row, 'Open Exam Library', () => ui.navigate({ tab: 'library', subjectId: primarySubject.id }), signal);
    recPanel.append(row);
  } else if (!primaryAn?.attempts.some(a => a.complete)) {
    const firstExam = primaryExams[0]!;
    recPanel.append(
      el('p', undefined, `Sit an initial baseline examination in ${primarySubject.name}: "${firstExam.latestVersion.title}".`),
    );
    const row = el('div', 'eh-row');
    ui.button(row, 'Sit Mock Examination', async () => {
      const res = await ui.mutate<{ state: AppSnapshot; attemptId: string }>('start-attempt', { examId: firstExam.id, mode: 'exam' }, signal);
      if (res) ui.navigate({ tab: 'practice', subjectId: primarySubject.id, attemptId: res.attemptId });
    }, signal, { variant: 'default' });
    ui.button(row, 'Start in Practice Mode', async () => {
      const res = await ui.mutate<{ state: AppSnapshot; attemptId: string }>('start-attempt', { examId: firstExam.id, mode: 'practice' }, signal);
      if (res) ui.navigate({ tab: 'practice', subjectId: primarySubject.id, attemptId: res.attemptId });
    }, signal);
    recPanel.append(row);
  } else {
    recPanel.append(
      el('p', undefined, topPriority
        ? `Focus on "${topPriority.name}" in ${primarySubject.name} (${topPriority.reasons.join(' · ')}).`
        : `Continue reassessment in ${primarySubject.name} to narrow mastery confidence intervals.`),
    );
    const row = el('div', 'eh-row');
    ui.button(row, 'Start Targeted Revision', async () => {
      const created = await ui.mutate<{ state: AppSnapshot; examId: string }>('create-targeted-exam', { subjectId: primarySubject.id, questionCount: 8 }, signal);
      if (created) {
        const started = await ui.mutate<{ state: AppSnapshot; attemptId: string }>('start-attempt', { examId: created.examId, mode: 'targeted' }, signal);
        if (started) ui.navigate({ tab: 'practice', subjectId: primarySubject.id, attemptId: started.attemptId });
      }
    }, signal, { variant: 'default' });
    ui.button(row, 'View Analytics', () => ui.navigate({ tab: 'analytics', subjectId: primarySubject.id }), signal);
    recPanel.append(row);
  }
  rightCol.append(recPanel);

  // Weakest topics & priorities across subjects
  const weakPanel = el('section', 'eh-panel');
  weakPanel.append(el('h3', 'eh-h3', 'Highest-Priority Revision Topics'));
  const combinedPriorities = snap.subjects.flatMap(s =>
    (snap.analytics[s.id]?.priorities ?? []).slice(0, 3).map(p => ({ subject: s, priority: p })),
  ).sort((a, b) => b.priority.score - a.priority.score).slice(0, 6);

  if (!combinedPriorities.length) {
    weakPanel.append(el('p', 'eh-muted', 'Add syllabus topics or complete an examination to compute evidence-weighted revision priorities.'));
  } else {
    const list = el('div', 'eh-stack-sm');
    for (const { subject, priority } of combinedPriorities) {
      const item = el('div', 'eh-list-row');
      const top = el('div', 'eh-spread');
      top.append(el('strong', undefined, priority.name), el('span', 'eh-muted', subject.name));
      item.append(top, el('div', 'eh-muted', priority.reasons.join(' · ')));
      list.append(item);
    }
    weakPanel.append(list);
  }
  rightCol.append(weakPanel);
  twoCol.append(rightCol);
  container.append(twoCol);

  // Recent Examination Attempts table
  const attPanel = el('section', 'eh-panel');
  const attHead = el('div', 'eh-spread eh-panel-head');
  attHead.append(el('h3', 'eh-h3', 'Recent Examination Attempts'));
  if (snap.attempts.length) {
    ui.button(attHead, 'All Results', () => ui.navigate({ tab: 'results' }), signal, { variant: 'ghost' });
  }
  attPanel.append(attHead);

  const completedAttempts = [...snap.attempts]
    .filter(a => a.status !== 'in-progress')
    .sort((a, b) => (b.submittedAt ?? b.startedAt) - (a.submittedAt ?? a.startedAt))
    .slice(0, 8);

  if (!completedAttempts.length) {
    attPanel.append(el('p', 'eh-muted', 'No completed examination attempts yet.'));
  } else {
    const table = el('table', 'eh-table');
    const thead = el('thead');
    const tr = el('tr');
    for (const h of ['Examination', 'Subject', 'Mode', 'Submitted', 'Marks', 'Percentage', 'Grade', '']) {
      tr.append(el('th', undefined, h));
    }
    thead.append(tr);
    const tbody = el('tbody');
    for (const a of completedAttempts) {
      const sum = snap.attemptSummaries[a.id];
      const subName = snap.subjects.find(s => s.id === a.subjectId)?.name ?? '—';
      const row = el('tr');
      const actTd = el('td', 'eh-td-actions');
      ui.button(actTd, 'Review', () => ui.navigate({ tab: 'results', attemptId: a.id, subjectId: a.subjectId }), signal);
      row.append(
        el('td', undefined, a.exam.title),
        el('td', undefined, subName),
        el('td', undefined, a.mode),
        el('td', undefined, fmtDate(a.submittedAt)),
        el('td', undefined, a.status === 'marking' ? 'Marking…' : `${sum?.awarded ?? 0} / ${sum?.max ?? 0}`),
        el('td', undefined, a.status === 'marking' ? '—' : `${fmtScorePct(sum?.percent)}${sum?.provisional ? ' *' : ''}`),
        el('td', undefined, sum?.grade ?? '—'),
        actTd,
      );
      tbody.append(row);
    }
    table.append(thead, tbody);
    attPanel.append(table);
    if (completedAttempts.some(a => snap.attemptSummaries[a.id]?.provisional)) {
      attPanel.append(el('p', 'eh-muted eh-footnote', '* Contains provisional AI-assisted marks.'));
    }
  }
  container.append(attPanel);
}

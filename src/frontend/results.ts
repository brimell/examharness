import type { AppSnapshot } from '../core/dto.ts';
import { formatDuration, questionMarks, questionsOf } from '../core/exam.ts';
import type { AnswerValue, ExamAttempt, MarkingResult, Question, Subject } from '../core/types.ts';
import { el, errMsg, fmtDateTime, fmtScorePct, labeledInput, type UiHelpers } from './dom.ts';

function formatSubmittedAnswer(question: Question, answer: AnswerValue | null | undefined): string {
  if (!answer) return '— Unanswered —';
  switch (answer.kind) {
    case 'choice': {
      if (!answer.optionIds.length) return '— Unanswered —';
      if (question.type === 'single-choice' || question.type === 'multiple-choice' || question.type === 'true-false') {
        return answer.optionIds
          .map(id => {
            const idx = question.options.findIndex(o => o.id === id);
            const opt = question.options[idx];
            return opt ? `${String.fromCharCode(65 + idx)}. ${opt.text}` : id;
          })
          .join('\n');
      }
      return answer.optionIds.join(', ');
    }
    case 'number':
      return answer.raw.trim() ? `${answer.raw}${question.type === 'numerical' && question.unit ? ` ${question.unit}` : ''}` : '— Unanswered —';
    case 'text':
      return answer.text.trim() ? answer.text : '— Unanswered —';
    case 'blanks':
      return answer.values.some(v => v.trim())
        ? answer.values.map((v, i) => `Blank ${i + 1}: ${v || '(empty)'}`).join('\n')
        : '— Unanswered —';
    case 'parts':
      if (question.type === 'multi-part') {
        return question.parts.map(p => `Part ${p.number}: ${formatSubmittedAnswer(p, answer.parts[p.id])}`).join('\n');
      }
      return '';
  }
}

function formatExpectedAnswer(question: Question): string {
  switch (question.type) {
    case 'single-choice':
    case 'multiple-choice':
    case 'true-false':
      return question.options
        .map((o, idx) => (question.correctOptionIds.includes(o.id) ? `${String.fromCharCode(65 + idx)}. ${o.text}` : null))
        .filter(Boolean)
        .join('\n') || question.rubric.exemplar || '—';
    case 'numerical':
      return Number.isFinite(question.answer)
        ? `${question.answer}${question.unit ? ` ${question.unit}` : ''}${question.absoluteTolerance !== null ? ` (±${question.absoluteTolerance})` : ''}`
        : (question.rubric.exemplar || '—');
    case 'fill-blank':
      return question.blanks.map((b, i) => `Blank ${i + 1}: ${b.join(' / ')}`).join('\n');
    case 'short-text':
    case 'math-expression':
      return question.rubric.exemplar || question.exactAnswers.join(' | ') || 'See rubric criteria';
    case 'extended-text':
    case 'programming':
      return question.rubric.exemplar || 'See rubric criteria';
    case 'multi-part':
      return question.parts.map(p => `Part ${p.number}: ${formatExpectedAnswer(p)}`).join('\n');
  }
}

function openOverrideModal(attemptId: string, question: Question, current: MarkingResult | undefined, ui: UiHelpers, parentSignal: AbortSignal): void {
  const max = questionMarks(question);
  ui.openModal(`Manual Mark Override — Question ${question.number}`, parentSignal, ({ body, footer, signal, close }) => {
    body.append(el('p', 'eh-muted', `Override awarded marks (0 to ${max}). Overrides clear provisional AI status and append an immutable entry to the marking audit trail.`));
    const marksIn = labeledInput(body, `Awarded marks (max ${max})`, String(current?.awarded ?? 0), { type: 'number', step: '0.5', min: String(-max), max: String(max) });
    const reasonIn = labeledInput(body, 'Audit reason', '', { placeholder: 'e.g. Equivalent algebraic derivation accepted under criterion 2' });
    ui.button(footer, 'Save Mark Override', async () => {
      const res = await ui.mutate('override-mark', {
        attemptId,
        questionId: question.id,
        awarded: Number(marksIn.value),
        reason: reasonIn.value,
      }, signal);
      if (res) close();
    }, signal, { variant: 'default' });
  });
}

function renderQuestionReviewCard(
  parent: HTMLElement,
  attempt: ExamAttempt,
  question: Question,
  subject: Subject | undefined,
  snap: AppSnapshot,
  ui: UiHelpers,
  signal: AbortSignal,
): void {
  const result = attempt.results[question.id];
  const resp = attempt.responses[question.id];
  const card = el('article', 'eh-panel');

  const head = el('div', 'eh-spread eh-question-head');
  const left = el('div', 'eh-row');
  left.append(el('h3', 'eh-h3', `Question ${question.number}`));
  ui.badge(left, question.type, signal);
  const rubricLabel = question.rubric.origin === 'official'
    ? 'Official mark scheme'
    : question.rubric.origin === 'ai-generated'
      ? 'AI-generated rubric'
      : 'Author rubric';
  ui.badge(left, rubricLabel, signal);

  const right = el('div', 'eh-row');
  if (resp?.timeSpentMs) {
    right.append(el('span', 'eh-muted', `Time: ${formatDuration(resp.timeSpentMs)}`));
  }
  const awardedText = result ? `${result.awarded} / ${result.max}` : `0 / ${questionMarks(question)}`;
  const badgeColor = !result || result.method === 'pending'
    ? '#f59e0b'
    : result.correct === true
      ? '#22c55e'
      : result.awarded > 0
        ? '#eab308'
        : '#ef4444';
  ui.badge(right, `${awardedText} marks`, signal, badgeColor);
  if (result) {
    const methodLabel = result.method === 'ai'
      ? 'AI (provisional)'
      : result.method === 'manual'
        ? 'Manual override'
        : result.method;
    ui.badge(right, methodLabel, signal);
  }
  if (question.type !== 'multi-part') {
    ui.button(right, 'Override Mark', () => openOverrideModal(attempt.id, question, result, ui, signal), signal, { variant: 'outline' });
  }
  if (result && (result.method === 'pending' || result.error)) {
    ui.button(right, 'Retry AI Mark', async () => {
      await ui.mutate('retry-marking', { attemptId: attempt.id, questionId: question.id }, signal);
    }, signal);
  }
  head.append(left, right);
  card.append(head);

  // Prompt
  const promptBox = el('div', 'eh-prompt-body eh-mb-sm');
  ui.markdown(promptBox, question.prompt, signal);
  card.append(promptBox);

  // Multi-part sub-review
  if (question.type === 'multi-part') {
    const partsStack = el('div', 'eh-stack-sm');
    const ansMap = resp?.answer?.kind === 'parts' ? resp.answer.parts : {};
    question.parts.forEach((part, idx) => {
      const pRes = result?.parts?.[idx] ?? attempt.results[part.id];
      const pBox = el('div', 'eh-subcard');
      const pTop = el('div', 'eh-spread');
      pTop.append(el('strong', undefined, `Part ${part.number}`), el('span', undefined, `${pRes?.awarded ?? 0} / ${part.marks} marks`));
      ui.button(pTop, 'Override Part', () => openOverrideModal(attempt.id, part, pRes, ui, signal), signal, { variant: 'ghost' });
      pBox.append(pTop);
      const pPrompt = el('div', 'eh-mt-xs');
      ui.markdown(pPrompt, part.prompt, signal);
      pBox.append(pPrompt);
      const comp = el('div', 'eh-stack eh-mt-xs');
      const sCol = el('div', 'eh-answer-compare');
      sCol.append(el('div', 'eh-label', 'Submitted answer'), el('pre', 'eh-pre', formatSubmittedAnswer(part, ansMap[part.id])));
      const eCol = el('div', 'eh-answer-compare');
      eCol.append(el('div', 'eh-label', 'Expected / exemplar'), el('pre', 'eh-pre', formatExpectedAnswer(part)));
      comp.append(sCol, eCol);
      pBox.append(comp);
      if (pRes?.explanation) pBox.append(el('p', 'eh-muted eh-mt-xs', pRes.explanation));
      partsStack.append(pBox);
    });
    card.append(partsStack);
  } else {
    // Stack submitted and exemplar answers for readable comparisons.
    const compare = el('div', 'eh-stack');
    const subBox = el('div', 'eh-answer-compare');
    subBox.append(el('div', 'eh-label', 'Your submitted answer'));
    if (question.type === 'programming') {
      subBox.append(el('pre', 'eh-pre eh-mono', formatSubmittedAnswer(question, resp?.answer)));
    } else {
      subBox.append(el('div', 'eh-pre-wrap', formatSubmittedAnswer(question, resp?.answer)));
    }

    const expBox = el('div', 'eh-answer-compare');
    expBox.append(el('div', 'eh-label', 'Correct / exemplar answer'));
    const expMarkdown = el('div');
    ui.markdown(expMarkdown, question.type === 'programming' ? `\`\`\`${question.language || ''}\n${formatExpectedAnswer(question)}\n\`\`\`` : formatExpectedAnswer(question), signal);
    expBox.append(expMarkdown);
    compare.append(subBox, expBox);
    card.append(compare);
  }

  // Rubric criteria breakdown
  if (result?.criteria.length || question.rubric.criteria.length) {
    const critBox = el('div', 'eh-mt-sm');
    critBox.append(el('div', 'eh-label', 'Criterion-by-criterion breakdown'));
    const tbl = el('table', 'eh-table eh-table-compact');
    const tbody = el('tbody');
    if (result?.criteria.length) {
      for (const c of result.criteria) {
        const tr = el('tr');
        tr.append(
          el('td', undefined, c.description),
          el('td', undefined, `${c.awarded} / ${c.max}`),
          el('td', 'eh-muted', c.comment || '—'),
        );
        tbody.append(tr);
      }
    } else {
      for (const c of question.rubric.criteria) {
        const tr = el('tr');
        tr.append(el('td', undefined, c.description), el('td', undefined, `— / ${c.marks}`), el('td', 'eh-muted', 'Rubric criterion'));
        tbody.append(tr);
      }
    }
    tbl.append(tbody);
    critBox.append(tbl);
    card.append(critBox);
  }

  // Detailed marking explanation, missing points, misconceptions, improvements
  if (result?.explanation || question.explanation) {
    const fb = el('div', 'eh-mt-sm eh-stack-xs');
    if (result?.explanation) {
      const m = el('div');
      ui.markdown(m, `**Marker feedback:** ${result.explanation}`, signal);
      fb.append(m);
    }
    if (question.explanation) {
      const m = el('div');
      ui.markdown(m, `**Solution notes:** ${question.explanation}`, signal);
      fb.append(m);
    }
    if (result?.missing.length) {
      fb.append(el('div', undefined, `Missing points: ${result.missing.join('; ')}`));
    }
    if (result?.misconceptions.length) {
      fb.append(el('div', 'eh-text-warn', `Identified misconceptions: ${result.misconceptions.join('; ')}`));
    }
    if (result?.improvements.length) {
      fb.append(el('div', 'eh-muted', `Suggested improvements: ${result.improvements.join('; ')}`));
    }
    if (result?.manualReviewAdvised) {
      fb.append(el('div', 'eh-text-warn', 'Manual review advised for this response.'));
    }
    card.append(fb);
  }

  // Topics, Source References & Related Knowledge Graph Concepts
  const metaFoot = el('div', 'eh-row eh-mt-sm');
  for (const tid of question.topicIds) {
    const topicName = subject?.topics.find(t => t.id === tid)?.name;
    if (topicName) ui.badge(metaFoot, `Topic: ${topicName}`, signal);
  }
  const conceptIds = [...new Set([...question.conceptIds, ...(result?.conceptIds ?? [])])];
  const conceptMap = new Map(snap.graph.concepts.map(c => [c.id, c]));
  for (const cid of conceptIds) {
    const c = conceptMap.get(cid);
    ui.badge(metaFoot, `Concept: ${c?.name ?? cid}`, signal);
    if (c?.sessionIds.length) {
      ui.button(metaFoot, `Revise "${c.name}" in Session`, () => ui.ctx.app.openSession(c.sessionIds[0]!), signal, { variant: 'ghost' });
    }
  }
  for (const src of question.sources) {
    const doc = snap.documents.find(d => d.id === src.documentId);
    ui.button(metaFoot, `Source: ${doc?.name ?? 'Document'} (${src.locator})`, async () => {
      try {
        const loaded = await ui.ctx.call<{ markdown: string }>('read-document', { id: src.documentId });
        if (signal.aborted) return;
        ui.openModal(`${doc?.name ?? 'Source'} — ${src.locator}`, signal, ({ body, signal: ms }) => {
          const box = el('div', 'eh-doc-preview');
          ui.markdown(box, loaded.markdown.slice(0, 40_000), ms);
          body.append(box);
        });
      } catch (err) {
        ui.setFlash(errMsg(err), 'error');
      }
    }, signal, { variant: 'ghost' });
  }
  if (metaFoot.childNodes.length) card.append(metaFoot);

  // Override audit trail
  if (result?.overrides.length) {
    const audit = el('details', 'eh-details eh-mt-xs');
    audit.append(el('summary', undefined, `Manual override audit trail (${result.overrides.length})`));
    const ul = el('ul', 'eh-compact-list');
    for (const ov of result.overrides) {
      ul.append(el('li', 'eh-muted', `${fmtDateTime(ov.at)}: ${ov.previousAwarded} → ${ov.awarded} marks (${ov.reason})`));
    }
    audit.append(ul);
    card.append(audit);
  }

  parent.append(card);
}

export function renderResults(container: HTMLElement, snap: AppSnapshot, ui: UiHelpers, signal: AbortSignal): void {
  const completed = [...snap.attempts]
    .filter(a => a.status !== 'in-progress')
    .sort((a, b) => (b.submittedAt ?? b.startedAt) - (a.submittedAt ?? a.startedAt));

  if (!completed.length) {
    const empty = el('section', 'eh-panel eh-empty');
    empty.append(
      el('h3', 'eh-h3', 'No submitted examination results yet'),
      el('p', 'eh-muted', 'Complete an examination or practice session to inspect detailed marking explanations, rubric breakdowns, misconceptions and revision recommendations.'),
    );
    const row = el('div', 'eh-row');
    ui.button(row, 'Go to Practice', () => ui.navigate({ tab: 'practice' }), signal, { variant: 'default' });
    empty.append(row);
    container.append(empty);
    return;
  }

  const selected = completed.find(a => a.id === ui.route.attemptId) ?? completed[0]!;
  if (ui.route.attemptId !== selected.id) ui.route.attemptId = selected.id;
  const subject = snap.subjects.find(s => s.id === selected.subjectId);
  const summary = snap.attemptSummaries[selected.id];

  // Attempt selector toolbar
  const toolbar = el('div', 'eh-spread eh-toolbar');
  const sel = el('select', 'eh-input eh-select-wide');
  sel.setAttribute('aria-label', 'Select attempt');
  for (const a of completed) {
    const s = snap.attemptSummaries[a.id];
    const label = `${a.exam.title} · ${fmtDateTime(a.submittedAt)} · ${a.status === 'marking' ? 'Marking…' : `${fmtScorePct(s?.percent)}${s?.grade ? ` (${s.grade})` : ''}`}`;
    const o = el('option', undefined, label);
    o.value = a.id;
    if (a.id === selected.id) o.selected = true;
    sel.append(o);
  }
  sel.addEventListener('change', () => ui.navigate({ attemptId: sel.value }), { signal });
  toolbar.append(sel);

  const topBtns = el('div', 'eh-row');
  const hasPendingOrFailed = selected.status === 'marking' ||
    selected.markingJobs.some(j => j.status === 'failed' || j.status === 'pending') ||
    Object.values(selected.results).some(r => r.method === 'pending' || r.error !== null);
  if (hasPendingOrFailed) {
    ui.button(topBtns, 'Retry AI Marking', async () => {
      await ui.mutate('retry-marking', { attemptId: selected.id }, signal);
    }, signal, { variant: 'default' });
  }
  ui.button(topBtns, 'Retry Incorrect Questions', async () => {
    const created = await ui.mutate<{ state: AppSnapshot; examId: string }>('create-targeted-exam', {
      subjectId: selected.subjectId,
      fromAttemptId: selected.id,
    }, signal);
    if (created) {
      const started = await ui.mutate<{ state: AppSnapshot; attemptId: string }>('start-attempt', {
        examId: created.examId,
        mode: 'targeted',
      }, signal);
      if (started) ui.navigate({ tab: 'practice', subjectId: selected.subjectId, attemptId: started.attemptId });
    }
  }, signal);
  ui.button(topBtns, 'Generate Similar Questions', async () => {
    await ui.mutate('start-exam-generation', {
      subjectId: selected.subjectId,
      questionCount: Math.min(15, questionsOf(selected.exam).length || 10),
      totalMarks: 40,
      focusWeaknesses: true,
      instructions: `Focus on concepts and question styles missed in "${selected.exam.title}".`,
    }, signal);
    ui.navigate({ tab: 'library', subjectId: selected.subjectId });
  }, signal, { variant: 'outline' });
  toolbar.append(topBtns);
  container.append(toolbar);

  // Provisional AI marks notice
  if (summary?.provisional) {
    const notice = el('div', 'eh-banner');
    notice.textContent = 'Provisional AI-assisted marks: one or more written or programming responses were evaluated by your configured language model. AI marks are provisional estimates rather than authoritative academic grades — inspect the rubric breakdown below and override any mark where warranted.';
    container.append(notice);
  }

  // KPI strip
  const allQs = questionsOf(selected.exam);
  let correctCount = 0, partialCount = 0, wrongCount = 0, unansweredCount = 0;
  for (const q of allQs) {
    const r = selected.results[q.id];
    if (!r || r.method === 'unanswered') unansweredCount++;
    else if (r.correct === true) correctCount++;
    else if (r.awarded > 0) partialCount++;
    else wrongCount++;
  }

  const kpis = el('section', 'eh-kpi-grid');
  const addKpi = (label: string, value: string, detail: string) => {
    const c = el('div', 'eh-kpi');
    c.append(el('div', 'eh-kpi-label', label), el('div', 'eh-kpi-value', value), el('div', 'eh-muted', detail));
    kpis.append(c);
  };
  addKpi(
    'Total Marks',
    selected.status === 'marking' ? 'Marking…' : `${summary?.awarded ?? 0} / ${summary?.max ?? 0}`,
    `${selected.mode} mode${selected.autoSubmitted ? ' · Auto-submitted at time limit' : ''}`,
  );
  addKpi(
    'Percentage & Grade',
    `${fmtScorePct(summary?.percent)}${summary?.grade ? ` · ${summary.grade}` : ''}`,
    subject?.targetGrade ? `Target grade: ${subject.targetGrade}` : 'Configure boundaries in Subjects',
  );
  addKpi(
    'Duration',
    summary?.timeUsedMs !== null && summary?.timeUsedMs !== undefined ? formatDuration(summary.timeUsedMs) : '—',
    summary?.timeAllowedMs ? `Allowed: ${formatDuration(summary.timeAllowedMs)}` : 'Untimed session',
  );
  addKpi(
    'Question Outcomes',
    `${correctCount} correct`,
    `${partialCount} partial · ${wrongCount} incorrect · ${unansweredCount} unanswered`,
  );
  container.append(kpis);

  // Breakdown tables: by Section, by Topic, by Question Type
  const breakGrid = el('div', 'eh-three-col');

  // By section
  const secPanel = el('section', 'eh-panel');
  secPanel.append(el('h3', 'eh-h3', 'Marks by Section'));
  const secTbl = el('table', 'eh-table eh-table-compact');
  const secBody = el('tbody');
  for (const sec of selected.exam.sections) {
    let aw = 0, mx = 0;
    for (const q of sec.questions) {
      mx += questionMarks(q);
      aw += selected.results[q.id]?.awarded ?? 0;
    }
    const tr = el('tr');
    tr.append(el('td', undefined, sec.title), el('td', undefined, `${Math.round(aw * 100) / 100} / ${mx}`), el('td', 'eh-muted', mx > 0 ? `${Math.round((aw / mx) * 100)}%` : '—'));
    secBody.append(tr);
  }
  secTbl.append(secBody);
  secPanel.append(secTbl);

  // By topic
  const topPanel = el('section', 'eh-panel');
  topPanel.append(el('h3', 'eh-h3', 'Marks by Topic'));
  const topicTotals = new Map<string, { name: string; aw: number; mx: number }>();
  for (const q of allQs) {
    const mx = questionMarks(q);
    const aw = selected.results[q.id]?.awarded ?? 0;
    const tids = q.topicIds.length ? q.topicIds : ['_unassigned'];
    for (const tid of tids) {
      const name = tid === '_unassigned' ? 'Unassigned' : (subject?.topics.find(t => t.id === tid)?.name ?? tid);
      const cur = topicTotals.get(tid) ?? { name, aw: 0, mx: 0 };
      cur.aw += aw; cur.mx += mx;
      topicTotals.set(tid, cur);
    }
  }
  const topTbl = el('table', 'eh-table eh-table-compact');
  const topBody = el('tbody');
  for (const row of topicTotals.values()) {
    const tr = el('tr');
    tr.append(el('td', undefined, row.name), el('td', undefined, `${Math.round(row.aw * 100) / 100} / ${row.mx}`), el('td', 'eh-muted', row.mx > 0 ? `${Math.round((row.aw / row.mx) * 100)}%` : '—'));
    topBody.append(tr);
  }
  topTbl.append(topBody);
  topPanel.append(topTbl);

  // By question type
  const typePanel = el('section', 'eh-panel');
  typePanel.append(el('h3', 'eh-h3', 'Marks by Question Type'));
  const typeTotals = new Map<string, { aw: number; mx: number }>();
  for (const q of allQs) {
    const cur = typeTotals.get(q.type) ?? { aw: 0, mx: 0 };
    cur.mx += questionMarks(q);
    cur.aw += selected.results[q.id]?.awarded ?? 0;
    typeTotals.set(q.type, cur);
  }
  const typeTbl = el('table', 'eh-table eh-table-compact');
  const typeBody = el('tbody');
  for (const [qt, row] of typeTotals.entries()) {
    const tr = el('tr');
    tr.append(el('td', undefined, qt), el('td', undefined, `${Math.round(row.aw * 100) / 100} / ${row.mx}`), el('td', 'eh-muted', row.mx > 0 ? `${Math.round((row.aw / row.mx) * 100)}%` : '—'));
    typeBody.append(tr);
  }
  typeTbl.append(typeBody);
  typePanel.append(typeTbl);

  breakGrid.append(secPanel, topPanel, typePanel);
  container.append(breakGrid);

  // Misconceptions & Recommended Revision Priorities
  const attemptMisconceptions = [...new Set(Object.values(selected.results).flatMap(r => [
    ...r.misconceptions,
    ...(r.parts?.flatMap(p => p.misconceptions) ?? []),
  ]))];
  const subAn = subject ? snap.analytics[subject.id] : undefined;
  if (attemptMisconceptions.length || subAn?.priorities.length) {
    const insightPanel = el('section', 'eh-panel eh-stack');
    const misCol = el('div');
    misCol.append(el('h3', 'eh-h3', 'Identified Misconceptions'));
    if (!attemptMisconceptions.length) {
      misCol.append(el('p', 'eh-muted', 'No misconceptions recorded on this attempt.'));
    } else {
      const ul = el('ul', 'eh-compact-list');
      for (const m of attemptMisconceptions) ul.append(el('li', undefined, m));
      misCol.append(ul);
    }

    const prioCol = el('div');
    prioCol.append(el('h3', 'eh-h3', 'Recommended Revision Priorities'));
    if (!subAn?.priorities.length) {
      prioCol.append(el('p', 'eh-muted', 'Add syllabus topics to rank revision priorities.'));
    } else {
      const ul = el('ul', 'eh-compact-list');
      for (const p of subAn.priorities.slice(0, 4)) {
        ul.append(el('li', undefined, `${p.name} — ${p.reasons.join('; ')}`));
      }
      prioCol.append(ul);
    }
    insightPanel.append(misCol, prioCol);
    container.append(insightPanel);
  }

  // Question-by-question review list
  const reviewStack = el('div', 'eh-stack');
  for (const q of allQs) {
    renderQuestionReviewCard(reviewStack, selected, q, subject, snap, ui, signal);
  }
  container.append(reviewStack);
}

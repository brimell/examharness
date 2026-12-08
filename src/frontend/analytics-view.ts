import { foundationalWeaknesses, type AttemptSummary, type MasteryEstimate } from '../core/analytics.ts';
import type { AppSnapshot } from '../core/dto.ts';
import { el, fmtDate, fmtPct, fmtScorePct, type UiHelpers } from './dom.ts';

function renderTrajectorySvg(attempts: AttemptSummary[], targetPercent: number | null): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const W = 560, H = 170, padL = 40, padR = 16, padT = 14, padB = 28;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('class', 'eh-trajectory-svg');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Examination percentage trajectory over time');

  const yFor = (pct: number) => padT + plotH * (1 - Math.max(0, Math.min(100, pct)) / 100);
  const xFor = (idx: number) => attempts.length <= 1 ? padL + plotW / 2 : padL + (idx / (attempts.length - 1)) * plotW;

  for (const gridPct of [0, 25, 50, 75, 100]) {
    const y = yFor(gridPct);
    const line = document.createElementNS(ns, 'line');
    line.setAttribute('x1', String(padL));
    line.setAttribute('x2', String(W - padR));
    line.setAttribute('y1', String(y));
    line.setAttribute('y2', String(y));
    line.setAttribute('class', 'eh-svg-grid');
    svg.append(line);

    const lbl = document.createElementNS(ns, 'text');
    lbl.setAttribute('x', String(padL - 6));
    lbl.setAttribute('y', String(y + 4));
    lbl.setAttribute('text-anchor', 'end');
    lbl.setAttribute('class', 'eh-svg-axis');
    lbl.textContent = `${gridPct}%`;
    svg.append(lbl);
  }

  if (targetPercent !== null && Number.isFinite(targetPercent)) {
    const ty = yFor(targetPercent);
    const tLine = document.createElementNS(ns, 'line');
    tLine.setAttribute('x1', String(padL));
    tLine.setAttribute('x2', String(W - padR));
    tLine.setAttribute('y1', String(ty));
    tLine.setAttribute('y2', String(ty));
    tLine.setAttribute('class', 'eh-svg-target');
    svg.append(tLine);
  }

  if (attempts.length >= 2) {
    const path = document.createElementNS(ns, 'polyline');
    path.setAttribute(
      'points',
      attempts.map((a, idx) => `${xFor(idx).toFixed(1)},${yFor(a.percent ?? 0).toFixed(1)}`).join(' '),
    );
    path.setAttribute('fill', 'none');
    path.setAttribute('class', 'eh-svg-line');
    svg.append(path);
  }

  attempts.forEach((a, idx) => {
    const cx = xFor(idx), cy = yFor(a.percent ?? 0);
    const dot = document.createElementNS(ns, 'circle');
    dot.setAttribute('cx', String(cx));
    dot.setAttribute('cy', String(cy));
    dot.setAttribute('r', '3.5');
    dot.setAttribute('class', 'eh-svg-dot');
    const title = document.createElementNS(ns, 'title');
    title.textContent = `${a.examTitle}: ${fmtScorePct(a.percent)} (${fmtDate(a.submittedAt)})`;
    dot.append(title);
    svg.append(dot);

    const xLbl = document.createElementNS(ns, 'text');
    xLbl.setAttribute('x', String(cx));
    xLbl.setAttribute('y', String(H - 8));
    xLbl.setAttribute('text-anchor', 'middle');
    xLbl.setAttribute('class', 'eh-svg-axis');
    xLbl.textContent = `#${idx + 1}`;
    svg.append(xLbl);
  });

  return svg;
}

function renderIntervalCell(m: MasteryEstimate): HTMLElement {
  const wrap = el('div', 'eh-interval-cell');
  if (m.status === 'insufficient' || m.mean === null || m.low === null || m.high === null) {
    wrap.append(el('span', 'eh-muted', m.count ? `Insufficient evidence (n=${m.count}, eff=${m.effectiveN.toFixed(1)})` : 'Unassessed'));
    return wrap;
  }
  const track = el('div', 'eh-interval-track');
  const band = el('div', 'eh-interval-band');
  band.style.left = `${(m.low * 100).toFixed(1)}%`;
  band.style.width = `${Math.max(2, (m.high - m.low) * 100).toFixed(1)}%`;
  const tick = el('div', 'eh-interval-mean');
  tick.style.left = `${(m.mean * 100).toFixed(1)}%`;
  track.append(band, tick);
  const label = el('span', 'eh-interval-text', `${fmtPct(m.mean)} [${fmtPct(m.low)}–${fmtPct(m.high)}]`);
  wrap.append(track, label);
  return wrap;
}

export function renderAnalytics(container: HTMLElement, snap: AppSnapshot, ui: UiHelpers, signal: AbortSignal): void {
  if (!snap.subjects.length) {
    const empty = el('section', 'eh-panel eh-empty');
    empty.append(
      el('h3', 'eh-h3', 'No analytics data yet'),
      el('p', 'eh-muted', 'Create a subject and complete marked assessments to estimate topic mastery, syllabus coverage and revision priorities.'),
    );
    container.append(empty);
    return;
  }

  const activeSubjectId = snap.subjects.some(s => s.id === ui.route.subjectId)
    ? ui.route.subjectId!
    : snap.subjects[0]!.id;
  const subject = snap.subjects.find(s => s.id === activeSubjectId)!;
  const an = snap.analytics[subject.id];

  const toolbar = el('div', 'eh-spread eh-toolbar');
  const sel = el('select', 'eh-input eh-select-inline');
  sel.setAttribute('aria-label', 'Select subject for analytics');
  for (const s of snap.subjects) {
    const o = el('option', undefined, s.name);
    o.value = s.id;
    if (s.id === subject.id) o.selected = true;
    sel.append(o);
  }
  sel.addEventListener('change', () => ui.navigate({ subjectId: sel.value }), { signal });
  toolbar.append(sel);

  const rightBtns = el('div', 'eh-row');
  ui.button(rightBtns, 'Start Targeted Revision', async () => {
    const created = await ui.mutate<{ state: AppSnapshot; examId: string }>('create-targeted-exam', {
      subjectId: subject.id,
      questionCount: 10,
    }, signal);
    if (created) {
      const started = await ui.mutate<{ state: AppSnapshot; attemptId: string }>('start-attempt', {
        examId: created.examId,
        mode: 'targeted',
      }, signal);
      if (started) ui.navigate({ tab: 'practice', subjectId: subject.id, attemptId: started.attemptId });
    }
  }, signal, { variant: 'default' });
  toolbar.append(rightBtns);
  container.append(toolbar);

  if (!an) return;

  // Five distinct, explicitly defined quantities (never conflated)
  const fiveGrid = el('section', 'eh-five-grid');
  const addQty = (title: string, value: string, definition: string) => {
    const box = el('div', 'eh-kpi');
    box.append(el('div', 'eh-kpi-label', title), el('div', 'eh-kpi-value', value), el('div', 'eh-muted', definition));
    fiveGrid.append(box);
  };
  const estimatedTopicCount = an.topics.filter(t => t.mastery.status === 'estimated').length;
  const meanEstimatedTopics = estimatedTopicCount
    ? an.topics.filter(t => t.mastery.status === 'estimated').reduce((n, t) => n + (t.mastery.mean ?? 0), 0) / estimatedTopicCount
    : null;

  addQty(
    '1. Syllabus Coverage',
    an.coverage.total ? `${an.coverage.covered} / ${an.coverage.total} (${fmtPct(an.coverage.fraction)})` : 'No topics',
    'Topics with ≥1 marked assessment question.',
  );
  addQty(
    '2. Observed Performance',
    fmtPct(an.observed, 1),
    `Unweighted raw mean across assessed questions${an.provisionalShare ? ` (${fmtPct(an.provisionalShare)} provisional AI)` : ''}.`,
  );
  addQty(
    '3. Estimated Mastery',
    meanEstimatedTopics !== null ? fmtPct(meanEstimatedTopics, 0) : 'Insufficient evidence',
    `Recency-weighted Beta posterior (${estimatedTopicCount}/${an.topics.length} topics meet min eff. n ≥ ${snap.settings.minEvidence}).`,
  );
  addQty(
    '4. Longitudinal Retention',
    an.retention.status === 'estimated'
      ? `${fmtPct(an.retention.earlier)} → ${fmtPct(an.retention.recent)}`
      : 'Insufficient span',
    an.retention.reason,
  );
  addQty(
    '5. Examination Readiness',
    an.readiness.status === 'estimated'
      ? `${fmtPct(an.readiness.value)} [${fmtPct(an.readiness.low)}–${fmtPct(an.readiness.high)}]`
      : 'Insufficient data',
    an.readiness.reason,
  );
  container.append(fiveGrid);

  // Performance Over Time & Time Management / Target Grade
  const topRow = el('div', 'eh-two-col');
  const trajPanel = el('section', 'eh-panel');
  trajPanel.append(el('h3', 'eh-h3', 'Examination Performance Over Time'));
  const markedAttempts = an.attempts.filter(a => a.complete && a.percent !== null);
  if (!markedAttempts.length) {
    trajPanel.append(el('p', 'eh-muted', 'Complete at least one marked attempt to plot performance relative to your target grade.'));
  } else {
    trajPanel.append(renderTrajectorySvg(markedAttempts, an.targetGap?.targetPercent ?? null));
    if (an.targetGap?.targetPercent !== null && an.targetGap?.targetPercent !== undefined) {
      trajPanel.append(el('div', 'eh-muted eh-mt-xs', `Dashed line: target grade "${an.targetGap.targetGrade}" (${an.targetGap.targetPercent}%). Latest: ${fmtScorePct(an.targetGap.latestPercent)}.`));
    }
  }
  topRow.append(trajPanel);

  const opsPanel = el('section', 'eh-panel eh-stack-sm');
  opsPanel.append(el('h3', 'eh-h3', 'Completion, Time Management & Target Gap'));
  const dl = el('dl', 'eh-stat-list');
  const addStat = (k: string, v: string) => {
    const r = el('div', 'eh-spread');
    r.append(el('dt', 'eh-muted', k), el('dd', undefined, v));
    dl.append(r);
  };
  addStat('Exam-mode completion rate', an.completionRate !== null ? fmtPct(an.completionRate) : 'No exam-mode attempts');
  addStat('Mean allotted time used', an.timeManagement.meanFractionUsed !== null ? fmtPct(an.timeManagement.meanFractionUsed) : 'No timed attempts');
  addStat('Auto-submitted on timer expiry', String(an.timeManagement.autoSubmitted));
  addStat('Target grade', subject.targetGrade || 'Not configured');
  if (an.targetGap && an.targetGap.targetPercent !== null && an.targetGap.latestPercent !== null) {
    const diff = an.targetGap.latestPercent - an.targetGap.targetPercent;
    addStat('Gap to target threshold', `${diff >= 0 ? '+' : ''}${diff.toFixed(1)} percentage points`);
  }
  addStat('Days until examination', an.daysToExam !== null ? String(an.daysToExam) : 'Date not set');
  opsPanel.append(dl);
  topRow.append(opsPanel);
  container.append(topRow);

  // Syllabus Topic Mastery Table (with 90% credible interval bars)
  const topicPanel = el('section', 'eh-panel');
  topicPanel.append(
    el('h3', 'eh-h3', 'Topic-Level Performance & Posterior Mastery (90% Credible Interval)'),
    el('p', 'eh-muted', `Beta(1,1) uniform prior updated with exponential recency half-life of ${snap.settings.evidenceHalfLifeDays} days. Point estimates are withheld until effective sample size reaches ${snap.settings.minEvidence}.`),
  );
  if (!an.topics.length) {
    topicPanel.append(el('p', 'eh-muted', 'No syllabus topics configured for this subject.'));
  } else {
    const tbl = el('table', 'eh-table');
    const thead = el('thead');
    const tr = el('tr');
    for (const h of ['Topic', 'Syllabus Weight', 'Questions', 'Observed Mean', 'Estimated Mastery (90% Interval)', 'Last Assessed']) {
      tr.append(el('th', undefined, h));
    }
    thead.append(tr);
    const tbody = el('tbody');
    for (const t of an.topics) {
      const row = el('tr');
      const intervalTd = el('td');
      intervalTd.append(renderIntervalCell(t.mastery));
      row.append(
        el('td', undefined, t.name),
        el('td', undefined, fmtPct(t.normalisedWeight)),
        el('td', undefined, String(t.mastery.count)),
        el('td', undefined, fmtPct(t.mastery.observed)),
        intervalTd,
        el('td', 'eh-muted', fmtDate(t.mastery.lastAssessedAt)),
      );
      tbody.append(row);
    }
    tbl.append(thead, tbody);
    topicPanel.append(tbl);
  }
  container.append(topicPanel);

  // Knowledge Graph Integration: Concept Mastery, Foundational Prerequisites & Apparent-vs-Observed Discrepancies
  const kgPanel = el('section', 'eh-panel eh-stack-sm');
  kgPanel.append(el('h3', 'eh-h3', 'Knowledge-Graph Concept Analysis & Foundational Prerequisites'));
  const conceptMap = new Map(snap.graph.concepts.map(c => [c.id, c]));
  const foundationalIds = new Set(foundationalWeaknesses(an.concepts, snap.graph.prerequisites));

  if (!an.concepts.length) {
    kgPanel.append(el('p', 'eh-muted', 'Link LearnHarness knowledge-graph propositions to this subject or its questions to detect foundational prerequisite weaknesses and discrepancies between teaching sessions and exam scores.'));
  } else {
    if (foundationalIds.size) {
      const alertBox = el('div', 'eh-warning-box');
      const names = [...foundationalIds].map(id => conceptMap.get(id)?.name ?? id).join(', ');
      alertBox.textContent = `Foundational prerequisite weakness detected: ${names}. These weak concepts are logical premises for downstream weak concepts in your knowledge graph — revise them first.`;
      kgPanel.append(alertBox);
    }
    const cTbl = el('table', 'eh-table eh-table-compact');
    const cHead = el('thead');
    const htr = el('tr');
    for (const h of ['Concept', 'Role / Discrepancy', 'Questions', 'Observed', 'Mastery Estimate', '']) {
      htr.append(el('th', undefined, h));
    }
    cHead.append(htr);
    const cBody = el('tbody');
    for (const cm of an.concepts) {
      const node = conceptMap.get(cm.key);
      const hasTeachingSession = Boolean(node?.sessionIds.length);
      const discrepancy = hasTeachingSession && cm.observed !== null && cm.observed < 0.6;
      const flags: string[] = [];
      if (foundationalIds.has(cm.key)) flags.push('Foundational prerequisite');
      if (discrepancy) flags.push('Taught in session, low exam score');
      if (!cm.count) flags.push('Coverage gap (unassessed)');

      const actTd = el('td', 'eh-td-actions');
      if (node?.sessionIds.length) {
        ui.button(actTd, 'Open Session', () => ui.ctx.app.openSession(node.sessionIds[0]!), signal, { variant: 'ghost' });
      }
      const mTd = el('td');
      mTd.append(renderIntervalCell(cm));

      const tr = el('tr');
      tr.append(
        el('td', undefined, node?.name ?? cm.key),
        el('td', flags.length ? 'eh-text-warn' : 'eh-muted', flags.join(' · ') || 'Aligned'),
        el('td', undefined, String(cm.count)),
        el('td', undefined, fmtPct(cm.observed)),
        mTd,
        actTd,
      );
      cBody.append(tr);
    }
    cTbl.append(cHead, cBody);
    kgPanel.append(cTbl);
  }
  container.append(kgPanel);

  // Accuracy breakdowns: Question Type, Difficulty, Cognitive Level
  const accGrid = el('div', 'eh-three-col');
  const renderAccCard = (heading: string, rows: { key: string; observed: number | null; count: number }[]) => {
    const p = el('section', 'eh-panel');
    p.append(el('h3', 'eh-h3', heading));
    if (!rows.length) {
      p.append(el('p', 'eh-muted', 'No marked questions yet.'));
    } else {
      const t = el('table', 'eh-table eh-table-compact');
      const b = el('tbody');
      for (const r of rows) {
        const tr = el('tr');
        tr.append(el('td', undefined, r.key), el('td', undefined, fmtPct(r.observed)), el('td', 'eh-muted', `n=${r.count}`));
        b.append(tr);
      }
      t.append(b);
      p.append(t);
    }
    accGrid.append(p);
  };
  renderAccCard('By Question Type', an.byType);
  renderAccCard('By Difficulty', an.byDifficulty);
  renderAccCard('By Cognitive Level', an.byCognitiveLevel);
  container.append(accGrid);

  // Evidence-Based Revision Priorities & Recurring Misconceptions
  const bottomGrid = el('div', 'eh-two-col');

  const prioPanel = el('section', 'eh-panel');
  prioPanel.append(
    el('h3', 'eh-h3', 'Evidence-Based Revision Priorities'),
    el('p', 'eh-muted', 'Ranked by syllabus topic weighting, observed weakness, supporting evidence strength, assessment recency, prerequisite importance and time until examination.'),
  );
  if (!an.priorities.length) {
    prioPanel.append(el('p', 'eh-muted', 'No priorities computed yet.'));
  } else {
    const ol = el('ol', 'eh-priority-list');
    for (const p of an.priorities.slice(0, 10)) {
      const li = el('li');
      const top = el('div', 'eh-spread');
      top.append(el('strong', undefined, `${p.name} (${p.kind})`), el('span', 'eh-muted', `priority ${p.score.toFixed(2)}`));
      li.append(top, el('div', 'eh-muted', p.reasons.join(' · ')));
      ol.append(li);
    }
    prioPanel.append(ol);
  }

  const misPanel = el('section', 'eh-panel');
  misPanel.append(el('h3', 'eh-h3', 'Recurring Misconceptions'));
  if (!an.misconceptions.length) {
    misPanel.append(el('p', 'eh-muted', 'No recurring misconceptions recorded yet.'));
  } else {
    const tbl = el('table', 'eh-table eh-table-compact');
    const tbody = el('tbody');
    for (const m of an.misconceptions) {
      const tr = el('tr');
      tr.append(el('td', undefined, m.text), el('td', undefined, `×${m.count}`), el('td', 'eh-muted', fmtDate(m.lastSeen)));
      tbody.append(tr);
    }
    tbl.append(tbody);
    misPanel.append(tbl);
  }

  bottomGrid.append(prioPanel, misPanel);
  container.append(bottomGrid);
}

import type { AppSnapshot } from '../core/dto.ts';
import { formatDuration, questionMarks, questionsOf, remainingMs } from '../core/exam.ts';
import { isBlank, parseNumber } from '../core/marking.ts';
import type { AnswerValue, ExamAttempt, MarkingResult, Question } from '../core/types.ts';
import { clear, el, fmtDateTime, lifetime, type UiHelpers } from './dom.ts';

function defaultAnswerFor(question: Question): AnswerValue {
  switch (question.type) {
    case 'single-choice':
    case 'multiple-choice':
    case 'true-false':
      return { kind: 'choice', optionIds: [] };
    case 'numerical':
      return { kind: 'number', value: null, raw: '' };
    case 'fill-blank':
      return { kind: 'blanks', values: question.blanks.map(() => '') };
    case 'short-text':
    case 'extended-text':
    case 'math-expression':
      return { kind: 'text', text: '' };
    case 'programming':
      return { kind: 'text', text: question.starterCode };
    case 'multi-part':
      return {
        kind: 'parts',
        parts: Object.fromEntries(question.parts.map(p => [p.id, defaultAnswerFor(p)])),
      };
  }
}

function isQuestionAnswered(question: Question, answer: AnswerValue | null | undefined): boolean {
  if (!answer || isBlank(answer)) return false;
  if (question.type === 'programming' && answer.kind === 'text') {
    return answer.text.trim().length > 0 && answer.text.trim() !== question.starterCode.trim();
  }
  return true;
}

function renderAnswerControl(
  parent: HTMLElement,
  question: Question,
  current: AnswerValue,
  onChange: (next: AnswerValue) => void,
  disabled: boolean,
  ui: UiHelpers,
  signal: AbortSignal,
): void {
  if (question.type === 'single-choice' || question.type === 'true-false' || question.type === 'multiple-choice') {
    const selected = new Set(current.kind === 'choice' ? current.optionIds : []);
    const group = el('div', 'eh-choice-list');
    group.setAttribute('role', question.type === 'multiple-choice' ? 'group' : 'radiogroup');
    question.options.forEach((opt, idx) => {
      const label = el('label', selected.has(opt.id) ? 'eh-choice-item is-selected' : 'eh-choice-item');
      const input = el('input');
      input.type = question.type === 'multiple-choice' ? 'checkbox' : 'radio';
      input.name = `q-${question.id}`;
      input.checked = selected.has(opt.id);
      input.disabled = disabled;
      input.addEventListener('change', () => {
        let nextIds: string[];
        if (question.type === 'multiple-choice') {
          if (input.checked) nextIds = [...selected, opt.id];
          else nextIds = [...selected].filter(id => id !== opt.id);
        } else {
          nextIds = [opt.id];
        }
        onChange({ kind: 'choice', optionIds: [...new Set(nextIds)] });
        // Update visual highlight classes without rebuilding DOM
        group.querySelectorAll('.eh-choice-item').forEach((node, i) => {
          const oid = question.options[i]?.id;
          node.classList.toggle('is-selected', Boolean(oid && nextIds.includes(oid)));
        });
      }, { signal });

      const badgeChar = el('span', 'eh-choice-letter', String.fromCharCode(65 + idx));
      const textSlot = el('div', 'eh-choice-text');
      ui.markdown(textSlot, opt.text, signal);
      label.append(input, badgeChar, textSlot);
      group.append(label);
    });
    parent.append(group);
    return;
  }

  if (question.type === 'numerical') {
    const raw = current.kind === 'number' ? current.raw : '';
    const row = el('div', 'eh-row');
    const input = el('input', 'eh-input eh-num-input');
    input.type = 'text';
    input.inputMode = 'decimal';
    input.placeholder = 'Enter numerical answer (e.g. 3.6 or 1.25e-3)';
    input.value = raw;
    input.disabled = disabled;
    input.addEventListener('input', () => {
      onChange({ kind: 'number', raw: input.value, value: parseNumber(input.value) });
    }, { signal });
    row.append(input);
    if (question.unit) row.append(el('span', 'eh-unit-label', question.unit));
    parent.append(row);
    return;
  }

  if (question.type === 'fill-blank') {
    const vals = current.kind === 'blanks' ? [...current.values] : question.blanks.map(() => '');
    const stack = el('div', 'eh-stack-sm');
    const count = Math.max(question.blanks.length, (question.prompt.match(/_{3,}/g) ?? []).length, 1);
    for (let i = 0; i < count; i++) {
      const wrap = el('label', 'eh-field');
      wrap.append(el('span', 'eh-label', `Blank ${i + 1}`));
      const input = el('input', 'eh-input');
      input.value = vals[i] ?? '';
      input.disabled = disabled;
      input.addEventListener('input', () => {
        vals[i] = input.value;
        onChange({ kind: 'blanks', values: [...vals] });
      }, { signal });
      wrap.append(input);
      stack.append(wrap);
    }
    parent.append(stack);
    return;
  }

  if (question.type === 'short-text' || question.type === 'math-expression') {
    const text = current.kind === 'text' ? current.text : '';
    const area = el('textarea', question.type === 'math-expression' ? 'eh-input eh-mono' : 'eh-input');
    area.rows = question.type === 'math-expression' ? 2 : 4;
    area.placeholder = question.type === 'math-expression' ? 'Enter mathematical expression…' : 'Write a concise answer…';
    area.value = text;
    area.disabled = disabled;
    area.addEventListener('input', () => { onChange({ kind: 'text', text: area.value }); }, { signal });
    parent.append(area);
    return;
  }

  if (question.type === 'extended-text') {
    const text = current.kind === 'text' ? current.text : '';
    const area = el('textarea', 'eh-input');
    area.rows = 10;
    area.placeholder = 'Write your structured response…';
    area.value = text;
    area.disabled = disabled;
    const counter = el('div', 'eh-muted eh-mt-xs');
    const updateCount = () => {
      const words = area.value.trim() ? area.value.trim().split(/\s+/).length : 0;
      counter.textContent = `${words} word${words === 1 ? '' : 's'}`;
    };
    updateCount();
    area.addEventListener('input', () => {
      updateCount();
      onChange({ kind: 'text', text: area.value });
    }, { signal });
    parent.append(area, counter);
    return;
  }

  if (question.type === 'programming') {
    const text = current.kind === 'text' ? current.text : question.starterCode;
    const header = el('div', 'eh-code-header', `Language: ${question.language || 'code'} · Static rubric analysis (code is never executed on host)`);
    const area = el('textarea', 'eh-input eh-mono eh-code-area');
    area.rows = 12;
    area.spellcheck = false;
    area.value = text;
    area.disabled = disabled;
    area.addEventListener('keydown', e => {
      if (e.key === 'Tab' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        const start = area.selectionStart;
        const end = area.selectionEnd;
        area.value = `${area.value.slice(0, start)}  ${area.value.slice(end)}`;
        area.selectionStart = area.selectionEnd = start + 2;
        onChange({ kind: 'text', text: area.value });
      }
    }, { signal });
    area.addEventListener('input', () => { onChange({ kind: 'text', text: area.value }); }, { signal });
    parent.append(header, area);
    return;
  }

  if (question.type === 'multi-part') {
    const partsMap: Record<string, AnswerValue> = current.kind === 'parts' ? { ...current.parts } : {};
    const stack = el('div', 'eh-stack');
    for (const part of question.parts) {
      const box = el('div', 'eh-subcard');
      const head = el('div', 'eh-spread eh-mb-xs');
      head.append(
        el('strong', undefined, `Part ${part.number}`),
        el('span', 'eh-muted', `${part.marks} mark${part.marks === 1 ? '' : 's'}`),
      );
      box.append(head);
      const pPrompt = el('div', 'eh-prompt-body eh-mb-sm');
      ui.markdown(pPrompt, part.prompt, signal);
      box.append(pPrompt);
      const partVal = partsMap[part.id] ?? defaultAnswerFor(part);
      renderAnswerControl(box, part, partVal, nextPartVal => {
        partsMap[part.id] = nextPartVal;
        onChange({ kind: 'parts', parts: { ...partsMap } });
      }, disabled, ui, signal);
      stack.append(box);
    }
    parent.append(stack);
  }
}

function renderImmediateFeedback(parent: HTMLElement, question: Question, result: MarkingResult, ui: UiHelpers, signal: AbortSignal): void {
  const box = el('div', result.correct ? 'eh-feedback is-correct' : 'eh-feedback is-review');
  const head = el('div', 'eh-spread');
  head.append(
    el('strong', undefined, result.method === 'pending'
      ? 'AI evaluation in progress…'
      : `Awarded ${result.awarded} / ${result.max} marks${result.provisional ? ' (provisional AI estimate)' : ''}`),
  );
  box.append(head);
  if (result.explanation) {
    const p = el('p', 'eh-mt-xs', result.explanation);
    box.append(p);
  }
  if (question.explanation) {
    const exp = el('div', 'eh-mt-xs');
    ui.markdown(exp, `**Explanation:** ${question.explanation}`, signal);
    box.append(exp);
  }
  if (question.rubric.exemplar) {
    const ex = el('div', 'eh-mt-xs');
    ui.markdown(ex, `**Exemplar:** ${question.rubric.exemplar}`, signal);
    box.append(ex);
  }
  parent.append(box);
}

function mountActiveExamEnvironment(
  container: HTMLElement,
  initialAttempt: ExamAttempt,
  autoSaveSeconds: number,
  ui: UiHelpers,
  parentSignal: AbortSignal,
): { sync(latestAttempt: ExamAttempt): void } {
  let attempt = initialAttempt;
  const allQuestions = questionsOf(attempt.exam);
  const sectionOfQuestion = new Map<string, { title: string; instructions: string }>();
  for (const sec of attempt.exam.sections) {
    for (const q of sec.questions) sectionOfQuestion.set(q.id, { title: sec.title, instructions: sec.instructions });
  }

  let currentIndex = 0;
  let dirtyQuestionId: string | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let questionEnteredAt = Date.now();
  let submittingAuto = false;

  // Local optimistic copies of answers & flags so keystrokes never wait on IPC
  const localAnswers = new Map<string, AnswerValue>();
  const localFlags = new Map<string, boolean>();
  for (const q of allQuestions) {
    const saved = attempt.responses[q.id];
    if (saved?.answer) localAnswers.set(q.id, structuredClone(saved.answer));
    if (saved?.flagged) localFlags.set(q.id, true);
  }

  const shell = el('div', 'eh-exam-shell');
  const header = el('header', 'eh-exam-header');
  const titleCol = el('div');
  const titleRow = el('div', 'eh-row');
  titleRow.append(el('h2', 'eh-h2', attempt.exam.title));
  ui.badge(
    titleRow,
    attempt.mode === 'exam' ? 'Examination mode' : attempt.mode === 'targeted' ? 'Targeted revision' : 'Practice mode',
    parentSignal,
  );
  titleCol.append(titleRow);
  const progressLabel = el('div', 'eh-muted');
  const saveStatus = el('span', 'eh-muted eh-inline-gap', 'All changes saved');
  titleCol.append(progressLabel);

  const rightHeader = el('div', 'eh-row');
  const timerNode = el('div', 'eh-timer');
  timerNode.setAttribute('role', 'timer');
  rightHeader.append(saveStatus, timerNode);

  const submitSlot = el('div');
  rightHeader.append(submitSlot);
  header.append(titleCol, rightHeader);
  shell.append(header);

  if (attempt.exam.instructions || attempt.exam.conditions.permittedResources) {
    const details = el('details', 'eh-exam-instructions');
    details.append(el('summary', undefined, 'Examination instructions & conditions'));
    const info = el('div', 'eh-muted eh-mt-xs');
    const parts = [
      attempt.exam.instructions,
      attempt.exam.conditions.permittedResources ? `Permitted resources: ${attempt.exam.conditions.permittedResources}` : '',
      attempt.exam.conditions.negativeMarking.enabled
        ? `Negative marking: -${Math.round(attempt.exam.conditions.negativeMarking.penaltyFraction * 100)}% per wrong objective answer.`
        : 'No negative marking.',
      attempt.mode === 'exam'
        ? 'Self-study simulation: hints and solutions are hidden until submission; answers and remaining time survive restarts.'
        : '',
    ].filter(Boolean);
    info.textContent = parts.join(' · ');
    details.append(info);
    shell.append(details);
  }

  const bodyGrid = el('div', 'eh-exam-grid');
  const navAside = el('aside', 'eh-exam-nav');
  navAside.setAttribute('aria-label', 'Question navigation');
  const navGrid = el('div', 'eh-qnav-grid');
  navAside.append(el('div', 'eh-label', 'Questions'), navGrid);

  const stage = el('section', 'eh-panel eh-exam-stage');
  bodyGrid.append(navAside, stage);
  shell.append(bodyGrid);
  container.append(shell);

  let questionScope: AbortController | null = null;

  const flushQuestionSave = async (qid: string, forceElapsed = false): Promise<void> => {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    const now = Date.now();
    const elapsed = forceElapsed ? Math.max(0, now - questionEnteredAt) : 0;
    if (forceElapsed) questionEnteredAt = now;
    if (dirtyQuestionId !== qid && !forceElapsed) return;
    dirtyQuestionId = null;
    saveStatus.textContent = 'Saving…';
    try {
      const next = await ui.ctx.call<AppSnapshot>('save-response', {
        attemptId: attempt.id,
        questionId: qid,
        answer: localAnswers.get(qid) ?? null,
        flagged: localFlags.get(qid) ?? false,
        elapsedDeltaMs: elapsed,
      });
      if (parentSignal.aborted) return;
      saveStatus.textContent = 'Saved';
      const updated = next.attempts.find(a => a.id === attempt.id);
      if (updated && updated.status !== 'in-progress') {
        ui.navigate({ tab: 'results', attemptId: attempt.id, subjectId: attempt.subjectId });
      }
    } catch {
      if (!parentSignal.aborted) saveStatus.textContent = 'Save retry pending';
    }
  };

  const scheduleAutoSave = (qid: string) => {
    dirtyQuestionId = qid;
    saveStatus.textContent = 'Unsaved edits…';
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { void flushQuestionSave(qid, false); }, Math.max(500, autoSaveSeconds * 1000));
  };

  const updateNavAndProgress = () => {
    let answered = 0;
    let flagged = 0;
    clear(navGrid);
    allQuestions.forEach((q, idx) => {
      const isAns = isQuestionAnswered(q, localAnswers.get(q.id));
      const isFlag = Boolean(localFlags.get(q.id));
      if (isAns) answered++;
      if (isFlag) flagged++;
      const classes = ['eh-qnav-btn'];
      if (idx === currentIndex) classes.push('is-current');
      if (isAns) classes.push('is-answered');
      if (isFlag) classes.push('is-flagged');
      const btn = el('button', classes.join(' '), `${q.number}${isFlag ? ' ⚑' : ''}`);
      btn.type = 'button';
      btn.title = `Question ${q.number} (${isAns ? 'Answered' : 'Unanswered'}${isFlag ? ', Flagged' : ''})`;
      btn.addEventListener('click', () => goToQuestion(idx), { signal: parentSignal });
      navGrid.append(btn);
    });
    progressLabel.textContent = `${answered} of ${allQuestions.length} answered${flagged ? ` · ${flagged} flagged` : ''}`;
  };

  const drawCurrentQuestion = () => {
    questionScope?.abort();
    questionScope = lifetime(parentSignal);
    const qs = questionScope.signal;
    clear(stage);

    const q = allQuestions[currentIndex];
    if (!q) {
      stage.append(el('p', 'eh-muted', 'No question selected.'));
      return;
    }

    const sec = sectionOfQuestion.get(q.id);
    const topMeta = el('div', 'eh-spread eh-question-head');
    const leftMeta = el('div');
    if (sec) leftMeta.append(el('div', 'eh-muted', sec.title));
    leftMeta.append(el('h3', 'eh-h3', `Question ${q.number}`));
    const rightMeta = el('div', 'eh-row');
    const m = questionMarks(q);
    ui.badge(rightMeta, `${m} mark${m === 1 ? '' : 's'}`, qs);
    const isFlagged = Boolean(localFlags.get(q.id));
    ui.button(rightMeta, isFlagged ? '⚑ Flagged' : 'Flag for Review', () => {
      localFlags.set(q.id, !localFlags.get(q.id));
      dirtyQuestionId = q.id;
      void flushQuestionSave(q.id, false);
      updateNavAndProgress();
      drawCurrentQuestion();
    }, qs, { variant: isFlagged ? 'secondary' : 'outline' });
    topMeta.append(leftMeta, rightMeta);
    stage.append(topMeta);

    const promptBox = el('div', 'eh-prompt-body');
    ui.markdown(promptBox, q.prompt, qs);
    stage.append(promptBox);

    const currentAnswer = localAnswers.get(q.id) ?? defaultAnswerFor(q);
    const existingResult = attempt.results[q.id];
    const maxRetries = attempt.practice?.maxRetries ?? 2;
    const checksUsed = attempt.responses[q.id]?.checks ?? 0;
    const lockInput = attempt.mode !== 'exam' && Boolean(existingResult?.correct === true || checksUsed > maxRetries);

    const answerArea = el('div', 'eh-answer-area');
    renderAnswerControl(answerArea, q, currentAnswer, nextAns => {
      localAnswers.set(q.id, nextAns);
      updateNavAndProgress();
      scheduleAutoSave(q.id);
    }, lockInput, ui, qs);
    stage.append(answerArea);

    // Practice / Targeted controls: Hint & Immediate Check
    if (attempt.mode !== 'exam') {
      const practiceBar = el('div', 'eh-row eh-mt-sm');
      if (attempt.practice?.showHints !== false && q.hint) {
        let hintShown = false;
        const hintContainer = el('div', 'eh-hint-box');
        hintContainer.hidden = true;
        hintContainer.textContent = `Hint: ${q.hint}`;
        ui.button(practiceBar, 'Show Hint', () => {
          hintShown = !hintShown;
          hintContainer.hidden = !hintShown;
        }, qs, { variant: 'ghost' });
        stage.append(hintContainer);
      }
      const remainingChecks = Math.max(0, maxRetries + 1 - checksUsed);
      ui.button(
        practiceBar,
        remainingChecks > 0 ? `Check Answer (${remainingChecks} left)` : 'Checks exhausted',
        async () => {
          await flushQuestionSave(q.id, true);
          const updated = await ui.mutate('check-practice-question', {
            attemptId: attempt.id,
            questionId: q.id,
          }, qs);
          if (updated) {
            const fresh = updated.attempts.find(a => a.id === attempt.id);
            if (fresh) {
              attempt = fresh;
              drawCurrentQuestion();
            }
          }
        },
        qs,
        { variant: 'outline', disabled: remainingChecks <= 0 },
      );
      stage.append(practiceBar);

      if (existingResult) {
        renderImmediateFeedback(stage, q, existingResult, ui, qs);
      }
    }

    // Bottom Previous / Next navigation
    const footNav = el('div', 'eh-spread eh-exam-foot');
    const prevWrap = el('div');
    ui.button(prevWrap, '← Previous', () => goToQuestion(currentIndex - 1), qs, { disabled: currentIndex === 0 });
    const posText = el('span', 'eh-muted', `Question ${currentIndex + 1} of ${allQuestions.length} (Alt+← / Alt+→)`);
    const nextWrap = el('div');
    if (currentIndex < allQuestions.length - 1) {
      ui.button(nextWrap, 'Next →', () => goToQuestion(currentIndex + 1), qs, { variant: 'default' });
    } else {
      ui.button(nextWrap, 'Finish & Submit…', openSubmitConfirmation, qs, { variant: 'default' });
    }
    footNav.append(prevWrap, posText, nextWrap);
    stage.append(footNav);
  };

  const goToQuestion = (nextIdx: number) => {
    if (nextIdx < 0 || nextIdx >= allQuestions.length || nextIdx === currentIndex) return;
    const prevQ = allQuestions[currentIndex];
    if (prevQ) void flushQuestionSave(prevQ.id, true);
    currentIndex = nextIdx;
    questionEnteredAt = Date.now();
    updateNavAndProgress();
    drawCurrentQuestion();
  };

  const openSubmitConfirmation = async () => {
    const curQ = allQuestions[currentIndex];
    if (curQ) await flushQuestionSave(curQ.id, true);
    const unanswered = allQuestions.filter(q => !isQuestionAnswered(q, localAnswers.get(q.id))).length;
    const flagged = allQuestions.filter(q => localFlags.get(q.id)).length;

    ui.openModal('Submit Examination?', parentSignal, ({ body, footer, signal: ms, close }) => {
      body.append(
        el('p', undefined, `You have answered ${allQuestions.length - unanswered} of ${allQuestions.length} questions.`),
      );
      if (unanswered > 0) {
        body.append(el('p', 'eh-text-warn', `${unanswered} question${unanswered === 1 ? ' is' : 's are'} still unanswered.`));
      }
      if (flagged > 0) {
        body.append(el('p', 'eh-muted', `${flagged} question${flagged === 1 ? ' is' : 's are'} flagged for review.`));
      }
      ui.button(footer, 'Confirm & Submit', async () => {
        const res = await ui.mutate('submit-attempt', { attemptId: attempt.id }, ms);
        if (res) {
          close();
          ui.navigate({ tab: 'results', attemptId: attempt.id, subjectId: attempt.subjectId });
        }
      }, ms, { variant: 'default' });
    });
  };

  ui.button(submitSlot, 'Submit', openSubmitConfirmation, parentSignal, { variant: 'default' });

  // Countdown timer loop computed strictly from persisted attempt.deadline
  const updateTimer = () => {
    const rem = remainingMs(attempt, Date.now());
    if (rem === null) {
      timerNode.textContent = 'Untimed';
      return;
    }
    timerNode.textContent = formatDuration(rem);
    timerNode.classList.toggle('is-urgent', rem <= 300_000);
    if (rem <= 0 && attempt.mode === 'exam' && !submittingAuto) {
      submittingAuto = true;
      const curQ = allQuestions[currentIndex];
      void (async () => {
        if (curQ) await flushQuestionSave(curQ.id, true);
        const res = await ui.mutate('submit-attempt', { attemptId: attempt.id, autoSubmitted: true }, parentSignal);
        if (res) ui.navigate({ tab: 'results', attemptId: attempt.id, subjectId: attempt.subjectId });
      })();
    }
  };
  updateTimer();
  const intervalId = setInterval(updateTimer, 1000);

  // Keyboard navigation (Alt+ArrowLeft, Alt+ArrowRight, Alt+F)
  const onKeyDown = (e: KeyboardEvent) => {
    if (!e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      goToQuestion(currentIndex - 1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      goToQuestion(currentIndex + 1);
    } else if (e.key.toLowerCase() === 'f') {
      e.preventDefault();
      const q = allQuestions[currentIndex];
      if (q) {
        localFlags.set(q.id, !localFlags.get(q.id));
        dirtyQuestionId = q.id;
        void flushQuestionSave(q.id, false);
        updateNavAndProgress();
        drawCurrentQuestion();
      }
    }
  };
  window.addEventListener('keydown', onKeyDown, { signal: parentSignal });

  parentSignal.addEventListener('abort', () => {
    clearInterval(intervalId);
    if (saveTimer) clearTimeout(saveTimer);
    questionScope?.abort();
  }, { once: true });

  updateNavAndProgress();
  drawCurrentQuestion();

  return {
    sync(latestAttempt: ExamAttempt) {
      // Preserve typing state; only update server-populated results (e.g. async AI check in practice mode)
      const prevResultCount = Object.keys(attempt.results).length;
      attempt = latestAttempt;
      if (Object.keys(latestAttempt.results).length !== prevResultCount && attempt.mode !== 'exam') {
        drawCurrentQuestion();
      }
    },
  };
}

export function renderPractice(
  container: HTMLElement,
  snap: AppSnapshot,
  ui: UiHelpers,
  signal: AbortSignal,
): { trySyncActiveAttempt(nextSnap: AppSnapshot): boolean } {
  const activeAttempt = ui.route.attemptId
    ? snap.attempts.find(a => a.id === ui.route.attemptId && a.status === 'in-progress')
    : undefined;

  if (activeAttempt) {
    const controller = mountActiveExamEnvironment(container, activeAttempt, snap.settings.autoSaveSeconds, ui, signal);
    return {
      trySyncActiveAttempt(nextSnap: AppSnapshot): boolean {
        const latest = nextSnap.attempts.find(a => a.id === activeAttempt.id && a.status === 'in-progress');
        if (!latest || ui.route.tab !== 'practice' || ui.route.attemptId !== activeAttempt.id) return false;
        controller.sync(latest);
        return true;
      },
    };
  }

  // Practice & Examination Mode Launcher
  const inProgress = snap.attempts.filter(a => a.status === 'in-progress');
  if (inProgress.length) {
    const resumePanel = el('section', 'eh-panel');
    resumePanel.append(el('h3', 'eh-h3', 'In-Progress Attempts'));
    for (const att of inProgress) {
      const row = el('div', 'eh-spread eh-list-row');
      const rem = remainingMs(att, Date.now());
      row.append(
        el('div', undefined, `${att.exam.title} (${att.mode}) · Started ${fmtDateTime(att.startedAt)}${rem !== null ? ` · ${formatDuration(rem)} left` : ''}`),
      );
      const btns = el('div', 'eh-row');
      ui.button(btns, 'Resume', () => ui.navigate({ attemptId: att.id, subjectId: att.subjectId }), signal, { variant: 'default' });
      ui.button(btns, 'Abandon', async () => {
        await ui.mutate('abandon-attempt', { attemptId: att.id }, signal);
      }, signal, { variant: 'ghost' });
      row.append(btns);
      resumePanel.append(row);
    }
    container.append(resumePanel);
  }

  if (!snap.subjects.length) {
    const empty = el('section', 'eh-panel eh-empty');
    empty.append(
      el('h3', 'eh-h3', 'No subjects or examinations yet'),
      el('p', 'eh-muted', 'Load the Computer Systems example fixtures or create a subject and examination to begin practising.'),
    );
    const row = el('div', 'eh-row');
    ui.button(row, 'Load Computer Systems Example', async () => { await ui.mutate('load-example-fixtures', {}, signal); }, signal, { variant: 'default' });
    empty.append(row);
    container.append(empty);
    return { trySyncActiveAttempt: () => false };
  }

  const activeSubjectId = snap.subjects.some(s => s.id === ui.route.subjectId)
    ? ui.route.subjectId!
    : snap.subjects[0]!.id;
  const subject = snap.subjects.find(s => s.id === activeSubjectId)!;
  const subjectExams = snap.exams.filter(e => e.subjectId === subject.id && !e.archived);

  const launcher = el('section', 'eh-panel');
  const head = el('div', 'eh-spread eh-panel-head');
  head.append(el('h2', 'eh-h2', 'Sit an Examination or Practice Session'));
  const subSel = el('select', 'eh-input eh-select-inline');
  for (const s of snap.subjects) {
    const o = el('option', undefined, s.name);
    o.value = s.id;
    if (s.id === subject.id) o.selected = true;
    subSel.append(o);
  }
  subSel.addEventListener('change', () => ui.navigate({ subjectId: subSel.value, attemptId: null }), { signal });
  head.append(subSel);
  launcher.append(head);

  const modesGrid = el('div', 'eh-three-col');

  // Mode 1: Examination mode
  const m1 = el('div', 'eh-subcard eh-stack-sm');
  m1.append(
    el('h3', 'eh-h3', '1. Examination Mode'),
    el('p', 'eh-muted', 'Fixed countdown timer, automatic submission on expiry, no hints or immediate feedback. Marks and detailed feedback are revealed after submission.'),
  );
  if (subjectExams.length) {
    const exSel1 = el('select', 'eh-input');
    for (const e of subjectExams) {
      const o = el('option', undefined, e.latestVersion.title);
      o.value = e.id;
      if (e.id === ui.route.examId) o.selected = true;
      exSel1.append(o);
    }
    m1.append(exSel1);
    const b1 = el('div');
    ui.button(b1, 'Start Timed Examination', async () => {
      const res = await ui.mutate<{ state: AppSnapshot; attemptId: string }>('start-attempt', { examId: exSel1.value, mode: 'exam' }, signal);
      if (res) ui.navigate({ attemptId: res.attemptId });
    }, signal, { variant: 'default' });
    m1.append(b1);
  } else {
    m1.append(el('p', 'eh-muted', 'Add an examination in Exam Library first.'));
  }

  // Mode 2: Practice mode
  const m2 = el('div', 'eh-subcard eh-stack-sm');
  m2.append(
    el('h3', 'eh-h3', '2. Practice Mode'),
    el('p', 'eh-muted', 'Untimed by default with per-question Check Answer, optional hints, configurable retries and explanations immediately after answering.'),
  );
  if (subjectExams.length) {
    const exSel2 = el('select', 'eh-input');
    for (const e of subjectExams) {
      const o = el('option', undefined, e.latestVersion.title);
      o.value = e.id;
      if (e.id === ui.route.examId) o.selected = true;
      exSel2.append(o);
    }
    m2.append(exSel2);
    const b2 = el('div');
    ui.button(b2, 'Start Practice Session', async () => {
      const res = await ui.mutate<{ state: AppSnapshot; attemptId: string }>('start-attempt', {
        examId: exSel2.value,
        mode: 'practice',
        practice: { timed: false, showHints: true, maxRetries: 2 },
      }, signal);
      if (res) ui.navigate({ attemptId: res.attemptId });
    }, signal);
    m2.append(b2);
  }

  // Mode 3: Targeted revision mode
  const m3 = el('div', 'eh-subcard eh-stack-sm');
  const an = snap.analytics[subject.id];
  const topPriorities = an?.priorities.slice(0, 3).map(p => p.name).join(', ');
  m3.append(
    el('h3', 'eh-h3', '3. Targeted Revision Mode'),
    el('p', 'eh-muted', topPriorities
      ? `Selects questions prioritising your highest-priority weak topics (${topPriorities}) and previously incorrect answers.`
      : 'Draws a focused revision set from your question bank prioritising weak concepts and missed items.'),
  );
  if (subjectExams.length) {
    const b3 = el('div', 'eh-row');
    ui.button(b3, 'Start Targeted Set (10 Qs)', async () => {
      const created = await ui.mutate<{ state: AppSnapshot; examId: string }>('create-targeted-exam', {
        subjectId: subject.id,
        questionCount: 10,
      }, signal);
      if (created) {
        const started = await ui.mutate<{ state: AppSnapshot; attemptId: string }>('start-attempt', {
          examId: created.examId,
          mode: 'targeted',
          practice: { timed: false, showHints: true, maxRetries: 2 },
        }, signal);
        if (started) ui.navigate({ attemptId: started.attemptId });
      }
    }, signal);
    m3.append(b3);
  }

  modesGrid.append(m1, m2, m3);
  launcher.append(modesGrid);
  container.append(launcher);

  return { trySyncActiveAttempt: () => false };
}

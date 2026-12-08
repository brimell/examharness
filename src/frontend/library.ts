import type { AppSnapshot, ExamSummaryView, JobView } from '../core/dto.ts';
import { examMaxMarks, questionsOf } from '../core/exam.ts';
import { randomId } from '../core/ids.ts';
import {
  COGNITIVE_LEVELS, DIFFICULTIES, QUESTION_TYPES,
  type CognitiveLevel, type Difficulty, type ExamSection, type ExamVersion, type Question,
  type QuestionType, type RubricCriterion, type RubricOrigin, type Subject,
} from '../core/types.ts';
import {
  bindHandle, checkboxRow, clear, el, fmtDate, labeledInput, labeledSelect, labeledTextarea,
  type UiHelpers,
} from './dom.ts';

const TYPE_LABELS: Record<QuestionType, string> = {
  'single-choice': 'Single-answer multiple choice',
  'multiple-choice': 'Multiple-answer multiple choice',
  'true-false': 'True or false',
  'numerical': 'Numerical answer',
  'short-text': 'Short written answer',
  'extended-text': 'Extended written answer',
  'math-expression': 'Mathematical expression',
  'programming': 'Programming question',
  'fill-blank': 'Fill-in-the-blank',
  'multi-part': 'Multi-part question',
};

function makeBlankQuestion(type: QuestionType, number: string, rubricOrigin: RubricOrigin = 'user'): Question {
  const base = {
    id: randomId(),
    number,
    prompt: '',
    marks: 4,
    topicIds: [] as string[],
    conceptIds: [] as string[],
    cognitiveLevel: 'application' as CognitiveLevel | null,
    difficulty: 'standard' as Difficulty | null,
    hint: '',
    explanation: '',
    rubric: { origin: rubricOrigin, criteria: [] as RubricCriterion[], exemplar: '', acceptedAlternatives: [] as string[], notes: '' },
    sources: [],
  };
  switch (type) {
    case 'single-choice':
    case 'multiple-choice': {
      const o1 = { id: randomId(), text: 'Option A' };
      const o2 = { id: randomId(), text: 'Option B' };
      const o3 = { id: randomId(), text: 'Option C' };
      const o4 = { id: randomId(), text: 'Option D' };
      return { ...base, type, options: [o1, o2, o3, o4], correctOptionIds: [o1.id], partialCredit: type === 'multiple-choice' };
    }
    case 'true-false': {
      const tOpt = { id: randomId(), text: 'True' };
      const fOpt = { id: randomId(), text: 'False' };
      return { ...base, type, options: [tOpt, fOpt], correctOptionIds: [tOpt.id], partialCredit: false };
    }
    case 'numerical':
      return { ...base, type, answer: 0, absoluteTolerance: 0.01, relativeTolerance: null, unit: '' };
    case 'fill-blank':
      return { ...base, type, prompt: 'Complete the statement: ___', blanks: [['answer']], caseSensitive: false };
    case 'short-text':
    case 'extended-text':
    case 'math-expression':
      return { ...base, type, exactAnswers: [] };
    case 'programming':
      return { ...base, type, language: 'python', starterCode: '' };
    case 'multi-part':
      return { ...base, type, marks: 8, parts: [makeBlankQuestion('short-text', `${number}(a)`, rubricOrigin), makeBlankQuestion('numerical', `${number}(b)`, rubricOrigin)] };
  }
}

function renderQuestionFields(
  host: HTMLElement,
  question: Question,
  subject: Subject,
  onReplace: (next: Question) => void,
  ui: UiHelpers,
  signal: AbortSignal,
  allowMultiPart: boolean,
): void {
  clear(host);
  const topGrid = el('div', 'eh-grid-3');
  const numIn = labeledInput(topGrid, 'Number', question.number);
  numIn.addEventListener('input', () => { question.number = numIn.value; }, { signal });

  const allowedTypes = allowMultiPart ? QUESTION_TYPES : QUESTION_TYPES.filter(t => t !== 'multi-part');
  const typeSel = labeledSelect(
    topGrid,
    'Question type',
    allowedTypes.map(t => ({ value: t, label: TYPE_LABELS[t] })),
    question.type,
  );
  typeSel.addEventListener('change', () => {
    const replacement = makeBlankQuestion(typeSel.value as QuestionType, question.number, question.rubric.origin);
    replacement.id = question.id;
    replacement.prompt = question.prompt;
    replacement.marks = replacement.type === 'multi-part' ? replacement.marks : question.marks;
    replacement.topicIds = [...question.topicIds];
    replacement.conceptIds = [...question.conceptIds];
    onReplace(replacement);
  }, { signal });

  const marksIn = labeledInput(topGrid, 'Available marks', String(question.marks), { type: 'number', min: '0', step: '0.5' });
  if (question.type === 'multi-part') marksIn.disabled = true;
  marksIn.addEventListener('input', () => { question.marks = Math.max(0, Number(marksIn.value) || 0); }, { signal });
  host.append(topGrid);

  const metaGrid = el('div', 'eh-grid-3');
  const topicSel = labeledSelect(
    metaGrid,
    'Syllabus topic',
    [{ value: '', label: '— Unassigned —' }, ...subject.topics.map(t => ({ value: t.id, label: t.name }))],
    question.topicIds[0] ?? '',
  );
  topicSel.addEventListener('change', () => { question.topicIds = topicSel.value ? [topicSel.value] : []; }, { signal });

  const cogSel = labeledSelect(
    metaGrid,
    'Cognitive level',
    [{ value: '', label: '— Unspecified —' }, ...COGNITIVE_LEVELS.map(c => ({ value: c, label: c }))],
    question.cognitiveLevel ?? '',
  );
  cogSel.addEventListener('change', () => { question.cognitiveLevel = (cogSel.value || null) as CognitiveLevel | null; }, { signal });

  const diffSel = labeledSelect(
    metaGrid,
    'Difficulty',
    [{ value: '', label: '— Unspecified —' }, ...DIFFICULTIES.map(d => ({ value: d, label: d }))],
    question.difficulty ?? '',
  );
  diffSel.addEventListener('change', () => { question.difficulty = (diffSel.value || null) as Difficulty | null; }, { signal });
  host.append(metaGrid);

  const promptArea = labeledTextarea(host, 'Question text (Markdown & LaTeX supported)', question.prompt, { rows: 3 });
  promptArea.addEventListener('input', () => { question.prompt = promptArea.value; }, { signal });

  // Type-specific fields
  if (question.type === 'single-choice' || question.type === 'multiple-choice' || question.type === 'true-false') {
    const optsBox = el('div', 'eh-field');
    optsBox.append(el('span', 'eh-label', question.type === 'multiple-choice' ? 'Options (tick all correct)' : 'Options (select single correct)'));
    const list = el('div', 'eh-stack-xs');
    const drawOpts = () => {
      clear(list);
      question.options.forEach((opt, idx) => {
        const row = el('div', 'eh-option-edit-row');
        const selector = el('input');
        selector.type = question.type === 'multiple-choice' ? 'checkbox' : 'radio';
        selector.name = `correct-${question.id}`;
        selector.checked = question.correctOptionIds.includes(opt.id);
        selector.addEventListener('change', () => {
          if (question.type === 'multiple-choice') {
            if (selector.checked) {
              if (!question.correctOptionIds.includes(opt.id)) question.correctOptionIds.push(opt.id);
            } else {
              question.correctOptionIds = question.correctOptionIds.filter(id => id !== opt.id);
            }
          } else {
            question.correctOptionIds = [opt.id];
          }
        }, { signal });

        const txt = el('input', 'eh-input');
        txt.value = opt.text;
        txt.disabled = question.type === 'true-false';
        txt.addEventListener('input', () => { opt.text = txt.value; }, { signal });
        row.append(selector, txt);

        if (question.type !== 'true-false' && question.options.length > 2) {
          const rm = el('span');
          ui.button(rm, 'Remove', () => {
            question.options.splice(idx, 1);
            question.correctOptionIds = question.correctOptionIds.filter(id => id !== opt.id);
            drawOpts();
          }, signal, { variant: 'ghost' });
          row.append(rm);
        }
        list.append(row);
      });
    };
    drawOpts();
    optsBox.append(list);
    if (question.type !== 'true-false') {
      const addWrap = el('div', 'eh-mt-xs');
      ui.button(addWrap, 'Add Option', () => {
        question.options.push({ id: randomId(), text: `Option ${question.options.length + 1}` });
        drawOpts();
      }, signal, { variant: 'outline' });
      optsBox.append(addWrap);
    }
    if (question.type === 'multiple-choice') {
      const pc = checkboxRow(optsBox, 'Award proportional partial credit (hits minus wrong selections)', question.partialCredit);
      pc.addEventListener('change', () => { question.partialCredit = pc.checked; }, { signal });
    }
    host.append(optsBox);
  } else if (question.type === 'numerical') {
    const numRow = el('div', 'eh-grid-3');
    const ansIn = labeledInput(numRow, 'Expected numerical value', Number.isFinite(question.answer) ? String(question.answer) : '', { type: 'number', step: 'any' });
    ansIn.addEventListener('input', () => { question.answer = ansIn.value.trim() === '' ? Number.NaN : Number(ansIn.value); }, { signal });
    const tolIn = labeledInput(numRow, 'Absolute tolerance (±)', question.absoluteTolerance !== null ? String(question.absoluteTolerance) : '', { type: 'number', min: '0', step: 'any', placeholder: 'Use default relative' });
    tolIn.addEventListener('input', () => { question.absoluteTolerance = tolIn.value.trim() === '' ? null : Number(tolIn.value); }, { signal });
    const unitIn = labeledInput(numRow, 'Unit (display)', question.unit, { placeholder: 'e.g. ns, Hz, KiB' });
    unitIn.addEventListener('input', () => { question.unit = unitIn.value; }, { signal });
    host.append(numRow);
  } else if (question.type === 'fill-blank') {
    const blanksText = question.blanks.map(b => b.join(' | ')).join('\n');
    const blanksArea = labeledTextarea(host, 'Accepted answers per blank (one line per "___", separate synonyms with |)', blanksText, { rows: 3 });
    blanksArea.addEventListener('input', () => {
      question.blanks = blanksArea.value.split('\n').filter(l => l.trim().length > 0).map(line => line.split('|').map(s => s.trim()).filter(Boolean));
    }, { signal });
    const cs = checkboxRow(host, 'Case-sensitive blank comparison', question.caseSensitive);
    cs.addEventListener('change', () => { question.caseSensitive = cs.checked; }, { signal });
  } else if (question.type === 'short-text' || question.type === 'math-expression') {
    const exactArea = labeledTextarea(
      host,
      'Deterministic exact-match answers (optional, one per line; non-matches fall back to rubric/AI marking)',
      question.exactAnswers.join('\n'),
      { rows: 2, mono: question.type === 'math-expression' },
    );
    exactArea.addEventListener('input', () => {
      question.exactAnswers = exactArea.value.split('\n').map(s => s.trim()).filter(Boolean);
    }, { signal });
  } else if (question.type === 'programming') {
    const langIn = labeledInput(host, 'Programming language', question.language, { placeholder: 'c, python, rust, sql, assembly…' });
    langIn.addEventListener('input', () => { question.language = langIn.value; }, { signal });
    const starterArea = labeledTextarea(host, 'Starter code shown to student', question.starterCode, { rows: 4, mono: true });
    starterArea.addEventListener('input', () => { question.starterCode = starterArea.value; }, { signal });
  } else if (question.type === 'multi-part') {
    const partsBox = el('div', 'eh-field');
    const partsHead = el('div', 'eh-spread');
    partsHead.append(el('span', 'eh-label', `Sub-questions (${question.parts.length})`));
    const partsList = el('div', 'eh-stack-sm');
    const syncPartMarks = () => {
      question.marks = question.parts.reduce((n, p) => n + p.marks, 0);
      marksIn.value = String(question.marks);
    };
    const drawParts = () => {
      clear(partsList);
      question.parts.forEach((part, pidx) => {
        const pCard = el('div', 'eh-subcard');
        const pBar = el('div', 'eh-spread');
        pBar.append(el('strong', undefined, `Part ${part.number}`));
        if (question.parts.length > 1) {
          ui.button(pBar, 'Remove Part', () => {
            question.parts.splice(pidx, 1);
            syncPartMarks();
            drawParts();
          }, signal, { variant: 'ghost' });
        }
        pCard.append(pBar);
        const pBody = el('div');
        renderQuestionFields(pBody, part, subject, nextPart => {
          question.parts[pidx] = nextPart;
          syncPartMarks();
          drawParts();
        }, ui, signal, false);
        pBody.addEventListener('input', syncPartMarks, { signal });
        pCard.append(pBody);
        partsList.append(pCard);
      });
    };
    ui.button(partsHead, 'Add Sub-question', () => {
      const letter = String.fromCharCode(97 + question.parts.length);
      question.parts.push(makeBlankQuestion('short-text', `${question.number}(${letter})`, question.rubric.origin));
      syncPartMarks();
      drawParts();
    }, signal, { variant: 'outline' });
    drawParts();
    partsBox.append(partsHead, partsList);
    host.append(partsBox);
  }

  // Rubric, hint, explanation & knowledge-graph concept links (for leaf questions)
  if (question.type !== 'multi-part') {
    const details = el('details', 'eh-details');
    details.append(el('summary', undefined, `Marking rubric (${question.rubric.origin}), exemplar, hint & concepts`));
    const inner = el('div', 'eh-stack-sm eh-mt-xs');
    const originSel = labeledSelect(inner, 'Rubric provenance', [
      { value: 'official', label: 'Official / imported mark scheme' },
      { value: 'user', label: 'Author-defined rubric' },
      { value: 'ai-generated', label: 'AI-generated rubric' },
    ], question.rubric.origin);
    originSel.addEventListener('change', () => { question.rubric.origin = originSel.value as RubricOrigin; }, { signal });

    const exArea = labeledTextarea(inner, 'Exemplar / model answer', question.rubric.exemplar, { rows: 2 });
    exArea.addEventListener('input', () => { question.rubric.exemplar = exArea.value; }, { signal });

    const critLines = question.rubric.criteria.map(c => `${c.marks} | ${c.description}`).join('\n');
    const critArea = labeledTextarea(inner, 'Rubric criteria (one per line: "marks | criterion description")', critLines, { rows: 3 });
    critArea.addEventListener('input', () => {
      question.rubric.criteria = critArea.value
        .split('\n')
        .map(l => l.trim())
        .filter(Boolean)
        .map(line => {
          const pipe = line.indexOf('|');
          if (pipe < 0) return { id: randomId(), marks: 1, description: line };
          const m = Number(line.slice(0, pipe).trim());
          return { id: randomId(), marks: Number.isFinite(m) && m >= 0 ? m : 1, description: line.slice(pipe + 1).trim() };
        });
    }, { signal });

    const expArea = labeledTextarea(inner, 'Post-submission explanation', question.explanation, { rows: 2 });
    expArea.addEventListener('input', () => { question.explanation = expArea.value; }, { signal });
    const hintIn = labeledInput(inner, 'Practice-mode hint (never shown in Examination mode)', question.hint);
    hintIn.addEventListener('input', () => { question.hint = hintIn.value; }, { signal });

    const kgWrap = el('div', 'eh-field');
    kgWrap.append(el('span', 'eh-label', 'Linked knowledge-graph concepts'));
    const kgSlot = el('div');
    const kgHandle = bindHandle(
      ui.ctx.ui.mountKnowledgePicker(kgSlot, {
        value: question.conceptIds,
        onChange(ids) {
          question.conceptIds = [...ids];
          kgHandle.update({ value: question.conceptIds });
        },
      }, { signal }),
      signal,
    );
    kgWrap.append(kgSlot);
    inner.append(kgWrap);
    details.append(inner);
    host.append(details);
  }
}

export function openExamEditorModal(
  opts: {
    subject: Subject;
    examId: string | null;
    initialVersion: ExamVersion;
    warnings?: string[];
    jobId?: string;
    heading: string;
  },
  ui: UiHelpers,
  parentSignal: AbortSignal,
): void {
  const draft: ExamVersion = structuredClone(opts.initialVersion);
  ui.openModal(opts.heading, parentSignal, ({ body, footer, signal, setError, close }) => {
    if (opts.warnings?.length) {
      const warnBox = el('div', 'eh-warning-box');
      warnBox.append(el('strong', undefined, `Review notices (${opts.warnings.length}) — verify before saving:`));
      const ul = el('ul', 'eh-compact-list');
      for (const w of opts.warnings) ul.append(el('li', undefined, w));
      warnBox.append(ul);
      body.append(warnBox);
    }

    const titleIn = labeledInput(body, 'Examination title', draft.title);
    titleIn.addEventListener('input', () => { draft.title = titleIn.value; }, { signal });

    const condGrid = el('div', 'eh-grid-3');
    const durIn = labeledInput(
      condGrid,
      'Duration (minutes, blank for untimed)',
      draft.conditions.durationMinutes !== null ? String(draft.conditions.durationMinutes) : '',
      { type: 'number', min: '1', max: '1440' },
    );
    durIn.addEventListener('input', () => {
      draft.conditions.durationMinutes = durIn.value.trim() === '' ? null : Number(durIn.value);
    }, { signal });

    const permIn = labeledInput(condGrid, 'Permitted resources', draft.conditions.permittedResources, { placeholder: 'e.g. Closed book, scientific calculator' });
    permIn.addEventListener('input', () => { draft.conditions.permittedResources = permIn.value; }, { signal });

    const penIn = labeledInput(
      condGrid,
      'Negative marking penalty (0 for none, e.g. 0.25)',
      draft.conditions.negativeMarking.enabled ? String(draft.conditions.negativeMarking.penaltyFraction) : '0',
      { type: 'number', min: '0', max: '1', step: '0.05' },
    );
    penIn.addEventListener('input', () => {
      const v = Number(penIn.value) || 0;
      draft.conditions.negativeMarking.enabled = v > 0;
      draft.conditions.negativeMarking.penaltyFraction = Math.max(0, Math.min(1, v));
    }, { signal });
    body.append(condGrid);

    const instrArea = labeledTextarea(body, 'Candidate instructions', draft.instructions, { rows: 2 });
    instrArea.addEventListener('input', () => { draft.instructions = instrArea.value; }, { signal });

    const sectionsContainer = el('div', 'eh-stack');
    const drawSections = () => {
      clear(sectionsContainer);
      draft.sections.forEach((sec: ExamSection, sIdx: number) => {
        const secBox = el('section', 'eh-panel');
        const secHead = el('div', 'eh-spread');
        const secTitle = el('input', 'eh-input eh-section-title-input');
        secTitle.value = sec.title;
        secTitle.placeholder = `Section ${sIdx + 1} title`;
        secTitle.addEventListener('input', () => { sec.title = secTitle.value; }, { signal });
        secHead.append(secTitle);
        if (draft.sections.length > 1) {
          ui.button(secHead, 'Remove Section', () => {
            draft.sections.splice(sIdx, 1);
            drawSections();
          }, signal, { variant: 'ghost' });
        }
        secBox.append(secHead);

        const qList = el('div', 'eh-stack-sm eh-mt-sm');
        sec.questions.forEach((q, qIdx) => {
          const qCard = el('div', 'eh-subcard');
          const qBar = el('div', 'eh-spread eh-mb-xs');
          qBar.append(el('strong', undefined, `Question ${q.number} (${TYPE_LABELS[q.type]})`));
          const qBtns = el('div', 'eh-row');
          if (qIdx > 0) {
            ui.button(qBtns, '↑', () => {
              const tmp = sec.questions[qIdx - 1]!;
              sec.questions[qIdx - 1] = sec.questions[qIdx]!;
              sec.questions[qIdx] = tmp;
              drawSections();
            }, signal, { variant: 'ghost' });
          }
          if (qIdx < sec.questions.length - 1) {
            ui.button(qBtns, '↓', () => {
              const tmp = sec.questions[qIdx + 1]!;
              sec.questions[qIdx + 1] = sec.questions[qIdx]!;
              sec.questions[qIdx] = tmp;
              drawSections();
            }, signal, { variant: 'ghost' });
          }
          ui.button(qBtns, 'Delete Question', () => {
            sec.questions.splice(qIdx, 1);
            drawSections();
          }, signal, { variant: 'ghost' });
          qBar.append(qBtns);
          qCard.append(qBar);

          const qFields = el('div');
          renderQuestionFields(qFields, q, opts.subject, replacement => {
            sec.questions[qIdx] = replacement;
            drawSections();
          }, ui, signal, true);
          qCard.append(qFields);
          qList.append(qCard);
        });
        secBox.append(qList);

        const addQRow = el('div', 'eh-row eh-mt-sm');
        ui.button(addQRow, 'Add Question', () => {
          const nextNum = String(questionsOf(draft).length + 1);
          sec.questions.push(makeBlankQuestion('single-choice', nextNum));
          drawSections();
        }, signal, { variant: 'outline' });
        secBox.append(addQRow);
        sectionsContainer.append(secBox);
      });
    };
    drawSections();
    body.append(sectionsContainer);

    const addSecRow = el('div', 'eh-row eh-mt-sm');
    ui.button(addSecRow, 'Add Section', () => {
      const letter = String.fromCharCode(65 + draft.sections.length);
      draft.sections.push({ id: randomId(), title: `Section ${letter}`, instructions: '', questions: [] });
      drawSections();
    }, signal, { variant: 'outline' });
    body.append(addSecRow);

    ui.button(footer, opts.jobId ? 'Approve & Save Examination' : 'Save Examination', async () => {
      setError(null);
      if (opts.jobId) {
        const res = await ui.mutate<{ state: AppSnapshot; examId: string }>('accept-job-draft', {
          jobId: opts.jobId,
          version: draft,
        }, signal);
        if (res) {
          ui.navigate({ examId: res.examId, jobId: null });
          close();
        }
      } else {
        const res = await ui.mutate<{ state: AppSnapshot; examId: string }>('save-exam', {
          subjectId: opts.subject.id,
          ...(opts.examId ? { examId: opts.examId } : {}),
          version: draft,
        }, signal);
        if (res) {
          ui.navigate({ examId: res.examId });
          close();
        }
      }
    }, signal, { variant: 'default' });
  });
}

function openGenerateModal(subject: Subject, snap: AppSnapshot, ui: UiHelpers, parentSignal: AbortSignal): void {
  ui.openModal(`Generate AI Examination — ${subject.name}`, parentSignal, ({ body, footer, signal, close }) => {
    body.append(el('p', 'eh-muted', 'Generates a structured examination with marking rubrics using your configured LearnHarness model (may incur provider usage cost). You can inspect and edit the generated draft before saving.'));

    const sourceMode = labeledSelect(body, 'Question source', [
      { value: 'novel', label: 'Generate novel AI questions (grounded in syllabus, concepts & documents)' },
      { value: 'bank-only', label: 'Assemble deterministically from existing subject question bank (no model call)' },
    ], 'novel');

    const grid1 = el('div', 'eh-grid-3');
    const countIn = labeledInput(grid1, 'Number of questions', String(snap.settings.defaultQuestionCount), { type: 'number', min: '1', max: '100' });
    const marksIn = labeledInput(grid1, 'Total marks', String(snap.settings.defaultQuestionCount * 4), { type: 'number', min: '1', max: '1000' });
    const durIn = labeledInput(grid1, 'Duration (minutes, blank=untimed)', String(snap.settings.defaultDurationMinutes), { type: 'number', min: '1', max: '1440' });
    body.append(grid1);

    const grid2 = el('div', 'eh-grid-3');
    const diffSel = labeledSelect(grid2, 'Difficulty', [
      { value: 'mixed', label: 'Mixed progression (foundation → challenging)' },
      { value: 'foundation', label: 'Foundation' },
      { value: 'standard', label: 'Standard examination' },
      { value: 'challenging', label: 'Challenging / stretch' },
    ], 'mixed');
    const styleIn = labeledInput(grid2, 'Examination style', '', { placeholder: 'e.g. Formal university finals, problem-solving' });
    const permIn = labeledInput(grid2, 'Permitted resources', '', { placeholder: 'e.g. Closed book, formula sheet' });
    body.append(grid2);

    // Question types checkboxes
    const typesField = el('div', 'eh-field');
    typesField.append(el('span', 'eh-label', 'Question types to include'));
    const typesGrid = el('div', 'eh-check-grid');
    const selectedTypes = new Set<QuestionType>(['single-choice', 'numerical', 'short-text', 'extended-text']);
    for (const qt of QUESTION_TYPES) {
      const box = checkboxRow(typesGrid, TYPE_LABELS[qt], selectedTypes.has(qt));
      box.addEventListener('change', () => {
        if (box.checked) selectedTypes.add(qt); else selectedTypes.delete(qt);
      }, { signal });
    }
    typesField.append(typesGrid);
    body.append(typesField);

    // Cognitive difficulty levels
    const cogField = el('div', 'eh-field');
    cogField.append(el('span', 'eh-label', 'Cognitive focus (prioritises understanding, application & reasoning over rote recall)'));
    const cogGrid = el('div', 'eh-check-grid');
    const selectedCog = new Set<CognitiveLevel>(['comprehension', 'application', 'analysis', 'evaluation']);
    for (const cl of COGNITIVE_LEVELS) {
      const box = checkboxRow(cogGrid, cl, selectedCog.has(cl));
      box.addEventListener('change', () => {
        if (box.checked) selectedCog.add(cl); else selectedCog.delete(cl);
      }, { signal });
    }
    cogField.append(cogGrid);
    body.append(cogField);

    // Knowledge graph concepts override
    let conceptIds = [...subject.conceptIds];
    const kgField = el('div', 'eh-field');
    kgField.append(el('span', 'eh-label', 'Target knowledge-graph concepts'));
    const kgSlot = el('div');
    const picker = bindHandle(
      ui.ctx.ui.mountKnowledgePicker(kgSlot, {
        value: conceptIds,
        onChange(ids) { conceptIds = [...ids]; picker.update({ value: conceptIds }); },
      }, { signal }),
      signal,
    );
    kgField.append(kgSlot);
    body.append(kgField);

    // Documents to ground on
    const subDocs = snap.documents.filter(d => d.subjectId === subject.id);
    const chosenDocs = new Set<string>(subDocs.map(d => d.id));
    if (subDocs.length) {
      const docField = el('div', 'eh-field');
      docField.append(el('span', 'eh-label', 'Grounding documents (past papers inform style/structure without copying questions)'));
      const dGrid = el('div', 'eh-stack-xs');
      for (const d of subDocs) {
        const cb = checkboxRow(dGrid, `${d.name} (${d.kind})`, true);
        cb.addEventListener('change', () => { if (cb.checked) chosenDocs.add(d.id); else chosenDocs.delete(d.id); }, { signal });
      }
      docField.append(dGrid);
      body.append(docField);
    }

    const weakBox = checkboxRow(body, 'Emphasise previously identified weak topics and recurring misconceptions', true);
    const negBox = checkboxRow(body, `Enable negative marking on choice/numerical questions (-${Math.round(snap.settings.defaultNegativeMarking.penaltyFraction * 100)}%)`, snap.settings.defaultNegativeMarking.enabled);
    const customArea = labeledTextarea(body, 'Custom instructions (optional)', '', { rows: 2, placeholder: 'e.g. Include one pipeline hazard trace and one cache AMAT calculation.' });

    ui.button(footer, 'Generate Examination', async () => {
      const res = await ui.mutate<{ state: AppSnapshot; jobId?: string; examId?: string }>('start-exam-generation', {
        subjectId: subject.id,
        sourcePolicy: sourceMode.value,
        questionCount: Number(countIn.value) || snap.settings.defaultQuestionCount,
        totalMarks: Number(marksIn.value) || 100,
        durationMinutes: durIn.value.trim() === '' ? null : Number(durIn.value),
        difficulty: diffSel.value,
        style: styleIn.value,
        permittedResources: permIn.value,
        questionTypes: [...selectedTypes],
        cognitiveLevels: [...selectedCog],
        conceptIds,
        documentIds: [...chosenDocs],
        focusWeaknesses: weakBox.checked,
        negativeMarking: {
          enabled: negBox.checked,
          penaltyFraction: snap.settings.defaultNegativeMarking.penaltyFraction,
          allowNegativeTotal: snap.settings.defaultNegativeMarking.allowNegativeTotal,
        },
        instructions: customArea.value,
      }, signal);
      if (res) {
        close();
        if (res.examId) ui.navigate({ examId: res.examId });
      }
    }, signal, { variant: 'default' });
  });
}

function openStartConditionsModal(exam: ExamSummaryView, defaultMode: 'exam' | 'practice', ui: UiHelpers, parentSignal: AbortSignal): void {
  ui.openModal(`Start ${defaultMode === 'exam' ? 'Examination' : 'Practice'} — ${exam.latestVersion.title}`, parentSignal, ({ body, footer, signal, close }) => {
    const modeSel = labeledSelect(body, 'Mode', [
      { value: 'exam', label: 'Examination mode (timed simulation, no hints, marks after submission)' },
      { value: 'practice', label: 'Practice mode (immediate check, optional hints & retries)' },
      { value: 'targeted', label: 'Targeted revision mode (focused feedback & hints)' },
    ], defaultMode);

    const durIn = labeledInput(
      body,
      'Duration override (minutes, blank for untimed in Practice)',
      exam.latestVersion.conditions.durationMinutes !== null ? String(exam.latestVersion.conditions.durationMinutes) : '',
      { type: 'number', min: '1', max: '1440' },
    );
    const negCheck = checkboxRow(body, `Negative marking (-${Math.round((exam.latestVersion.conditions.negativeMarking.penaltyFraction || 0.25) * 100)}% for incorrect objective answers)`, exam.latestVersion.conditions.negativeMarking.enabled);
    const timedPracticeCheck = checkboxRow(body, 'Apply countdown timer in Practice / Targeted mode', false);
    const hintsCheck = checkboxRow(body, 'Enable hints in Practice / Targeted mode', true);
    const retriesIn = labeledInput(body, 'Allowed answer retries per question (Practice / Targeted mode)', '2', { type: 'number', min: '0', max: '10' });

    body.append(el('p', 'eh-muted', 'Self-study simulation note: examination questions and marking rubrics are frozen when the attempt begins and survive application restarts.'));

    ui.button(footer, 'Begin Attempt', async () => {
      const res = await ui.mutate<{ state: AppSnapshot; attemptId: string }>('start-attempt', {
        examId: exam.id,
        mode: modeSel.value,
        durationMinutes: durIn.value.trim() === '' ? null : Number(durIn.value),
        negativeMarking: {
          enabled: negCheck.checked,
          penaltyFraction: exam.latestVersion.conditions.negativeMarking.penaltyFraction || 0.25,
          allowNegativeTotal: exam.latestVersion.conditions.negativeMarking.allowNegativeTotal,
        },
        practice: {
          timed: timedPracticeCheck.checked,
          showHints: hintsCheck.checked,
          maxRetries: Number(retriesIn.value) || 0,
        },
      }, signal);
      if (res) {
        close();
        ui.navigate({ tab: 'practice', subjectId: exam.subjectId, attemptId: res.attemptId });
      }
    }, signal, { variant: 'default' });
  });
}

export function renderLibrary(container: HTMLElement, snap: AppSnapshot, ui: UiHelpers, signal: AbortSignal): void {
  if (!snap.subjects.length) {
    const empty = el('div', 'eh-panel eh-empty');
    empty.append(el('h3', 'eh-h3', 'Create a subject first'), el('p', 'eh-muted', 'Examinations belong to a subject. Paste your syllabus/notes into the Chatbot to generate both subjects and examinations, create a subject manually, or load the Computer Systems fixture.'));
    const row = el('div', 'eh-row');
    ui.button(row, 'Generate via Chatbot', () => ui.navigate({ tab: 'chatbot' }), signal, { variant: 'default' });
    ui.button(row, 'Go to Subjects', () => ui.navigate({ tab: 'subjects' }), signal);
    ui.button(row, 'Load Computer Systems Example', async () => { await ui.mutate('load-example-fixtures', {}, signal); }, signal);
    empty.append(row);
    container.append(empty);
    return;
  }

  const activeSubjectId = snap.subjects.some(s => s.id === ui.route.subjectId)
    ? ui.route.subjectId!
    : snap.subjects[0]!.id;
  const subject = snap.subjects.find(s => s.id === activeSubjectId)!;

  // Auto-open review modal if navigated with a ready jobId
  if (ui.route.jobId) {
    const targetJob = snap.jobs.find(j => j.id === ui.route.jobId && j.status === 'succeeded' && j.draft);
    if (targetJob && targetJob.draft) {
      const jobId = targetJob.id;
      ui.route.jobId = null;
      queueMicrotask(() => {
        if (!signal.aborted) {
          openExamEditorModal({
            subject,
            examId: null,
            initialVersion: targetJob.draft!,
            warnings: targetJob.warnings,
            jobId,
            heading: targetJob.kind === 'extract-paper' ? 'Import Review — Verify Extracted Examination' : 'Review Generated Examination Draft',
          }, ui, signal);
        }
      });
    }
  }

  const toolbar = el('div', 'eh-spread eh-toolbar');
  const left = el('div', 'eh-row');
  const sel = el('select', 'eh-input eh-select-inline');
  sel.setAttribute('aria-label', 'Filter by subject');
  for (const s of snap.subjects) {
    const opt = el('option', undefined, s.name);
    opt.value = s.id;
    if (s.id === subject.id) opt.selected = true;
    sel.append(opt);
  }
  sel.addEventListener('change', () => ui.navigate({ subjectId: sel.value }), { signal });
  left.append(sel);

  const actions = el('div', 'eh-row');
  ui.button(actions, 'New Manual Exam', () => {
    const initial: ExamVersion = {
      id: randomId(),
      examId: '',
      versionNumber: 1,
      createdAt: Date.now(),
      title: `${subject.name} — Practice Paper`,
      instructions: 'Answer all questions.',
      conditions: {
        durationMinutes: snap.settings.defaultDurationMinutes,
        negativeMarking: structuredClone(snap.settings.defaultNegativeMarking),
        permittedResources: '',
      },
      sections: [{
        id: randomId(),
        title: 'Section A',
        instructions: '',
        questions: [makeBlankQuestion('single-choice', '1')],
      }],
    };
    openExamEditorModal({ subject, examId: null, initialVersion: initial, heading: `Create Examination — ${subject.name}` }, ui, signal);
  }, signal);

  ui.button(actions, 'Generate AI Exam', () => openGenerateModal(subject, snap, ui, signal), signal, { variant: 'default' });
  ui.button(actions, 'Generate via Chatbot', () => ui.navigate({ tab: 'chatbot', subjectId: subject.id }), signal, { variant: 'outline' });
  ui.button(actions, 'Import Past Paper', () => ui.navigate({ tab: 'subjects', subjectId: subject.id }), signal, { variant: 'ghost' });
  toolbar.append(left, actions);
  container.append(toolbar);

  // Generation & Extraction jobs for this subject
  const jobs = snap.jobs.filter((j: JobView) => j.subjectId === subject.id && j.status !== 'applied');
  if (jobs.length) {
    const jobPanel = el('section', 'eh-panel');
    jobPanel.append(el('h3', 'eh-h3', 'Drafts & Active Background Jobs'));
    for (const j of jobs) {
      const row = el('div', 'eh-spread eh-list-row');
      const info = el('div');
      info.append(
        el('strong', undefined, j.kind === 'extract-paper' ? 'Past-Paper Structured Extraction' : 'AI Examination Generation'),
        el('div', 'eh-muted', `${j.status}${j.activity ? ` — ${j.activity}` : ''}${j.error ? ` — ${j.error}` : ''}`),
      );
      const btns = el('div', 'eh-row');
      if (j.status === 'succeeded' && j.draft) {
        ui.button(btns, 'Review & Save Draft', () => {
          openExamEditorModal({
            subject,
            examId: null,
            initialVersion: j.draft!,
            warnings: j.warnings,
            jobId: j.id,
            heading: j.kind === 'extract-paper' ? 'Import Review — Verify Extracted Examination' : 'Review Generated Examination Draft',
          }, ui, signal);
        }, signal, { variant: 'default' });
      }
      if (j.status === 'queued' || j.status === 'running') {
        ui.button(btns, 'Cancel', async () => { await ui.mutate('cancel-job', { jobId: j.id }, signal); }, signal, { variant: 'ghost' });
      } else {
        ui.button(btns, 'Discard', async () => { await ui.mutate('discard-job', { jobId: j.id }, signal); }, signal, { variant: 'ghost' });
      }
      row.append(info, btns);
      jobPanel.append(row);
    }
    container.append(jobPanel);
  }

  // Exam list
  const exams = snap.exams.filter(e => e.subjectId === subject.id && !e.archived);
  if (!exams.length) {
    const empty = el('section', 'eh-panel eh-empty');
    empty.append(
      el('h3', 'eh-h3', `No examinations in ${subject.name}`),
      el('p', 'eh-muted', 'Author questions manually, generate a novel syllabus-aligned examination with your AI model or the Chatbot, or import and extract a past examination paper in Subjects.'),
    );
    container.append(empty);
    return;
  }

  const listPanel = el('section', 'eh-stack');
  for (const ex of exams) {
    const v = ex.latestVersion;
    const qs = questionsOf(v);
    const maxMarks = examMaxMarks(v);
    const attemptCount = snap.attempts.filter(a => a.examId === ex.id && a.status !== 'in-progress').length;
    const card = el('article', 'eh-panel');
    const head = el('div', 'eh-spread');
    const titleWrap = el('div');
    const titleRow = el('div', 'eh-row');
    titleRow.append(el('h3', 'eh-h3', v.title));
    ui.badge(titleRow, ex.origin, signal);
    if (ex.versionCount > 1) ui.badge(titleRow, `v${v.versionNumber}`, signal);
    titleWrap.append(titleRow);
    titleWrap.append(
      el('div', 'eh-muted', `${qs.length} question${qs.length === 1 ? '' : 's'} · ${maxMarks} marks · ${v.conditions.durationMinutes ? `${v.conditions.durationMinutes} min` : 'Untimed'} · ${attemptCount} completed attempt${attemptCount === 1 ? '' : 's'} · Updated ${fmtDate(ex.updatedAt)}`),
    );
    if (v.instructions) titleWrap.append(el('p', 'eh-muted eh-mt-xs', v.instructions));

    const btns = el('div', 'eh-row');
    ui.button(btns, 'Sit Examination', () => openStartConditionsModal(ex, 'exam', ui, signal), signal, { variant: 'default' });
    ui.button(btns, 'Practice', () => openStartConditionsModal(ex, 'practice', ui, signal), signal);
    if (!ex.hasActiveExamAttempt) {
      ui.button(btns, 'Edit', () => {
        openExamEditorModal({
          subject,
          examId: ex.id,
          initialVersion: v,
          heading: `Edit Examination — ${v.title}${attemptCount ? ' (saves new version, preserving past attempts)' : ''}`,
        }, ui, signal);
      }, signal, { variant: 'outline' });
      ui.button(btns, 'Delete', async () => {
        await ui.mutate('delete-exam', { id: ex.id }, signal);
      }, signal, { variant: 'ghost' });
    } else {
      ui.badge(btns, 'Active attempt running', signal, '#f59e0b');
    }

    head.append(titleWrap, btns);
    card.append(head);

    // Compact type summary
    const typeCounts = new Map<string, number>();
    for (const q of qs) typeCounts.set(q.type, (typeCounts.get(q.type) ?? 0) + 1);
    const breakdown = [...typeCounts.entries()].map(([t, n]) => `${n} ${t}`).join(' · ');
    if (breakdown) card.append(el('div', 'eh-muted eh-mt-xs', `Format: ${breakdown}`));

    listPanel.append(card);
  }
  container.append(listPanel);
}

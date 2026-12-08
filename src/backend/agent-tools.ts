import { randomUUID } from 'node:crypto';
import type { AgentToolLite, BackendContext } from './host.ts';
import type { ExamHarnessService } from './service.ts';
import { foundationalWeaknesses } from '../core/analytics.ts';
import { questionsOf } from '../core/exam.ts';
import { QUESTION_TYPES, type Question, type QuestionType } from '../core/types.ts';

const AGENT_INSTRUCTIONS = `ExamHarness is enabled. When the learner asks about examination readiness, past mock examination performance, weak syllabus topics, recurring misconceptions, or wants targeted practice / mock examinations, you may use the examharness_* tools to inspect real assessment evidence and adapt your teaching. Never reveal answers or marking rubrics for any examination that currently has an active in-progress attempt.`;

function checkAlive(ctx: BackendContext, signal?: AbortSignal) {
  if (signal?.aborted || ctx.signal.aborted) throw new Error('Tool execution cancelled.');
}

function jsonText(label: string, payload: unknown) {
  return {
    content: [{ type: 'text' as const, text: `${label}\n${JSON.stringify(payload, null, 2)}` }],
    details: payload,
  };
}

export function registerAgentIntegration(ctx: BackendContext, service: ExamHarnessService): void {
  ctx.cleanup(ctx.registerInstructions({
    agents: ['teacher', 'practice', 'prober'],
    text: AGENT_INSTRUCTIONS,
  }));

  ctx.cleanup(ctx.registerTools({
    agents: ['teacher', 'practice', 'prober'],
    create(): AgentToolLite[] {
      return [
        {
          name: 'examharness_list_subjects',
          label: 'ExamHarness: list subjects & syllabus',
          description: 'Retrieve ExamHarness subjects, examination dates, target grades, syllabus topics, weightings and syllabus coverage.',
          parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
              subjectId: { type: 'string', description: 'Optional subject ID to inspect one subject in detail.' },
            },
          },
          async execute(_id, input, signal) {
            checkAlive(ctx, signal);
            const snap = service.snapshot();
            const list = typeof input.subjectId === 'string' && input.subjectId
              ? snap.subjects.filter(s => s.id === input.subjectId)
              : snap.subjects;
            const summary = list.map(s => {
              const an = snap.analytics[s.id];
              return {
                id: s.id,
                name: s.name,
                description: s.description,
                examDate: s.examDate,
                daysToExam: an?.daysToExam ?? null,
                targetGrade: s.targetGrade,
                assessmentStructure: s.assessmentStructure,
                gradeBoundaries: s.gradeBoundaries,
                coverage: an?.coverage ?? null,
                readiness: an?.readiness ?? null,
                topics: s.topics.map(t => ({
                  id: t.id,
                  name: t.name,
                  weight: t.weight,
                  learningObjectives: t.learningObjectives,
                  conceptIds: t.conceptIds,
                })),
              };
            });
            return jsonText('ExamHarness subjects:', { subjects: summary });
          },
        },
        {
          name: 'examharness_get_revision_priorities',
          label: 'ExamHarness: weak concepts & revision priorities',
          description: 'Retrieve ranked revision priorities, weak knowledge-graph concepts, foundational prerequisite weaknesses and recurring misconceptions from marked examinations.',
          parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
              subjectId: { type: 'string', description: 'Optional subject ID; omit to inspect all subjects.' },
              limit: { type: 'integer', minimum: 1, maximum: 30, description: 'Maximum priorities per subject (default 10).' },
            },
          },
          async execute(_id, input, signal) {
            checkAlive(ctx, signal);
            const snap = service.snapshot();
            const limit = typeof input.limit === 'number' && Number.isInteger(input.limit) ? Math.min(30, Math.max(1, input.limit)) : 10;
            const subjects = typeof input.subjectId === 'string' && input.subjectId
              ? snap.subjects.filter(s => s.id === input.subjectId)
              : snap.subjects;
            const conceptLookup = new Map(snap.graph.concepts.map(c => [c.id, c.name]));
            const out = subjects.map(s => {
              const an = snap.analytics[s.id];
              if (!an) return { subjectId: s.id, subjectName: s.name, priorities: [], weakConcepts: [], foundationalConceptIds: [], misconceptions: [] };
              const weakConcepts = an.concepts
                .filter(c => c.status === 'estimated' && (c.mean ?? 1) < 0.65)
                .map(c => ({
                  conceptId: c.key,
                  name: conceptLookup.get(c.key) ?? c.key,
                  estimatedMastery: c.mean,
                  observedPerformance: c.observed,
                  questionCount: c.count,
                }));
              const foundational = foundationalWeaknesses(an.concepts, snap.graph.prerequisites).map(id => ({
                conceptId: id,
                name: conceptLookup.get(id) ?? id,
              }));
              return {
                subjectId: s.id,
                subjectName: s.name,
                observedPerformance: an.observed,
                readiness: an.readiness,
                priorities: an.priorities.slice(0, limit),
                weakConcepts,
                foundationalWeaknesses: foundational,
                recurringMisconceptions: an.misconceptions.slice(0, limit),
              };
            });
            return jsonText('ExamHarness revision priorities and weak concepts:', { reports: out });
          },
        },
        {
          name: 'examharness_get_exam_history',
          label: 'ExamHarness: examination history',
          description: 'Retrieve historical examination attempts, marks, grades, completion status and timing.',
          parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
              subjectId: { type: 'string', description: 'Optional subject ID filter.' },
            },
          },
          async execute(_id, input, signal) {
            checkAlive(ctx, signal);
            const snap = service.snapshot();
            const attempts = snap.attempts
              .filter(a => !input.subjectId || a.subjectId === input.subjectId)
              .map(a => ({
                attemptId: a.id,
                subjectId: a.subjectId,
                mode: a.mode,
                status: a.status,
                autoSubmitted: a.autoSubmitted,
                ...snap.attemptSummaries[a.id],
              }));
            return jsonText('ExamHarness attempt history:', { attempts });
          },
        },
        {
          name: 'examharness_get_attempt_results',
          label: 'ExamHarness: assessment results',
          description: 'Retrieve question-by-question marks, feedback and misconceptions for a completed examination attempt. Refuses active in-progress attempts to protect examination integrity.',
          parameters: {
            type: 'object',
            additionalProperties: false,
            required: ['attemptId'],
            properties: {
              attemptId: { type: 'string', minLength: 1 },
            },
          },
          async execute(_id, input, signal) {
            checkAlive(ctx, signal);
            const attemptId = typeof input.attemptId === 'string' ? input.attemptId.trim() : '';
            const snap = service.snapshot();
            const attempt = snap.attempts.find(a => a.id === attemptId);
            if (!attempt) throw new Error('Attempt not found.');
            if (attempt.status === 'in-progress') {
              throw new Error('This examination attempt is currently in progress. Solutions, rubrics and marking results are withheld until submission.');
            }
            // Also guard if another active exam attempt on the exact same exam is currently open!
            if (service.hasActiveExamAttempt(undefined, attempt.examId)) {
              throw new Error('An active examination attempt on this paper is currently running; solutions and rubrics are temporarily withheld.');
            }
            const summary = snap.attemptSummaries[attempt.id];
            const items = questionsOf(attempt.exam).map(q => {
              const r = attempt.results[q.id];
              return {
                questionNumber: q.number,
                type: q.type,
                prompt: q.prompt,
                awarded: r?.awarded ?? 0,
                max: r?.max ?? q.marks,
                method: r?.method ?? 'pending',
                provisional: r?.provisional ?? false,
                explanation: r?.explanation ?? '',
                missing: r?.missing ?? [],
                misconceptions: r?.misconceptions ?? [],
                improvements: r?.improvements ?? [],
                conceptIds: r?.conceptIds ?? q.conceptIds,
              };
            });
            return jsonText('ExamHarness attempt results:', { summary, questions: items });
          },
        },
        {
          name: 'examharness_recommend_practice',
          label: 'ExamHarness: recommend targeted practice',
          description: 'Recommend concrete next assessment and teaching focus for a subject based on syllabus coverage gaps, weak topics, misconceptions and time remaining.',
          parameters: {
            type: 'object',
            additionalProperties: false,
            required: ['subjectId'],
            properties: {
              subjectId: { type: 'string', minLength: 1 },
            },
          },
          async execute(_id, input, signal) {
            checkAlive(ctx, signal);
            const subjectId = typeof input.subjectId === 'string' ? input.subjectId.trim() : '';
            const snap = service.snapshot();
            const sub = snap.subjects.find(s => s.id === subjectId);
            if (!sub) throw new Error('Subject not found.');
            const an = snap.analytics[subjectId];
            const uncoveredTopics = sub.topics.filter(t => !an?.topics.find(ti => ti.topicId === t.id)?.covered).map(t => t.name);
            const topPriorities = an?.priorities.slice(0, 5) ?? [];
            const weakestTypes = [...(an?.byType ?? [])].sort((a, b) => (a.observed ?? 1) - (b.observed ?? 1)).slice(0, 3);
            return jsonText('Recommended practice plan:', {
              subject: sub.name,
              daysToExam: an?.daysToExam ?? null,
              uncoveredTopics,
              topPriorities,
              weakestQuestionTypes: weakestTypes,
              recurringMisconceptions: an?.misconceptions.slice(0, 5) ?? [],
            });
          },
        },
        {
          name: 'examharness_create_examination',
          label: 'ExamHarness: create examination',
          description: 'Create and save a reusable ExamHarness examination with structured questions and rubrics for a subject. Solutions are stored in ExamHarness for future marking and not echoed back.',
          parameters: {
            type: 'object',
            additionalProperties: false,
            required: ['subjectId', 'title', 'questions'],
            properties: {
              subjectId: { type: 'string', minLength: 1 },
              title: { type: 'string', minLength: 1, maxLength: 200 },
              durationMinutes: { type: 'number', minimum: 1, maximum: 1440 },
              instructions: { type: 'string', maxLength: 2000 },
              questions: {
                type: 'array',
                minItems: 1,
                maxItems: 50,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['type', 'prompt', 'marks'],
                  properties: {
                    type: { type: 'string', enum: ['single-choice', 'numerical', 'short-text', 'extended-text'] },
                    prompt: { type: 'string', minLength: 1 },
                    marks: { type: 'number', minimum: 1, maximum: 100 },
                    options: { type: 'array', items: { type: 'string' } },
                    correctOptionIndex: { type: 'integer', minimum: 0 },
                    numericAnswer: { type: 'number' },
                    tolerance: { type: 'number', minimum: 0 },
                    exemplar: { type: 'string' },
                    explanation: { type: 'string' },
                    conceptIds: { type: 'array', items: { type: 'string' } },
                  },
                },
              },
            },
          },
          async execute(_id, input, signal) {
            checkAlive(ctx, signal);
            const subjectId = String(input.subjectId ?? '').trim();
            const title = String(input.title ?? '').trim();
            const rawQs = Array.isArray(input.questions) ? input.questions : [];
            const questions: Question[] = rawQs.map((rq: Record<string, unknown>, idx: number): Question => {
              const qType = (QUESTION_TYPES as readonly string[]).includes(String(rq.type))
                ? (rq.type as QuestionType)
                : 'short-text';
              const base = {
                id: randomUUID(),
                number: String(idx + 1),
                prompt: String(rq.prompt ?? '').trim(),
                marks: Number(rq.marks ?? 1),
                topicIds: [] as string[],
                conceptIds: Array.isArray(rq.conceptIds) ? rq.conceptIds.filter((c): c is string => typeof c === 'string') : [],
                cognitiveLevel: 'application' as const,
                difficulty: 'standard' as const,
                hint: '',
                explanation: typeof rq.explanation === 'string' ? rq.explanation : '',
                rubric: {
                  origin: 'ai-generated' as const,
                  criteria: [],
                  exemplar: typeof rq.exemplar === 'string' ? rq.exemplar : '',
                  acceptedAlternatives: [],
                  notes: '',
                },
                sources: [],
              };
              if (qType === 'single-choice') {
                const opts = (Array.isArray(rq.options) ? rq.options : ['Option A', 'Option B']).map(o => ({ id: randomUUID(), text: String(o) }));
                const ci = typeof rq.correctOptionIndex === 'number' && opts[rq.correctOptionIndex] ? rq.correctOptionIndex : 0;
                return { ...base, type: 'single-choice', options: opts, correctOptionIds: [(opts[ci] as { id: string }).id], partialCredit: false };
              }
              if (qType === 'numerical') {
                return {
                  ...base,
                  type: 'numerical',
                  answer: Number(rq.numericAnswer ?? 0),
                  absoluteTolerance: typeof rq.tolerance === 'number' ? rq.tolerance : null,
                  relativeTolerance: null,
                  unit: '',
                };
              }
              return { ...base, type: qType === 'extended-text' ? 'extended-text' : 'short-text', exactAnswers: [] };
            });

            const saved = service.saveExam({
              subjectId,
              origin: 'generated',
              version: {
                title,
                instructions: typeof input.instructions === 'string' ? input.instructions : '',
                conditions: {
                  durationMinutes: typeof input.durationMinutes === 'number' ? input.durationMinutes : null,
                },
                sections: [{ id: randomUUID(), title: 'Section A', instructions: '', questions }],
              },
            });
            return jsonText('Created examination in ExamHarness:', {
              examId: saved.examId,
              title,
              questionCount: questions.length,
            });
          },
        },
        {
          name: 'examharness_generate_questions',
          label: 'ExamHarness: generate assessment paper',
          description: 'Start background AI generation of a new ExamHarness draft examination targeting selected topics, concepts or weaknesses. Uses the configured model and may incur cost.',
          parameters: {
            type: 'object',
            additionalProperties: false,
            required: ['subjectId'],
            properties: {
              subjectId: { type: 'string', minLength: 1 },
              questionCount: { type: 'integer', minimum: 1, maximum: 50 },
              totalMarks: { type: 'number', minimum: 1, maximum: 500 },
              durationMinutes: { type: 'number', minimum: 5, maximum: 600 },
              focusWeaknesses: { type: 'boolean' },
              instructions: { type: 'string', maxLength: 1000 },
            },
          },
          async execute(_id, input, signal) {
            checkAlive(ctx, signal);
            const res = await service.startExamGeneration(input, 'background');
            return jsonText('Started ExamHarness background exam generation (learner can review and accept the draft in ExamHarness → Exam Library):', {
              jobId: res.jobId ?? null,
              examId: res.examId ?? null,
            });
          },
        },
      ];
    },
  }));
}

import type { AgentToolLite, BackendContext } from './host.ts';
import type { ExamHarnessService } from './service.ts';
import { foundationalWeaknesses } from '../core/analytics.ts';
import { examMaxMarks, questionsOf } from '../core/exam.ts';
import { draftFromModel, examSectionsSchema, questionSchema, validateExamVersion } from '../core/schemas.ts';
import { defaultConditions } from '../core/state.ts';
import { DIFFICULTIES, DOCUMENT_KINDS, QUESTION_TYPES, type Subject } from '../core/types.ts';

const AGENT_INSTRUCTIONS = `ExamHarness is enabled. When the learner provides syllabus information, lecture notes, study material or topics in chat and asks to generate subjects and/or examinations — or asks about examination readiness, past mock examination performance, weak syllabus topics, recurring misconceptions, or targeted practice — use the examharness_* tools:
- Use examharness_save_subject to create or update subjects, syllabus topics, weightings, learning objectives, exam dates, target grades, grade boundaries and linked knowledge-graph concepts from the data given.
- Automatically link relevant existing knowledge-graph concepts when creating or updating subjects: inspect examharness_list_concepts, match propositions to the syllabus and learning objectives, and pass their IDs in subject and topic conceptIds to examharness_save_subject. For general concept-linking requests, inspect all subjects using examharness_list_subjects and update each relevant subject, even when one subject is selected in the UI. Limit linking to particular subjects only when the learner explicitly requests that scope. Do not require manual selection, invent IDs or force unrelated matches.
- Use examharness_import_document (or sourceMaterial in examharness_save_subject) to persist pasted syllabus/notes/study material onto the subject.
- Use examharness_create_examination to author and save complete examinations across all 10 question formats directly from the provided data, or examharness_generate_questions to dispatch background AI paper generation.
Never reveal answers or marking rubrics for any examination that currently has an active in-progress attempt, and do not leak answer keys in chat when creating an examination for the learner to sit.`;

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
          name: 'examharness_list_concepts',
          label: 'ExamHarness: list knowledge-graph concepts',
          description: 'Inspect available knowledge-graph proposition IDs, names and statements to automatically match relevant concepts to subjects and syllabus topics.',
          parameters: { type: 'object', additionalProperties: false, properties: {} },
          async execute(_id, _input, signal) {
            checkAlive(ctx, signal);
            return jsonText('Available knowledge-graph concepts:', { concepts: service.snapshot().graph.concepts });
          },
        },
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
                conceptIds: s.conceptIds,
                gradeBoundaries: s.gradeBoundaries,
                documentCount: s.documentIds.length,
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
          name: 'examharness_save_subject',
          label: 'ExamHarness: create or update subject',
          description: 'Create or update an ExamHarness subject (syllabus topics, weights, learning objectives, exam date, target grade, grade boundaries, knowledge-graph concepts, and optional grounding source material) from data provided by the learner in chat.',
          parameters: {
            type: 'object',
            additionalProperties: false,
            required: ['name'],
            properties: {
              subjectId: { type: 'string', description: 'Optional existing subject ID to update. Omit to create a new subject (or set matchByName to update by name).' },
              matchByName: { type: 'boolean', description: 'When true and subjectId is omitted, updates an existing subject with the same name if one exists.' },
              name: { type: 'string', minLength: 1, maxLength: 200 },
              description: { type: 'string', maxLength: 2000 },
              examDate: { type: 'string', description: 'Optional examination date in YYYY-MM-DD format.' },
              targetGrade: { type: 'string', maxLength: 60 },
              assessmentStructure: { type: 'string', maxLength: 2000 },
              conceptIds: { type: 'array', items: { type: 'string' }, description: 'Knowledge-graph proposition IDs associated with this subject.' },
              topics: {
                type: 'array',
                maxItems: 50,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['name'],
                  properties: {
                    id: { type: 'string' },
                    name: { type: 'string', minLength: 1, maxLength: 200 },
                    description: { type: 'string', maxLength: 1000 },
                    weight: { type: 'number', minimum: 0, maximum: 1000 },
                    learningObjectives: { type: 'array', items: { type: 'string' } },
                    conceptIds: { type: 'array', items: { type: 'string' } },
                  },
                },
              },
              gradeBoundaries: {
                type: 'array',
                maxItems: 15,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['grade', 'minPercent'],
                  properties: {
                    grade: { type: 'string', minLength: 1, maxLength: 40 },
                    minPercent: { type: 'number', minimum: 0, maximum: 100 },
                  },
                },
              },
              sourceMaterial: {
                type: 'object',
                additionalProperties: false,
                required: ['name', 'markdown'],
                description: 'Optional raw syllabus, notes or study text provided by the learner to store as a grounding document on this subject.',
                properties: {
                  name: { type: 'string', minLength: 1, maxLength: 200 },
                  kind: { type: 'string', enum: DOCUMENT_KINDS },
                  markdown: { type: 'string', minLength: 1 },
                },
              },
            },
          },
          async execute(_id, input, signal) {
            checkAlive(ctx, signal);
            const name = String(input.name ?? '').trim();
            const snap0 = service.snapshot();
            const knownConcepts = new Set(snap0.graph.concepts.map(c => c.id));
            let existing: Subject | undefined;
            if (typeof input.subjectId === 'string' && input.subjectId.trim()) {
              existing = snap0.subjects.find(s => s.id === input.subjectId);
              if (!existing) throw new Error('Subject not found.');
            } else if (input.matchByName === true) {
              existing = snap0.subjects.find(s => s.name.trim().toLowerCase() === name.toLowerCase());
            }

            const rawTopics = Array.isArray(input.topics) ? input.topics : undefined;
            const mergedTopics = rawTopics
              ? rawTopics.map((rt: Record<string, unknown>) => {
                  const tName = String(rt.name ?? '').trim();
                  const prev = existing?.topics.find(et => et.id === rt.id || et.name.trim().toLowerCase() === tName.toLowerCase());
                  return {
                    ...(prev ? { id: prev.id } : (typeof rt.id === 'string' && rt.id.trim() ? { id: rt.id.trim() } : {})),
                    name: tName,
                    description: typeof rt.description === 'string' ? rt.description : (prev?.description ?? ''),
                    weight: typeof rt.weight === 'number' ? rt.weight : (prev?.weight ?? 10),
                    learningObjectives: Array.isArray(rt.learningObjectives) ? rt.learningObjectives : (prev?.learningObjectives ?? []),
                    conceptIds: Array.isArray(rt.conceptIds)
                      ? [...new Set(rt.conceptIds.filter((c): c is string => typeof c === 'string' && knownConcepts.has(c)))]
                      : (prev?.conceptIds ?? []),
                  };
                })
              : existing?.topics;

            const subjectConcepts = Array.isArray(input.conceptIds)
              ? input.conceptIds.filter((c): c is string => typeof c === 'string' && knownConcepts.has(c))
              : existing?.conceptIds;
            const filteredConcepts = [...new Set([...(subjectConcepts ?? []), ...(mergedTopics ?? []).flatMap(t => t.conceptIds)])]
              .filter(c => knownConcepts.has(c));

            const afterSave = service.saveSubject({
              ...(existing ? { id: existing.id } : {}),
              name,
              description: typeof input.description === 'string' ? input.description : (existing?.description ?? ''),
              examDate: typeof input.examDate === 'string' ? (input.examDate.trim() || null) : (existing?.examDate ?? null),
              targetGrade: typeof input.targetGrade === 'string' ? input.targetGrade : (existing?.targetGrade ?? ''),
              assessmentStructure: typeof input.assessmentStructure === 'string' ? input.assessmentStructure : (existing?.assessmentStructure ?? ''),
              ...(mergedTopics !== undefined ? { topics: mergedTopics } : {}),
              ...(Array.isArray(input.gradeBoundaries) && input.gradeBoundaries.length > 0
                ? { gradeBoundaries: input.gradeBoundaries }
                : (existing ? { gradeBoundaries: existing.gradeBoundaries } : {})),
              ...(filteredConcepts !== undefined ? { conceptIds: filteredConcepts } : {}),
            });

            const savedSubject = existing
              ? afterSave.subjects.find(s => s.id === existing.id)!
              : afterSave.subjects[afterSave.subjects.length - 1]!;

            let documentId: string | null = null;
            if (input.sourceMaterial && typeof input.sourceMaterial === 'object' && !Array.isArray(input.sourceMaterial)) {
              const sm = input.sourceMaterial as Record<string, unknown>;
              if (typeof sm.markdown === 'string' && sm.markdown.trim()) {
                const docRes = service.importDocument({
                  subjectId: savedSubject.id,
                  name: typeof sm.name === 'string' && sm.name.trim() ? sm.name.trim() : `${savedSubject.name} Notes`,
                  kind: typeof sm.kind === 'string' ? sm.kind : 'syllabus',
                  markdown: sm.markdown,
                });
                documentId = docRes.document.id;
              }
            }

            return jsonText(`${existing ? 'Updated' : 'Created'} ExamHarness subject:`, {
              subjectId: savedSubject.id,
              name: savedSubject.name,
              action: existing ? 'updated' : 'created',
              topicCount: savedSubject.topics.length,
              topics: savedSubject.topics.map(t => ({ id: t.id, name: t.name, weight: t.weight })),
              documentId,
            });
          },
        },
        {
          name: 'examharness_import_document',
          label: 'ExamHarness: save study material / syllabus document',
          description: 'Store syllabus text, lecture notes, past-paper text, revision notes or sample questions provided by the learner into an ExamHarness subject so examinations and AI marking are grounded on it.',
          parameters: {
            type: 'object',
            additionalProperties: false,
            required: ['subjectId', 'name', 'markdown'],
            properties: {
              subjectId: { type: 'string', minLength: 1 },
              name: { type: 'string', minLength: 1, maxLength: 200 },
              kind: { type: 'string', enum: DOCUMENT_KINDS },
              markdown: { type: 'string', minLength: 1 },
            },
          },
          async execute(_id, input, signal) {
            checkAlive(ctx, signal);
            const res = service.importDocument({
              subjectId: String(input.subjectId ?? '').trim(),
              name: String(input.name ?? '').trim(),
              kind: typeof input.kind === 'string' ? input.kind : 'revision-notes',
              markdown: String(input.markdown ?? ''),
            });
            return jsonText('Imported document into ExamHarness subject:', {
              documentId: res.document.id,
              subjectId: res.document.subjectId,
              name: res.document.name,
              kind: res.document.kind,
              characters: res.document.characters,
              duplicate: res.duplicate,
            });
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
          description: 'Create and save a reusable ExamHarness examination across all 10 question formats (single-choice, multiple-choice, true-false, numerical, short-text, extended-text, math-expression, programming, fill-blank, multi-part) with structured rubrics for an existing or newly named subject. Solutions are stored in ExamHarness for marking and not echoed back.',
          parameters: {
            type: 'object',
            additionalProperties: false,
            required: ['title'],
            properties: {
              subjectId: { type: 'string', description: 'Target subject ID. Provide subjectId or subjectName.' },
              subjectName: { type: 'string', description: 'Target subject name (matches existing subject or creates a new one if none exists).' },
              title: { type: 'string', minLength: 1, maxLength: 300 },
              durationMinutes: { type: 'number', minimum: 0, maximum: 1440 },
              permittedResources: { type: 'string', maxLength: 500 },
              instructions: { type: 'string', maxLength: 4000 },
              sections: examSectionsSchema,
              questions: {
                type: 'array',
                minItems: 1,
                maxItems: 100,
                description: 'Flat list of questions (convenience alternative to sections).',
                items: {
                  ...questionSchema,
                  required: ['type', 'prompt', 'marks'],
                  properties: {
                    ...questionSchema.properties,
                    correctOptionIndex: { type: 'integer', minimum: 0, maximum: 11 },
                  },
                },
              },
            },
          },
          async execute(_id, input, signal) {
            checkAlive(ctx, signal);
            let snap = service.snapshot();
            const subjectIdIn = typeof input.subjectId === 'string' ? input.subjectId.trim() : '';
            const subjectNameIn = typeof input.subjectName === 'string' ? input.subjectName.trim() : '';
            let subject: Subject | undefined = subjectIdIn
              ? snap.subjects.find(s => s.id === subjectIdIn)
              : (subjectNameIn ? snap.subjects.find(s => s.name.trim().toLowerCase() === subjectNameIn.toLowerCase()) : undefined);

            if (!subject && subjectIdIn) {
              throw new Error('Subject not found.');
            }
            if (!subject) {
              const newName = subjectNameIn || String(input.title ?? 'General Studies').trim() || 'General Studies';
              snap = service.saveSubject({ name: newName });
              subject = snap.subjects[snap.subjects.length - 1]!;
            }

            const rawSections = Array.isArray(input.sections) && input.sections.length > 0
              ? input.sections
              : [{
                  title: 'Section A',
                  instructions: '',
                  questions: (Array.isArray(input.questions) ? input.questions : []).map((rq: Record<string, unknown>, idx: number) => ({
                    number: typeof rq.number === 'string' && rq.number.trim() ? rq.number.trim() : String(idx + 1),
                    ...rq,
                  })),
                }];

            const knownConcepts = new Set(snap.graph.concepts.map(c => c.id));
            const draft = draftFromModel({
              title: String(input.title ?? '').trim(),
              instructions: typeof input.instructions === 'string' ? input.instructions : '',
              ...(typeof input.durationMinutes === 'number' ? { durationMinutes: input.durationMinutes } : {}),
              ...(typeof input.permittedResources === 'string' ? { permittedResources: input.permittedResources } : {}),
              sections: rawSections,
            }, {
              subject,
              origin: 'generated',
              sourceDocumentId: null,
              knownConceptIds: knownConcepts,
              defaultConditions: defaultConditions(snap.settings),
            });

            const startErrors = validateExamVersion(draft.exam, { forStart: true });
            if (startErrors.length) {
              throw new Error(`Examination validation failed: ${startErrors.join(' ')}`);
            }

            const saved = service.saveExam({
              subjectId: subject.id,
              origin: 'generated',
              version: draft.exam,
            });
            return jsonText('Created examination in ExamHarness:', {
              examId: saved.examId,
              subjectId: subject.id,
              subjectName: subject.name,
              title: draft.exam.title,
              questionCount: questionsOf(draft.exam).length,
              totalMarks: examMaxMarks(draft.exam),
              warnings: draft.warnings,
            });
          },
        },
        {
          name: 'examharness_generate_questions',
          label: 'ExamHarness: generate assessment paper',
          description: 'Start AI generation of a new ExamHarness examination grounded in the subject’s syllabus topics, knowledge-graph concepts and imported documents. Saves directly to Exam Library by default (autoAccept=true). Uses the configured model and may incur cost.',
          parameters: {
            type: 'object',
            additionalProperties: false,
            required: ['subjectId'],
            properties: {
              subjectId: { type: 'string', minLength: 1 },
              questionCount: { type: 'integer', minimum: 1, maximum: 50 },
              totalMarks: { type: 'number', minimum: 1, maximum: 500 },
              durationMinutes: { type: 'number', minimum: 5, maximum: 600 },
              difficulty: { type: 'string', enum: ['mixed', ...DIFFICULTIES] },
              questionTypes: { type: 'array', items: { type: 'string', enum: QUESTION_TYPES } },
              topicIds: { type: 'array', items: { type: 'string' } },
              conceptIds: { type: 'array', items: { type: 'string' } },
              documentIds: { type: 'array', items: { type: 'string' } },
              focusWeaknesses: { type: 'boolean' },
              autoAccept: { type: 'boolean', description: 'Automatically save the generated examination directly into Exam Library upon completion (default true).' },
              instructions: { type: 'string', maxLength: 2000 },
            },
          },
          async execute(_id, input, signal) {
            checkAlive(ctx, signal);
            const autoAccept = input.autoAccept !== false;
            const res = await service.startExamGeneration({ ...input, autoAccept }, 'background');
            return jsonText(
              autoAccept
                ? 'Started ExamHarness AI exam generation (will be saved directly to ExamHarness → Exam Library when complete):'
                : 'Started ExamHarness background exam generation (learner can review and accept the draft in ExamHarness → Exam Library):',
              {
                jobId: res.jobId ?? null,
                examId: res.examId ?? null,
                autoAccept,
              },
            );
          },
        },
      ];
    },
  }));
}

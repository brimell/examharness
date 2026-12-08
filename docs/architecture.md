# ExamHarness Architecture & Data Model

## 1. Module Boundaries

ExamHarness separates domain rules, persistence, host model workers and UI presentation into four explicit layers:

```text
src/
  core/
    types.ts        # Versioned domain entities (DATA_FORMAT_VERSION = 1)
    exam.ts         # Pure exam helpers: totals, grade boundaries, persisted deadline timing
    marking.ts      # Pure deterministic marking engine (choice, partial credit, tolerances, blanks, multi-part)
    schemas.ts      # Worker JSON schemas, draft conversion, rubric bounds clamping & exam validation
    analytics.ts    # Beta-Bernoulli recency-weighted mastery, coverage, retention, readiness & prioritisation
    prompts.ts      # Generation, extraction & marking prompts with XML prompt-injection escaping
    state.ts        # Default settings, v0→v1 migrations, versioned examharness-export JSON bundle
    dto.ts          # Client/agent projection & active-attempt solution/rubric redaction
    fixtures.ts     # Synthetic Computer Systems MCQ (25 Q / 100 marks) and Mixed (50 marks) fixtures
  backend/
    host.ts         # Type-only structural declarations matching LearnHarness Plugin API v1 (SDK 1.0.0)
    store.ts        # Atomic JSON store (temp file + fsync + rename) + per-document Markdown storage
    service.ts      # RPC operations, worker dispatch/reconciliation, overdue auto-submission & evidence sync
    agent-tools.ts  # Additive instructions & 7 examharness_* tools for teacher, practice & prober agents
    index.ts        # CommonJS backend activate(ctx) entry point
  frontend/
    dom.ts          # Signal-scoped DOM & controlled ctx.ui widget helpers
    overview.ts     # Overview dashboard
    subjects.ts     # Subject, syllabus, knowledge-graph picker & document ingestion UI
    library.ts      # Exam Library, 10-type Question Editor, AI Generation & Import Review UI
    runner.ts       # Practice launcher & Distraction-Minimised Examination Environment
    results.ts      # Results breakdown, question review, manual override & audit trail UI
    analytics-view.ts # Five-quantity analytics, SVG trajectory, interval bars & prerequisite diagnostics
    settings-view.ts  # Native settings rows, model/thinking pickers & JSON export/import
    styles.css      # Light/dark theme CSS using LearnHarness design tokens
    index.ts        # ES module frontend activate(ctx) entry point
```

## 2. LearnHarness Host Integration

- **Frontend (`dist/main.js`)**: Registers view `examharness`, action `open-examharness` (placed in `sidebar` and `graph` with declarative keyboard shortcut scope `'app'`), and dedicated settings via `ctx.registerSettings`. Uses controlled `ctx.ui` widgets (`mountButton`, `mountBadge`, `mountMarkdown`, `mountKnowledgePicker`, `mountModelPicker`, `mountThinkingPicker`, `mountSettingsRows`, `openDialog`) scoped to per-mount `AbortSignal`s.
- **Document Conversion**: Browser `File` uploads are converted on the frontend via `ctx.documents.toMarkdown(file, { signal })` and persisted by the backend under `<dataDirectory>/documents/<uuid>.md`.
- **Backend (`dist/backend.cjs`)**: Registers three durable result workers via `ctx.workers.register`:
  1. `examharness-generate-exam-v1`
  2. `examharness-extract-paper-v1`
  3. `examharness-mark-answer-v1`
  On server restart or reactivation, `service.reconcile()` inspects `ctx.workers.list()`, applies completed worker outputs, marks interrupted jobs as retryable, and auto-submits any timed `exam`-mode attempt whose persisted `deadline` has passed.
- **Knowledge Graph (`ctx.learning.graph()`)**: Reads `propositions`, `logicalEdges` (premise → conclusion prerequisite chains), `sessions` and `nodeSessions` without mutating core graph files.
- **Teaching Agents (`ctx.registerInstructions`, `ctx.registerTools`)**: Exposes `examharness_list_subjects`, `examharness_get_revision_priorities`, `examharness_get_exam_history`, `examharness_get_attempt_results`, `examharness_recommend_practice`, `examharness_create_examination`, and `examharness_generate_questions`.

## 3. Integrity & Security Invariants

1. **Frozen Attempt Snapshots & Non-Destructive Versioning**: Starting an attempt clones and freezes `ExamVersion` onto `ExamAttempt.exam`. Editing an exam that already has attempts appends a new `ExamVersion` (`versionNumber + 1`), leaving all historical attempts reproducible.
2. **Backend Solution Redaction**: `sanitiseAttempt()` strips `correctOptionIds`, numerical `answer`/tolerances, `blanks`, `exactAnswers`, `explanation`, `rubric` and (in `exam` mode) `hint` before returning state to the frontend. Active exams are also locked in Exam Library and refused by `examharness_get_attempt_results` and mark-scheme `read-document`.
3. **Programmatic Marking Bounds**: `validateMarking()` recomputes total marks from rubric criterion awards when criteria match the question maximum, clamps every value to `[0, max]`, drops unknown concept IDs, and flags `provisional: true`.
4. **No Arbitrary Code Execution or Raw HTML Injection**: Programming responses are evaluated statically against rubrics (`child_process`, `eval`, `new Function`, and `.innerHTML` are enforced absent by `scripts/lint.mjs`).

## 4. Mastery & Prioritisation Statistical Model

For each topic or concept with assessment evidence items $\{(s_i, t_i)\}$ ($s_i \in [0, 1]$):

- **Recency weight**: $w_i = 1$ for items within the last 24 hours, decaying exponentially thereafter with configurable half-life $H$ (`evidenceHalfLifeDays`, default 30):
  $$w_i = 0.5^{\max(0, \text{ageDays}_i - 1) / H}$$
- **Beta posterior**: Uniform $\text{Beta}(1, 1)$ prior updated by weighted pseudo-counts $\alpha = 1 + \sum w_i s_i$, $\beta = 1 + \sum w_i (1 - s_i)$, posterior mean $\mu = \alpha / (\alpha + \beta)$, and 90% credible interval approximated from $\sigma = \sqrt{\mu(1-\mu)/(\alpha + \beta + 1)}$ clamped to $[0, 1]$.
- **Insufficient-evidence gate**: Whenever $\sum w_i < N_{\min}$ (`minEvidence`, default 3), `status` is `'insufficient'` and no point estimate is shown.
- **Five distinct quantities**: Syllabus Coverage, Observed Mean, Estimated Mastery, Longitudinal Retention ($\ge 21\text{d}$ vs $< 21\text{d}$ on shared topics) and Examination Readiness (gated on $\ge 60\%$ topic coverage) are computed and displayed separately.

## 5. Portable JSON Export Format (`examharness-export` v1)

Exports produced by `export-data` follow this documented top-level structure:

```json
{
  "format": "examharness-export",
  "formatVersion": 1,
  "exportedAt": "2026-12-08T00:00:00.000Z",
  "plugin": { "id": "examharness", "version": "0.1.0" },
  "subjects": [],
  "documents": [],
  "exams": [],
  "attempts": [],
  "evidence": []
}
```

Imports validate `format`, `formatVersion`, array collections and record identifiers via `parseExport()` and merge non-destructively by record ID via `mergeExport()`.

# ExamHarness — Examination Preparation Plugin for LearnHarness

**ExamHarness** is an open-source community plugin for [LearnHarness](https://github.com/amosblomqvist/learnharness) (`minAppVersion: 0.8.0`, Plugin API v1) that bridges the gap between acquiring knowledge and demonstrating mastery under formal academic examination conditions.

It combines realistic mock examinations, syllabus and past-paper management, hybrid deterministic and rubric-based AI marking, and transparent statistical mastery estimation integrated directly with your LearnHarness knowledge graph and teaching agents.

---

## Supported Features

- **Dedicated Native View & Eight-Tab Workspace**: `Overview`, `Subjects`, `Exam Library`, `Chatbot`, `Practice`, `Results`, `Analytics` and `Settings`, styled natively with LearnHarness design tokens in both light and dark modes, plus Sidebar, Graph and Keyboard Shortcut actions.
- **Subjects & Syllabus Management**: Configure examination dates, target grades, custom grade boundaries, syllabus topics with relative weightings and learning objectives, and linked LearnHarness knowledge-graph propositions (`ctx.ui.mountKnowledgePicker`).
- **Syllabus Gaps & Teaching**: Use **Identify syllabus elements not covered** inside a subject. The subject’s Syllabus gaps section lists missing, partially covered and unknown learning objectives. Each **Learn this** button opens a new native teaching page with a prompt for that exact syllabus element. Reports are saved locally and reused while the syllabus, documents and knowledge graph remain unchanged; clicking **Identify syllabus elements not covered** again refreshes the analysis.
  The button starts its check in the background without opening a popup. Results and **Learn this** actions appear inline under **Syllabus gaps** on Overview and subject detail pages. Navigating away leaves the check running; returning reconnects to active work, completed results are saved automatically, and progress bars update when they are ready.
- **Graph connections**: In **ExamHarness Settings → Whole-graph connections**, click **Find connections and dependencies**. One model request reviews the entire graph. Accepted implications are saved directly using existing concept IDs, avoiding a second extraction model that could discard them. A native format-v1 adapter checks the format and current graph, rejects invalid IDs, duplicates and cycles, appends reasoning-chain assertions and source provenance, and verifies the saved chains. It refuses unknown graph formats. Learning prerequisites remain advisory because they do not establish logical entailment. The status reports verified additions and existing chains. Model judgement determines semantic correctness; a graph exceeding the model context window can fail. The operation and report survive navigation while the plugin remains loaded.
- **Already-known topics**: Check individual topics or Select all to save knowledge coverage overrides. Click **Add already known concepts to the graph** to expand every selected topic into substantive knowledge propositions covering its objectives, definitions, rules, mechanisms and required prerequisites, using available subject documents and established subject knowledge. These propositions pass through LearnHarness’s native knowledge extractor and semantic auditor, which reuses existing concepts and merges new ones. New graph source labels use readable subject and topic names. Concept coverage and deduplication depend on model judgement; this does not guarantee exhaustive coverage. This uses the host’s configured extraction models. Import errors preserve your selections for retry; partially completed imports may already have added some concepts. Successful imports automatically link their new and reused concepts to the subject and the corresponding syllabus topics using native source provenance, preserving existing links. Successful files are linked even if another file in the batch fails. Unchecking does not delete shared graph concepts.
- **Syllabus Progress Bars**: Overview, subject summaries and subject pages show knowledge coverage alongside assessment coverage. Knowledge progress counts fully covered learning objectives (or topics without objectives); partial, missing and unknown elements remain separate. Unchecked or outdated knowledge coverage is labelled **Not checked yet**. Assessment progress counts topics with marked questions. Inline gap reports include progress bars, and completing a coverage check refreshes the page’s bars immediately.
- **Document & Past-Paper Ingestion**: Convert local PDF, Markdown and plain-text past papers, mark schemes, examiner reports, lecture slides and syllabuses via LearnHarness’s deterministic `ctx.documents.toMarkdown` converter with SHA-256 duplicate detection, source locators and mandatory structured extraction review before saving.
- **AI-Generated & Question-Bank Examinations**: Generate novel syllabus-, concept- and document-grounded mock examinations (or assemble deterministically from your existing subject question bank without model calls) across configurable question counts, total marks, durations, difficulty tiers, cognitive levels (`recall` through `synthesis`), negative marking and custom instructions.
- **Ten Question Formats**:
  1. Single-answer multiple choice (`single-choice`)
  2. Multiple-answer multiple choice with optional proportional partial credit (`multiple-choice`)
  3. True or false (`true-false`)
  4. Numerical answers with absolute and relative tolerances (`numerical`)
  5. Short written answers with optional deterministic exact-match list (`short-text`)
  6. Extended written answers (`extended-text`)
  7. Mathematical expressions (`math-expression`)
  8. Programming questions (`programming`, static rubric evaluation)
  9. Fill-in-the-blank questions (`fill-blank`)
  10. Multi-part structured questions (`multi-part`)
- **Distraction-Minimised Examination Environment**:
  - **Examination mode**: Fixed duration derived from persisted timestamps, automatic submission on expiry, no hints or immediate feedback, frozen examination snapshot, and backend-enforced solution/rubric redaction until submission.
  - **Practice mode**: Optional timer, per-question *Check Answer*, optional hints, configurable retries and immediate explanations.
  - **Targeted revision mode**: Automatically selects questions targeting weak topics/concepts and previously missed items.
  - Survives LearnHarness restarts and interruptions without losing answers or remaining time.
- **Hybrid Marking Engine & Manual Audit Trail**:
  - **Deterministic marking** for choice, true/false, numerical, fill-blank, exact short-text/math answers and unanswered items — zero unnecessary LLM calls.
  - **AI-assisted rubric marking** via `ctx.workers` using your configured LearnHarness model, programmatic criterion summation and bounds clamping, prompt-injection delimiters, explicit provisional-mark labelling, retryable marking jobs, and manual mark overrides with a timestamped audit trail.
- **Transparent Analytics & Knowledge-Graph Integration**:
  - Explicitly separates **Syllabus Coverage**, **Observed Performance**, **Estimated Mastery** (recency-weighted Beta-Bernoulli posterior with 90% credible intervals and minimum effective sample size guards), **Longitudinal Retention** and **Examination Readiness**.
  - Traverses `ctx.learning.graph().logicalEdges` to detect **foundational prerequisite weaknesses** (weak concepts that are premises for downstream weak concepts) and highlights discrepancies between existing teaching sessions and low examination scores with 1-click navigation (`ctx.app.openSession`).
- **Teaching Agent Integration**: Contributes seven `examharness_*` tools and additive instructions to LearnHarness `teacher`, `practice` and `prober` agents while blocking access to solutions and rubrics during active examination attempts.
- **Included Fixtures & Portable Data**: Ships two synthetic **Computer Systems** examinations (a 25-question / 100-mark / 120-minute MCQ paper across 9 topics, and a 50-mark mixed numerical, written, programming and multi-part paper) plus documented `examharness-export` v1 JSON export and import.

---

## Generate subjects and exams with the chatbot

Open **Chatbot**, paste your syllabus or notes, and describe what you want: “Create a Biology subject from these notes and generate a 20-question, 45-minute mock exam.” Drop PDF, Markdown, or text files into the message box, or use **Attach**. Press Ctrl/Cmd + Enter or **Send**. Generation uses your configured LearnHarness model and may incur provider costs.

Describe which subject to create or update in your message. When opened from a subject, the chat uses that subject and its saved documents as context. Attached files are saved as grounding documents when material is generated. Successful replies link to the generated subjects and examinations in the Exam Library.

Use **Cancel** to stop an active request. Failed requests display an error; send a new message to retry. Clearing chat history preserves saved subjects, documents, and exams.

## Installation

### Option A — Build and install from outside the plugins directory

1. In LearnHarness, open **Settings → Community plugins**, exit Restricted mode, and note your `<plugins-directory>` path (for example `~/Library/Application Support/LearnHarness/data/plugins` on macOS).
2. From this repository, install build dependencies and run the portable local installer:

```sh
npm ci
npm run install:local -- "<plugins-directory>"
```

3. In LearnHarness **Settings → Community plugins**, click **Refresh** and enable **ExamHarness**. (When updating already-loaded plugin code, restart LearnHarness after running `install:local`; sibling `data/` is preserved.)

### Option B — Clone directly inside `<plugins-directory>`

```sh
git clone <repository-url> "<plugins-directory>/examharness"
cd "<plugins-directory>/examharness"
npm ci
npm run build
```

### Option C — Install a prebuilt release archive

Run `npm run package` to emit `releases/examharness-<version>.zip` (containing `examharness/dist/*`), or extract a release ZIP so its built files occupy `<plugins-directory>/examharness/dist/manifest.json` alongside `main.js`, `backend.cjs` and `styles.css`.

---

## Privacy, Security & Integrity Notes

- **Local-only storage**: All subjects, imported Markdown documents, examinations, attempts and evidence records live inside your local LearnHarness plugin data directory (`ctx.dataDirectory`). No external account, hosted backend, separate API key or telemetry exists.
- **Model usage & cost**: AI examination generation, past-paper structured extraction and semantic marking use your existing LearnHarness model configuration (`ctx.workers` / `ctx.inference.catalog()`) and may incur usage cost with your configured provider. Unrelated documents are never sent; grounding documents are scoped to the selected subject and size-bounded.
- **Untrusted content & code safety**: Imported documents and student answers are wrapped in escaped data delimiters and treated as untrusted input. Student or model-generated programming answers are **never** executed on the host machine.
- **Provisional AI marks & self-study scope**: AI-assisted marks are provisional estimates rather than authoritative academic grades and can always be overridden manually. Examination mode is a self-study simulation, not a locked-down proctoring system.

---

## Host API Limitations & Scope Boundaries

- **Read-only knowledge graph (`ctx.learning`)**: LearnHarness Plugin API v1 intentionally provides read-only access to core learning records and the knowledge graph. ExamHarness links directly to existing graph propositions, reads `logicalEdges` prerequisites and opens linked native teaching sessions (`ctx.app.openSession`), while storing derived `AssessmentEvidence` in ExamHarness’s own atomic JSON store in the plugin store. Whole-graph connection review additionally uses a narrowly scoped native format-v1 writer to save validated reasoning chains and source provenance; this is a version-specific filesystem adapter, not a write method in the public Plugin API.
- **Starting new native sessions**: Plugin API v1 exposes navigation, but no session-creation method. **Learn this** uses LearnHarness’s same-origin `POST /api/chats` route and `lh.openingPrompt.<id>` session-storage handoff, then navigates with `ctx.app.openSession(id)`. This bridge depends on those host conventions and keeps long prompts out of URLs. Creation or prompt-storage failures leave the report open with an error.
- **PDF conversion without OCR**: `ctx.documents.toMarkdown` uses LearnHarness’s deterministic PDF text extractor (up to 25 MiB / 1,000 pages / 2 MiB Markdown, one active conversion at a time) and does not perform OCR on scanned image-only PDFs or transfer embedded raster diagrams to workers.
- **Deferred specialist question types**: Diagram drawing, interactive code execution sandboxes, table completion, drag-and-drop matching/ordering and image-hotspot questions are intentionally omitted in `0.1.0` in favour of reliable, well-tested support across the 10 core academic question types.

---

## Troubleshooting

- **"No model is configured in LearnHarness"**: Configure a default or strong/cheap model slot in LearnHarness **Settings → Agent → Models**, or pick an explicit model override in **ExamHarness → Settings**.
- **Document import busy or refused**: LearnHarness allows one `documents.toMarkdown` conversion at a time across plugins and refuses image-only scanned PDFs (no OCR) or files over 25 MiB. Convert scanned papers with external OCR first.
- **Changes not appearing after rebuild**: Click **Refresh** in **Settings → Community plugins** for first discovery, and restart LearnHarness after updating an already-enabled plugin.

---

## Development Workflow

Requires **Node.js ≥ 22.18**.

```sh
npm ci
npm run typecheck   # Strict TypeScript check (tsc --noEmit)
npm run lint        # Manifest & static security/DOM safety lint
npm test            # Node built-in test runner over tests/*.test.ts
npm run build       # Bundle dist/main.js, dist/backend.cjs, dist/styles.css, dist/manifest.json
npm run check       # Run typecheck + lint + test + build
npm run package     # Build community-catalog compatible ZIP in releases/
npm run release     # Check, package and publish the committed version with GitHub CLI
```

See [docs/architecture.md](./docs/architecture.md) for architectural and data-format details, and [CONTRIBUTING.md](./CONTRIBUTING.md) for contribution guidelines.

---

## Licence

Licensed under the **GNU Affero General Public License v3.0 only (`AGPL-3.0-only`)**, matching LearnHarness and its official plugins. See [LICENSE](./LICENSE).

### Watching workers

Expand **Worker activity** below the ExamHarness navigation to watch chatbot, exam generation, paper extraction, marking and syllabus coverage workers. The panel refreshes every second and shows each worker’s status, completed turns, current reported activity and any error. Active workers appear first, followed by up to 20 recent finished workers retained by LearnHarness. Monitoring stops when the view closes.

The LearnHarness worker API exposes activity metadata, not private model thinking or a token-by-token reasoning stream. The panel displays the activity the host provides; it may remain unchanged during a long model request.

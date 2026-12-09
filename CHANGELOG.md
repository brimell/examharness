# Changelog

All notable changes to **ExamHarness** are documented in this file.

## [0.1.23] - 2026-12-09

- Save validated graph connection results directly to native format-v1 assertions, verify additions, and avoid a second model extraction that could discard every chain.

## [0.1.22] - 2026-12-09

- Use a fresh source for each connection import and report when no chains are added.

## [0.1.21] - 2026-12-09

- Review graph connections in a single whole-graph request.

## [0.1.19] - 2026-12-09

- Include the full knowledge graph when extracting current knowledge.

## [0.1.18] - 2026-12-09

### Fixed

- Keep the current page open when starting knowledge extraction.

## [0.1.0] - 2026-12-08

### Added

- Initial community plugin release targeting LearnHarness `0.8.0` (Plugin API v1).
- Native seven-tab ExamHarness workspace (`Overview`, `Subjects`, `Exam Library`, `Practice`, `Results`, `Analytics`, `Settings`), dedicated plugin Settings page, and Sidebar/Graph/Keyboard actions.
- Subject management with examination dates, target grades, validated grade boundaries, weighted syllabus topics, learning objectives, and native LearnHarness knowledge-graph concept linking (`mountKnowledgePicker`).
- Academic document and past-paper ingestion via `ctx.documents.toMarkdown` (PDF, Markdown, plain text) with SHA-256 duplicate detection, structured worker extraction (`examharness-extract-paper-v1`), and mandatory user review before saving.
- AI-generated examinations (`examharness-generate-exam-v1`) and deterministic question-bank paper assembly across 10 question types (`single-choice`, `multiple-choice`, `true-false`, `numerical`, `short-text`, `extended-text`, `math-expression`, `programming`, `fill-blank`, `multi-part`).
- Distraction-minimised examination runner supporting Examination, Practice, and Targeted Revision modes with persisted timestamp deadlines, automatic expiry submission, per-question time tracking, debounced auto-save, and backend solution redaction.
- Hybrid deterministic and AI-assisted rubric marking (`examharness-mark-answer-v1`) with programmatic bounds clamping, retryable failed/interrupted jobs, provisional AI mark labelling, and manual mark overrides with an immutable audit trail.
- Statistical analytics dashboard distinguishing syllabus coverage, observed performance, recency-weighted Beta posterior mastery (with 90% intervals and insufficient-evidence thresholds), retention, readiness, foundational prerequisite weaknesses (`logicalEdges`), and recurring misconceptions.
- Seven `examharness_*` tools and additive instructions for LearnHarness `teacher`, `practice`, and `prober` agents with active-exam solution protection.
- Versioned data model (`v1`), `v0 → v1` migration support, atomic disk persistence, `examharness-export` v1 JSON export/import, and two synthetic Computer Systems example examinations.

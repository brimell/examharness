# Contributing to ExamHarness

Thank you for helping improve ExamHarness for the LearnHarness community.

## Engineering Guidelines

1. **Public Plugin APIs Only**: Use only documented LearnHarness Plugin API v1 contracts (`ctx.ui`, `ctx.documents`, `ctx.learning`, `ctx.inference`, `ctx.workers`, `ctx.registerTools`, `ctx.registerInstructions`). Never import private host runtime modules or mutate core learning files.
2. **Strict TypeScript & Zero Unnecessary Dependencies**: Keep runtime dependencies empty where Node built-ins and host controls suffice. All source and tests must pass `npm run typecheck` (`strict: true`, `noUncheckedIndexedAccess: true`) and `npm run lint`.
3. **Academic & Security Rigour**:
   - Never fabricate assessment results, mastery numbers, mark schemes, or source references.
   - Never execute arbitrary student or model-generated code on the host (`child_process`, `eval`, `new Function` are forbidden).
   - Never inject unsanitised HTML (`.innerHTML` is forbidden; use DOM text nodes or `ctx.ui.mountMarkdown`).
   - Treat imported documents and student responses as untrusted data wrapped in escaped XML delimiters.
   - Redact answers and rubrics whenever an examination attempt is `in-progress`.
4. **Light & Dark Theme Compatibility**: Style layout using LearnHarness CSS custom properties (`--foreground`, `--background`, `--border`, `--muted`, `--muted-foreground`, `--destructive`, `--ring`, `--font-ui`, `--font-prose`, `--font-mono`).

## Verification Checklist Before Opening a Pull Request

Run the full verification suite locally:

```sh
npm ci
npm run check
npm run package
```

Ensure new marking rules, schema validations, migrations, or worker recovery paths include deterministic unit or integration tests under `tests/`.

## Licensing

By contributing to ExamHarness, you agree that your contributions will be licensed under `AGPL-3.0-only` (see [LICENSE](./LICENSE)). Do not submit copyrighted university examination papers; use synthetic questions for fixtures and tests.

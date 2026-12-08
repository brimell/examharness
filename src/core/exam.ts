import type { ExamAttempt, ExamVersion, GradeBoundary, Millis, Question } from './types.ts';

/** All top-level questions of an exam, in order. */
export function questionsOf(exam: ExamVersion): Question[] {
  return exam.sections.flatMap(s => s.questions);
}

export function questionMarks(question: Question): number {
  return question.type === 'multi-part' ? question.parts.reduce((n, p) => n + questionMarks(p), 0) : question.marks;
}

export function examMaxMarks(exam: ExamVersion): number {
  return questionsOf(exam).reduce((n, q) => n + questionMarks(q), 0);
}

/**
 * Grade for a percentage given boundaries. Boundaries are evaluated from the highest
 * threshold down; returns null when no boundaries are configured or none is met.
 */
export function gradeFor(percent: number, boundaries: GradeBoundary[]): string | null {
  const sorted = [...boundaries].filter(b => Number.isFinite(b.minPercent)).sort((a, b) => b.minPercent - a.minPercent);
  for (const boundary of sorted) if (percent >= boundary.minPercent - 1e-9) return boundary.grade;
  return null;
}

export function percentOf(awarded: number, max: number): number | null {
  if (!(max > 0)) return null;
  return Math.round((awarded / max) * 1000) / 10;
}

/** Validate boundaries: unique grades, percentages within 0-100, unique thresholds. Returns an error message or null. */
export function validateBoundaries(boundaries: GradeBoundary[]): string | null {
  const grades = new Set<string>(), thresholds = new Set<number>();
  for (const b of boundaries) {
    if (!b.grade.trim()) return 'Grade names must not be blank.';
    if (!Number.isFinite(b.minPercent) || b.minPercent < 0 || b.minPercent > 100) return 'Boundary percentages must be between 0 and 100.';
    if (grades.has(b.grade)) return `Duplicate grade "${b.grade}".`;
    if (thresholds.has(b.minPercent)) return `Two grades share the threshold ${b.minPercent}%.`;
    grades.add(b.grade); thresholds.add(b.minPercent);
  }
  return null;
}

/**
 * Remaining time computed from persisted timestamps, never from a running client timer.
 * Returns null for untimed attempts.
 */
export function remainingMs(attempt: Pick<ExamAttempt, 'deadline' | 'submittedAt'>, now: Millis): number | null {
  if (attempt.deadline === null) return null;
  const reference = attempt.submittedAt ?? now;
  return Math.max(0, attempt.deadline - reference);
}

export function isExpired(attempt: Pick<ExamAttempt, 'deadline' | 'status'>, now: Millis): boolean {
  return attempt.status === 'in-progress' && attempt.deadline !== null && now >= attempt.deadline;
}

export function deadlineFor(startedAt: Millis, durationMinutes: number | null): Millis | null {
  if (durationMinutes === null || !(durationMinutes > 0)) return null;
  return startedAt + Math.round(durationMinutes * 60_000);
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  const mm = String(m).padStart(2, '0'), ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Find a question (including multi-part children) by ID. */
export function findQuestion(exam: ExamVersion, id: string): Question | undefined {
  const visit = (qs: Question[]): Question | undefined => {
    for (const q of qs) {
      if (q.id === id) return q;
      if (q.type === 'multi-part') { const found = visit(q.parts); if (found) return found; }
    }
    return undefined;
  };
  return visit(questionsOf(exam));
}

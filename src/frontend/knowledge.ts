import type { AppSnapshot } from '../core/dto.ts';
import type { Subject } from '../core/types.ts';
import type { UiHelpers } from './dom.ts';

/** Report syllabus gaps in the chatbot, scoped explicitly to one or all subjects. */
export function syllabusCoverageButton(
  parent: HTMLElement, ui: UiHelpers, signal: AbortSignal, subject?: Subject,
): void {
  ui.button(parent, 'Identify syllabus elements not covered', async () => {
    const scope = subject
      ? `Check only the existing subject with ID ${subject.id} (${subject.name}).`
      : 'Check ALL existing subjects, regardless of the selected subject or previous conversation. Report results separately for each subject.';
    const result = await ui.mutate<{ state: AppSnapshot; messageId: string }>('send-chat-message', {
      text: `Identify syllabus elements not covered. ${scope} Compare each syllabus topic and learning objective against the available knowledge-graph propositions and subject documents. Identify missing or partially covered elements, cite the available evidence for coverage, and suggest what to study or add for each gap. Distinguish knowledge/material coverage from assessment coverage: a topic not yet assessed is not necessarily missing from the learning materials. Do not infer a gap solely from missing concept links. If the syllabus or evidence is missing, incomplete or truncated, state the limitation and mark coverage as unknown rather than claiming a confirmed gap or complete coverage. This is a read-only analysis: do not create or modify subjects, links, documents or examinations.`,
      subjectId: subject?.id ?? null,
      includeSubjectDocuments: true,
    }, signal);
    if (result) ui.navigate({ tab: 'chatbot', subjectId: subject?.id ?? null });
  }, signal);
}

/** Start concept matching in the chatbot so progress and results remain visible. */
export function knowledgeExtractionButton(
  parent: HTMLElement, ui: UiHelpers, signal: AbortSignal, subject?: Subject,
): void {
  ui.button(parent, 'Extract current knowledge', async () => {
    const scope = subject
      ? `Only update the existing subject with ID ${subject.id} (${subject.name}).`
      : 'Check ALL existing subjects, regardless of the selected subject or previous conversation.';
    const result = await ui.mutate<{ state: AppSnapshot; messageId: string }>('send-chat-message', {
      text: `Extract current knowledge: automatically match and link relevant existing knowledge-graph propositions to the Associated Knowledge-Graph Concepts for subjects and their syllabus topics. ${scope} Preserve existing links and syllabus details. Use only supplied proposition IDs and do not force unrelated matches. Do not create subjects or examinations. Summarise the links added and any subjects with no suitable matches.`,
      subjectId: subject?.id ?? null,
      includeSubjectDocuments: true,
    }, signal);
    if (result) ui.navigate({ tab: 'chatbot', subjectId: subject?.id ?? null });
  }, signal);
}

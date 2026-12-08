import type { AppSnapshot } from '../core/dto.ts';
import type { Subject } from '../core/types.ts';
import type { UiHelpers } from './dom.ts';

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

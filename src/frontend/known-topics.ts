import type { Subject, SyllabusTopic } from '../core/types.ts';

/** Use the host's extractor/auditor/merger rather than writing graph ledgers. */
export async function importKnownTopics(subject: Subject, topics: SyllabusTopic[], signal: AbortSignal): Promise<void> {
  const added = topics.filter(topic => topic.alreadyKnown && !subject.topics.find(previous => previous.id === topic.id)?.alreadyKnown);
  if (!added.length) return;
  const form = new FormData();
  for (const topic of added) {
    const text = [
      `# ${subject.name}: ${topic.name}`,
      'Source: the learner marked this syllabus topic as already known in ExamHarness. This is self-reported knowledge, not an assessment result.',
      topic.description,
      ...topic.learningObjectives.map(objective => `- ${objective}`),
    ].filter(Boolean).join('\n\n');
    // Stable, safe source identities let the host reuse provenance on retries.
    const identity = (value: string) => encodeURIComponent(value).replaceAll('%', '_');
    const filename = `examharness-known-${identity(subject.id)}-${identity(topic.id)}.md`;
    form.append('files', new File([text], filename, { type: 'text/markdown' }));
  }
  const response = await fetch('/api/graph/import', { method: 'POST', body: form, signal });
  if (!response.ok) throw new Error(`Could not add known topics to the knowledge graph (${response.status}). Please try again.`);
  const data: unknown = await response.json();
  if (!data || typeof data !== 'object' || !('results' in data) || !Array.isArray(data.results) || data.results.length !== added.length) {
    throw new Error('The knowledge import returned an incomplete result. Please try again.');
  }
  const failedIndex = data.results.findIndex((result: unknown) => !result || typeof result !== 'object' || !('ok' in result) || result.ok !== true);
  if (failedIndex >= 0) {
    const failed: unknown = data.results[failedIndex];
    const detail = typeof failed === 'object' && failed && 'error' in failed && typeof failed.error === 'string' ? failed.error : 'Please try again.';
    throw new Error(`Could not add all known topics to the knowledge graph. ${detail}`);
  }
}

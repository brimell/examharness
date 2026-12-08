import type { Subject, SyllabusTopic } from '../core/types.ts';

/** Use the host's extractor/auditor/merger rather than writing graph ledgers. */
export async function importKnownTopics(subject: Subject, topics: SyllabusTopic[], signal: AbortSignal, prepare: (topic: SyllabusTopic) => Promise<{ markdown: string }>, onProgress?: (message: string) => void): Promise<void> {
  const added = topics.filter(topic => topic.alreadyKnown);
  if (!added.length) return;
  const form = new FormData();
  for (const [index, topic] of added.entries()) {
    onProgress?.(`Preparing concepts ${index + 1}/${added.length}: ${topic.name}`);
    const prepared = await prepare(topic);
    if (!prepared.markdown?.trim()) throw new Error(`No concepts were prepared for ${topic.name}.`);
    const text = `# ${subject.name}: ${topic.name}\n\n${prepared.markdown}`;
    // The native graph uses the filename as its visible source/cluster label.
    const readable = (value: string) => value.replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90) || 'Syllabus';
    const filename = `${readable(subject.name)} — ${readable(topic.name)}.md`;
    form.append('files', new File([text], filename, { type: 'text/markdown' }));
  }
  onProgress?.(`Importing ${added.length} prepared topics into the graph; checking existing concepts…`);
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

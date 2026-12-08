import type { GraphSnapshotLite } from '../backend/host.ts';
import type { Subject, SyllabusTopic } from './types.ts';

/** Shared with the importer so source matching uses the exact native filename. */
export function knownTopicFilename(subject: Pick<Subject, 'name'>, topic: Pick<SyllabusTopic, 'name'>): string {
  const readable = (value: string) => value.replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90) || 'Syllabus';
  return `${readable(subject.name)} — ${readable(topic.name)}.md`;
}

/** Merge native import provenance into the latest subject without replacing other edits. */
export function linkImportedTopics(subject: Subject, topicIds: string[], graph: GraphSnapshotLite): void {
  const selected = new Set(topicIds);
  const subjectLinks = new Set(subject.conceptIds);
  for (const topic of subject.topics) {
    if (!selected.has(topic.id)) continue;
    const filename = knownTopicFilename(subject, topic);
    const sources = new Set(Object.entries(graph.fileSources ?? {}).filter(([, path]) => path === filename).map(([id]) => id));
    const topicLinks = new Set(topic.conceptIds);
    for (const node of graph.propositions) {
      const provenance = [...(graph.nodeSessions?.[node.id] ?? []), ...(node.provenance ?? []).map(point => point.chatId)];
      if (!provenance.some(id => sources.has(id))) continue;
      topicLinks.add(node.id);
      subjectLinks.add(node.id);
    }
    topic.conceptIds = [...topicLinks];
  }
  subject.conceptIds = [...subjectLinks];
}

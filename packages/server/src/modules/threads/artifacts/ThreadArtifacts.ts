import type { ThreadArtifact } from '@azito/contract';
import type { SessionProposal } from '../../wiki/wikiViews';
import { ThreadError } from '../Thread';
import type { ArtifactReference, SqliteThreadArtifactRepository } from './SqliteThreadArtifactRepository';

const MAX_ARTIFACTS = 200;

interface Dated {
  artifact: ThreadArtifact;
  /** The number of what it was made from: settles the order of the same instant. */
  sourceId: number;
}

/** `datetime('now')` writes UTC without saying so; the other records are ISO 8601 already. */
function toIso(time: string): string {
  return new Date(time.includes('T') ? time : `${time.replace(' ', 'T')}Z`).toISOString();
}

/** Only a URL says which repository a pull request is in: a bare `#3` of two threads may be two of them. */
function isIdentified({ reference }: ArtifactReference): boolean {
  return reference.kind === 'pull_request' && reference.target.url !== null;
}

/** A pull request in several threads is one: the oldest of the sub-threads', where it was made. */
function withoutRepeatedPullRequests(references: ArtifactReference[], rootId: number): ArtifactReference[] {
  const kept = new Map<string, ArtifactReference>();
  for (const entry of references) {
    if (!isIdentified(entry)) continue;
    const before = kept.get(entry.key);
    if (!before || (before.reference.threadId === rootId && entry.reference.threadId !== rootId)) kept.set(entry.key, entry);
  }
  return references.filter((entry) => !isIdentified(entry) || kept.get(entry.key) === entry);
}

/** A page proposed several times is one: its latest proposal. */
function latestOfEachPage(proposals: SessionProposal[]): SessionProposal[] {
  const latest = new Map<string, SessionProposal>();
  for (const proposal of [...proposals].sort((a, b) => a.id - b.id)) {
    latest.set(`${proposal.scope.type === 'global' ? 'global' : proposal.scope.projectId}/${proposal.pageId}`, proposal);
  }
  return [...latest.values()];
}

function fromReference({ reference }: ArtifactReference): Dated {
  const { id, threadId, title, createdAt } = reference;
  const common = { threadId, at: toIso(createdAt) };
  const artifact: ThreadArtifact = reference.kind === 'pull_request'
    ? { ...common, kind: 'pull_request', referenceId: id, url: reference.target.url, ref: reference.target.ref, title }
    : { ...common, kind: 'reference', reference };
  return { artifact, sourceId: id };
}

/** Gathers what a thread made from the records of the database; nothing outside the hub is asked. */
export class ThreadArtifacts {
  constructor(
    private readonly repo: SqliteThreadArtifactRepository,
    private readonly proposalsOf: (sessionIds: number[]) => SessionProposal[],
  ) {}

  list(threadId: number): { artifacts: ThreadArtifact[]; total: number } {
    const threadIds = this.repo.family(threadId);
    if (threadIds.length === 0) throw new ThreadError('thread_not_found', `Thread ${threadId} does not exist`);
    const all = [
      ...withoutRepeatedPullRequests(this.repo.references(threadIds), threadId).map(fromReference),
      ...this.notes(threadIds),
      ...this.wikiPages(threadIds),
    ].sort((a, b) => b.artifact.at.localeCompare(a.artifact.at) || b.sourceId - a.sourceId);
    return { artifacts: all.slice(0, MAX_ARTIFACTS).map((entry) => entry.artifact), total: all.length };
  }

  private notes(threadIds: number[]): Dated[] {
    return this.repo.notes(threadIds).map(({ threadId, version, updatedAt }) => ({
      artifact: { kind: 'note', threadId, at: toIso(updatedAt), version },
      sourceId: threadId,
    }));
  }

  private wikiPages(threadIds: number[]): Dated[] {
    const threadOf = this.repo.conversationThreads(threadIds);
    return latestOfEachPage(this.proposalsOf([...threadOf.keys()])).map((proposal) => ({
      artifact: {
        kind: 'wiki',
        // Only conversations of these threads were asked about.
        threadId: threadOf.get(proposal.sessionId)!,
        at: proposal.decidedAt ?? proposal.createdAt,
        proposalId: proposal.id,
        scope: proposal.scope,
        pageId: proposal.pageId,
        title: proposal.title,
        status: proposal.status,
      },
      sourceId: proposal.id,
    }));
  }
}

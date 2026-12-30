import { expect, it } from 'vitest';
import { threadProjects } from './threadProjects';
import type { ThreadDetail } from './threadTypes';

const of = (projectId: number | null, conversations: [id: number, projectId: number][], subthreads: (number | null)[] = []) => threadProjects({
  projectId,
  conversationList: conversations.map(([id, project]) => ({ id, projectId: project })),
  subthreads: subthreads.map((project) => ({ projectId: project })),
} as ThreadDetail);

it('lists the thread, then the conversations made last first, then the subthreads, each project once', () => {
  expect(of(4, [[1, 7], [3, 9], [2, 4]], [null, 7, 5])).toEqual([4, 9, 7, 5]);
});

it('has nothing for a thread across projects with nothing in it', () => {
  expect(of(null, [], [null])).toEqual([]);
});

import { NO_SLUG, type IContentExtractor } from '../../llm/ContentExtractor';
import type { TaskTitles } from '../visibleTo';

/**
 * The slug of a task's branch name. A title that follows a chat's is what was said in it, and a branch leaves the hub with
 * its pull request: such a task's branch is named by its number alone.
 */
export async function generateTaskSlug(
  tasks: TaskTitles, extractor: Pick<IContentExtractor, 'generateSlug'>, task: { id: number; title: string },
): Promise<string> {
  return tasks.findOwnTitle(task.id) === null ? NO_SLUG : extractor.generateSlug(task.title);
}

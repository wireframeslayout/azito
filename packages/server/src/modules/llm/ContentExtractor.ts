import type { PaneQuestion } from './PaneClassifier';

export interface ExtractPlanResult {
  planMarkdown: string | null;
}

export interface ExtractQuestionsResult {
  questions: PaneQuestion[];
}

/** The slug of a branch name none could be made for. */
export const NO_SLUG = 'task';

export interface IContentExtractor {
  extractPlan(paneText: string): Promise<ExtractPlanResult>;
  extractQuestions(paneText: string): Promise<ExtractQuestionsResult>;
  generateSlug(title: string): Promise<string>;
}

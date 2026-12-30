import { useState } from 'react';
import type { ActionStore } from './actionStore';
import type { Draft } from './answerDrafts';
import { sameContent } from './draftAnswer';
import type { Row } from './listModel';
import { recommendTargets } from './recommend';

export interface RecommendResult {
  view: string;
  /** What was put, as it was put: anything done to the row since makes it another. */
  picked: { key: string; draft: Draft }[];
  toOpen: number;
}

/** Chooses the rest as recommended, and takes back what that chose and is still as it was put. */
export function useRecommend(store: ActionStore, rows: Row[], view: string) {
  const [result, setResult] = useState<RecommendResult | null>(null);
  // Said of the view it was done in only.
  if (result && result.view !== view) setResult(null);
  const found = recommendTargets(rows, store.getState());

  const apply = () => {
    const { targets, toOpen } = recommendTargets(rows, store.getState());
    if (targets.length === 0) return;
    const picked = targets.map(({ key, item, choice }) => {
      store.choose(item, choice.id);
      return { key, draft: store.getState().drafts[key] };
    });
    setResult({ view, toOpen, picked });
    store.announce('recommended', targets.length, toOpen);
  };

  const undo = () => {
    for (const { key, draft } of result?.picked ?? []) {
      if (store.getState().drafts[key] !== draft) continue;
      // Over what is kept: another tab may have written on it without this one being told.
      store.editDraft(key, (current) => (current && !sameContent(current, draft) ? current : null));
    }
    setResult(null);
  };

  return { available: found.targets.length, result, apply, undo, close: () => setResult(null) };
}

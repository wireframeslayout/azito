import { useState } from 'react';
import type { ActionStore } from './actionStore';
import type { Row } from './listModel';
import { recommendTargets } from './recommend';

export interface RecommendResult {
  view: string;
  picked: { key: string; rev: string; choiceId: string }[];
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
    for (const { item, choice } of targets) store.choose(item, choice.id);
    setResult({ view, toOpen, picked: targets.map(({ key, item, choice }) => ({ key, rev: item.rev, choiceId: choice.id })) });
    store.announce('recommended', targets.length, toOpen);
  };

  const undo = () => {
    for (const { key, rev, choiceId } of result?.picked ?? []) {
      const draft = store.getState().drafts[key];
      if (draft && draft.rev === rev && draft.choiceId === choiceId && !draft.comment && draft.holdId === null) store.setDraft(key, null);
    }
    setResult(null);
  };

  return { available: found.targets.length, result, apply, undo, close: () => setResult(null) };
}

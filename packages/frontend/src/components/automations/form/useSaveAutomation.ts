import { useState } from 'react';
import type { ApiError, AutomationUpdate, AutomationView } from '@azito/contract';
import { callApiWithStatus } from '../../../api/contractClient';
import type { AutomationDraft } from './draft';
import { bodyOf, isSavedAs } from './draft';

interface Refusal extends ApiError {
  code?: string;
  fields?: { field: string; code: string; message: string; value?: string }[];
  automation?: AutomationView;
}

export type SaveState =
  | { kind: 'idle' }
  | { kind: 'refused'; message: string; code?: string; fields: readonly NonNullable<Refusal['fields']>[number][] }
  /** Saved on another screen meanwhile: nothing of it is overwritten. */
  | { kind: 'conflict'; current: AutomationView }
  /** No answer to an update, which what is there shows did not arrive; or that cannot be read either. */
  | { kind: 'unsaved' }
  | { kind: 'unread' }
  /** No answer to a create: those of the same name that were not there before may be it. */
  | { kind: 'unknown'; candidates: AutomationView[] | null };

async function listOf(projectId: number): Promise<AutomationView[] | null> {
  try {
    const answer = await callApiWithStatus('GET /api/automations', { query: { projectId: String(projectId) } });
    return answer.status === 200 ? (answer.body as { automations: AutomationView[] }).automations : null;
  } catch {
    return null;
  }
}

/** Writes the form to the hub. `onSaved` is told what was written. */
export function useSaveAutomation(projectId: number, automationId: number | undefined, onSaved: (saved: AutomationView, sent: AutomationDraft) => void) {
  const [state, setState] = useState<SaveState>({ kind: 'idle' });
  const [saving, setSaving] = useState(false);

  const refusedBy = (body: Refusal): SaveState => ({
    kind: 'refused',
    message: body.error,
    code: body.code,
    fields: body.fields ?? [],
  });

  const create = async (draft: AutomationDraft): Promise<void> => {
    // Read first: what is there now is not what this send made.
    const before = await listOf(projectId);
    const known = new Set(before?.map((automation) => automation.id));
    try {
      const answer = await callApiWithStatus('POST /api/automations', { body: { ...bodyOf(draft), projectId } });
      if (answer.status === 201) return onSaved(answer.body as AutomationView, draft);
      if (answer.status < 500) return setState(refusedBy(answer.body as Refusal));
    } catch {
      // Whether it was made cannot be told: looked for below.
    }
    const after = await listOf(projectId);
    setState({ kind: 'unknown', candidates: after && after.filter((automation) => !known.has(automation.id) && automation.name === draft.name.trim()) });
  };

  /** No answer to an update: what is there now says whether it arrived. */
  const lookAfter = async (id: number, draft: AutomationDraft): Promise<void> => {
    try {
      const answer = await callApiWithStatus('GET /api/automations/:id', { params: { id: String(id) } });
      if (answer.status === 200) {
        const current = answer.body as AutomationView;
        if (current.rev > draft.rev!) return isSavedAs(current, draft) ? onSaved(current, draft) : setState({ kind: 'conflict', current });
        return setState({ kind: 'unsaved' });
      }
    } catch {
      // Neither came: nothing can be told.
    }
    setState({ kind: 'unread' });
  };

  const update = async (id: number, draft: AutomationDraft): Promise<void> => {
    try {
      const answer = await callApiWithStatus('PUT /api/automations/:id', {
        params: { id: String(id) }, body: { ...bodyOf(draft), maxParallel: draft.maxParallel!, rev: draft.rev! } as AutomationUpdate,
      });
      if (answer.status === 200) return onSaved(answer.body as AutomationView, draft);
      if (answer.status < 500) {
        const body = answer.body as Refusal;
        return setState(body.code === 'rev_conflict' && body.automation ? { kind: 'conflict', current: body.automation } : refusedBy(body));
      }
    } catch {
      // Whether it was saved cannot be told: looked for below.
    }
    await lookAfter(id, draft);
  };

  const save = (draft: AutomationDraft) => {
    if (saving) return;
    setSaving(true);
    setState({ kind: 'idle' });
    void (automationId === undefined ? create(draft) : update(automationId, draft)).finally(() => setSaving(false));
  };
  return { state, saving, save, reset: () => setState({ kind: 'idle' }) };
}

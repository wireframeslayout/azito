import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isValidModelId } from '@azito/shared';
import { callApiWithStatus } from '../../../api/contractClient';
import { useToast } from '../../../hooks/useToast';
import { outcomeOf } from '../../../lib/requestOutcome';
import type { FieldErrors } from './ExecutionProfileFields';
import {
  blankDraft, changeBody, createBody, differingFields, draftOf, modelFor, normalized, rebase,
  type DraftField, type ExecutionProfile, type Harness, type ProfileDraft,
} from './profileDraft';

/** The profile being edited, as the hub had it. */
interface Target {
  id: number;
  rev: number;
  name: string;
}

type Status =
  | { kind: 'editing'; message?: string }
  | { kind: 'stale'; current: ProfileDraft; mine: ProfileDraft }
  | { kind: 'unknown'; message?: string }
  | { kind: 'gone' };

/** Where the focus goes next: to what the hub answered (or the first field it refused), or to a field. */
export interface FocusRequest {
  seq: number;
  to: 'answer' | 'label' | 'name';
}

export interface ProfileFormOptions {
  /** A profile to edit, or null to add one that starts as `initial`. */
  profile: ExecutionProfile | null;
  initial: ProfileDraft;
  modelsOf: (harness: string) => readonly { id: string }[];
  /** The list of models could not be read: the name is typed by hand, with no list to say whether it can be used. */
  modelTyped: boolean;
  reload: () => Promise<ExecutionProfile[] | null>;
  onSaved: () => void;
}

interface Refusal {
  code?: string;
  argument?: string;
  reason?: string;
  current?: ExecutionProfile;
  issues?: { path: string }[];
}

const targetOf = ({ id, rev, name }: ExecutionProfile): Target => ({ id, rev, name });

/** What is entered in the dialog, and how each answer of the hub to saving it is taken. */
export function useProfileForm({ profile, initial, modelsOf, modelTyped, reload, onSaved }: ProfileFormOptions) {
  const { t } = useTranslation('settings');
  const { showToast } = useToast();
  const [target, setTarget] = useState<Target | null>(() => (profile ? targetOf(profile) : null));
  const [base, setBase] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [dropped, setDropped] = useState<string | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [status, setStatus] = useState<Status>({ kind: 'editing' });
  const [saving, setSaving] = useState(false);
  const [selectValid, setSelectValid] = useState(true);
  const [version, setVersion] = useState(0);
  const [focus, setFocus] = useState<FocusRequest>({ seq: 0, to: 'answer' });
  /** The harness the model was chosen for. */
  const [modelHarness, setModelHarness] = useState(initial.harness);
  /** What was changed here, kept through every change found elsewhere. */
  const [mine, setMine] = useState<DraftField[]>([]);

  const dirty = dropped !== null || differingFields(base, draft).length > 0;
  // The list says no while a custom name is empty or wrong, though the value is still the model from before.
  const modelValid = (modelTyped || selectValid) && (draft.model === '' || isValidModelId(draft.model.trim()));
  const blocked = dropped !== null || !modelValid;
  // Sent and not answered, or not known to have been saved: what is shown stays what was sent.
  const locked = saving || status.kind === 'unknown';

  const moveFocus = (to: FocusRequest['to']) => setFocus(({ seq }) => ({ seq: seq + 1, to }));

  const apply = (patch: Partial<ProfileDraft>) => {
    setDraft((old) => ({ ...old, ...patch }));
    const touched = Object.keys(patch);
    setErrors((old) => Object.fromEntries(Object.entries(old).filter(([field]) => !touched.includes(field))));
  };
  const change = (patch: Partial<ProfileDraft>) => {
    if (!locked) apply(patch);
  };
  const chooseModel = (model: string) => {
    if (locked) return;
    apply({ model });
    setDropped(null);
    setModelHarness(draft.harness);
  };
  const changeHarness = (harness: Harness) => {
    if (locked) return;
    const candidate = dropped ?? draft.model;
    const choice = harness === modelHarness ? { model: candidate, dropped: null } : modelFor(candidate, modelsOf(harness));
    apply({ harness, model: choice.model });
    setDropped(choice.dropped);
  };

  const succeed = (message: string) => {
    showToast(message);
    onSaved();
  };

  /** Goes on from `current`, keeping what was changed here. */
  const takeUpCurrent = (current: ExecutionProfile) => {
    const next = draftOf(current);
    // Already as entered (both screens made the same change): there is nothing to choose between.
    if (differingFields(next, normalized(draft)).length === 0) return succeed(t('executionProfiles.savedAlready'));
    const kept = [...new Set([...mine, ...differingFields(base, draft)])];
    const merged = rebase(kept, draft, next);
    // A model chosen for one harness can meet another one here.
    const chosenFor = kept.includes('model') ? modelHarness : next.harness;
    const choice = chosenFor === merged.harness ? { model: merged.model, dropped: null } : modelFor(merged.model, modelsOf(merged.harness));
    setTarget(targetOf(current));
    setBase(next);
    setMine(kept);
    setModelHarness(chosenFor);
    setDraft({ ...merged, model: choice.model });
    setDropped(choice.dropped);
    setErrors({});
    setVersion((v) => v + 1);
    setStatus({ kind: 'stale', current: next, mine: draft });
  };

  const useCurrent = () => {
    if (saving) return;
    setDraft(base);
    setMine([]);
    setModelHarness(base.harness);
    setDropped(null);
    setErrors({});
    setVersion((v) => v + 1);
    setStatus({ kind: 'editing' });
    moveFocus('label');
  };

  const createInstead = () => {
    setTarget(null);
    setBase(blankDraft());
    setMine([]);
    setStatus({ kind: 'editing' });
    moveFocus('name');
  };

  const refuse = (refusal: Refusal, reason: string) => {
    setStatus({ kind: 'editing' });
    switch (refusal.code) {
      case 'name_taken': return setErrors({ name: t('executionProfiles.nameTaken') });
      case 'invalid_name': return setErrors({ name: t('executionProfiles.nameInvalid') });
      case 'invalid_label': return setErrors({ label: t('executionProfiles.labelInvalid') });
      case 'invalid_model': return setErrors({ model: t('executionProfiles.modelInvalid') });
      case 'invalid_extra_args': return setErrors({
        extraArgs: refusal.argument === undefined ? refusal.reason ?? reason
          : t('executionProfiles.argRefused', { argument: refusal.argument, reason: refusal.reason }),
      });
      case 'stale': return refusal.current ? takeUpCurrent(refusal.current) : setStatus({ kind: 'editing', message: reason });
      case 'not_found': return setStatus({ kind: 'gone' });
      case 'invalid_request': {
        // A path starts with the part of the request (`body.label`).
        const fields = new Set((refusal.issues ?? []).map((issue) => issue.path.replace(/^body\./, '').split('.')[0]));
        const found: FieldErrors = {
          ...(fields.has('name') && { name: t('executionProfiles.nameInvalid') }),
          ...(fields.has('label') && { label: t('executionProfiles.labelInvalid') }),
          ...(fields.has('model') && { model: t('executionProfiles.modelInvalid') }),
          ...(fields.has('extraArgs') && { extraArgs: t('executionProfiles.argsInvalid') }),
        };
        if (Object.keys(found).length > 0) return setErrors(found);
        return setStatus({ kind: 'editing', message: t('executionProfiles.invalid', { fields: [...fields].join(', ') }) });
      }
      default: return setStatus({ kind: 'editing', message: reason });
    }
  };

  /** After an answer that did not arrive: what the hub has now says whether it was saved. */
  const check = async () => {
    setSaving(true);
    const list = await reload();
    setSaving(false);
    moveFocus('answer');
    if (!list) return setStatus({ kind: 'unknown', message: t('executionProfiles.reloadFailed') });
    const found = list.find((p) => p.name === draft.name);
    if (found && differingFields(draftOf(found), normalized(draft)).length === 0) return succeed(t('executionProfiles.savedAlready'));
    if (!found) return setStatus(target ? { kind: 'gone' } : { kind: 'editing', message: t('executionProfiles.notSaved') });
    if (!target) return refuse({ code: 'name_taken' }, '');
    if (found.id !== target.id || found.rev !== target.rev) return takeUpCurrent(found);
    setStatus({ kind: 'editing', message: t('executionProfiles.notSaved') });
  };

  const save = async () => {
    if (saving) return;
    const unanswered = status.kind === 'unknown';
    setSaving(true);
    setErrors({});
    const outcome = await outcomeOf<unknown>(target
      ? callApiWithStatus('PUT /api/execution-profiles/:name', { params: { name: target.name }, body: { id: target.id, rev: target.rev, ...changeBody(base, draft) } })
      : callApiWithStatus('POST /api/execution-profiles', { body: createBody(draft) }));
    setSaving(false);
    moveFocus('answer');
    if (outcome.kind === 'ok') return succeed(t('executionProfiles.saved'));
    if (outcome.kind === 'unknown') return setStatus({ kind: 'unknown' });
    const refusal = (outcome.body ?? {}) as Refusal;
    // The name may be taken by what was sent before and not answered.
    if (unanswered && refusal.code === 'name_taken') return check();
    refuse(refusal, outcome.reason);
  };

  return {
    draft, dropped, errors, status, saving, locked, version, focus, dirty, blocked,
    creating: target === null,
    change, changeHarness, chooseModel, setModelValid: setSelectValid, save, check, useCurrent, createInstead,
  };
}

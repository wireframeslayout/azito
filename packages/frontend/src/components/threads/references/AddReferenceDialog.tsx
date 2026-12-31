import type { AddReferenceBody, RouteResponse, ThreadReference } from '@azito/contract';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../../api/contractClient';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { Button, FilterField, FormInput, LoadingState, Notice, ResponsiveDialog, SegmentedToggle } from '../../ui';
import { readAddDraft, writeAddDraft } from './addDrafts';
import { parseReferenceInput } from './parseReferenceInput';
import { referenceErrorText, type ReferenceErrorCode } from './referenceErrors';
import ReferencePicker, { type PickerChoice } from './ReferencePicker';
import { useMounted } from './useMounted';
import type { ThreadReferences } from './useThreadReferences';

type Mode = 'input' | 'wiki' | 'thread';
type Add = (body: AddReferenceBody) => Promise<void>;

const SEARCH_DELAY_MS = 300;
const TITLE_MAX = 200;

interface AddReferenceDialogProps {
  threadId: number;
  archived: boolean;
  add: ThreadReferences['add'];
  onAdded: (reference: ThreadReference, created: boolean) => void;
  onClose: () => void;
}

/** A list read for a picker: null while it comes, and what `query` names is not shown under another one. */
function useChoices(query: string | null, read: (query: string) => Promise<PickerChoice[]>) {
  const [result, setResult] = useState<{ query: string; choices: PickerChoice[] | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (query === null) return;
    let current = true;
    setResult(null);
    const timer = setTimeout(() => {
      read(query).then(
        (choices) => { if (current) setResult({ query, choices }); },
        () => { if (current) setResult({ query, choices: null }); },
      );
    }, query === '' ? 0 : SEARCH_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // The reader is made anew at every render; what is asked for is what changes.
  }, [query, attempt]);
  const own = result?.query === query ? result : null;
  return { choices: own?.choices ?? null, failed: own !== null && own.choices === null, retry: () => setAttempt((n) => n + 1) };
}

function Choices({ read, view, empty, busy, onPick }: {
  read: ReturnType<typeof useChoices>; view: string; empty: string; busy: boolean; onPick: Add;
}) {
  const { t } = useTranslation('workspace');
  if (read.failed) {
    return <Notice tone="danger" role="alert" action={<Button size="sm" onClick={read.retry}>{t('threadReferences.retry')}</Button>}>{t('threadReferences.loadFailed')}</Notice>;
  }
  if (!read.choices) return <LoadingState />;
  if (read.choices.length === 0) return <p className="references-empty">{empty}</p>;
  return <ReferencePicker choices={read.choices} view={view} disabled={busy} onPick={(body) => void onPick(body)} />;
}

function WikiChoices({ busy, add }: { busy: boolean; add: Add }) {
  const { t } = useTranslation('workspace');
  const [query, setQuery] = useState('');
  const read = useChoices(query.trim() || null, async (q) => {
    const { status, body } = await callApiWithStatus('GET /api/wiki/search', { query: { q, limit: '20' } });
    if (status !== 200) throw new Error('wiki search failed');
    return (body as RouteResponse<'GET /api/wiki/search'>).map((hit) => {
      const projectId = hit.scope.type === 'global' ? null : hit.scope.projectId;
      return {
        key: `${projectId ?? 'global'}:${hit.pageId}`,
        title: hit.title,
        note: hit.pageId,
        body: { kind: 'wiki' as const, target: { projectId, pageId: hit.pageId }, title: hit.title.slice(0, TITLE_MAX) },
      };
    });
  });
  return (
    <>
      <FilterField label={t('threadReferences.add.searchWiki')} value={query} onChange={setQuery} />
      {query.trim() === ''
        ? <p className="references-empty">{t('threadReferences.add.typeToSearch')}</p>
        : <Choices read={read} view={query.trim()} empty={t('threadReferences.noMatch')} busy={busy} onPick={add} />}
    </>
  );
}

function ThreadChoices({ threadId, busy, add }: { threadId: number; busy: boolean; add: Add }) {
  const { t } = useTranslation('workspace');
  const [filter, setFilter] = useState('');
  const read = useChoices('', async () => {
    const { status, body } = await callApiWithStatus('GET /api/threads', { query: { limit: '500', doneFires: 'include' } });
    if (status !== 200) throw new Error('thread list failed');
    return (body as RouteResponse<'GET /api/threads'>).threads.filter((thread) => thread.id !== threadId)
      .map((thread) => ({
        key: String(thread.id),
        title: thread.title || `#${thread.id}`,
        note: `#${thread.id}`,
        body: { kind: 'thread' as const, target: { threadId: thread.id } },
      }));
  });
  const words = filter.trim().toLowerCase();
  const choices = read.choices?.filter((choice) => `${choice.note} ${choice.title}`.toLowerCase().includes(words)) ?? null;
  return (
    <>
      <FilterField label={t('threadReferences.add.searchThread')} value={filter} onChange={setFilter} />
      <Choices read={{ ...read, choices }} view={words} empty={t('threadReferences.noMatch')} busy={busy}
        onPick={add}
      />
    </>
  );
}

export default function AddReferenceDialog({ threadId, archived, add, onAdded, onClose }: AddReferenceDialogProps) {
  const { t } = useTranslation('workspace');
  const mobile = useIsMobile();
  const [mode, setMode] = useState<Mode>('input');
  const [text, setText] = useState(() => readAddDraft(threadId));
  const [failure, setFailure] = useState<ReferenceErrorCode | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const mounted = useMounted();
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();

  const type = (value: string) => {
    setText(value);
    writeAddDraft(threadId, value);
    setFailure(null);
  };
  const submit: Add = async (body) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setFailure(null);
    const sent = mode === 'input' ? text : null;
    const result = await add(body);
    running.current = false;
    setBusy(false);
    if ('code' in result) {
      setFailure(result.code);
      return;
    }
    // What was written since, in a dialog opened again, is not what was sent.
    if (sent !== null && readAddDraft(threadId) === sent) writeAddDraft(threadId, '');
    // Closed meanwhile: a dialog opened since is not this one's to close.
    if (mounted.current) onAdded(result.reference, result.created);
  };
  const body = parseReferenceInput(text);
  const refusal = archived ? referenceErrorText(t, 'thread_archived') : failure && referenceErrorText(t, failure);

  return (
    <ResponsiveDialog mobile={mobile} title={t('threadReferences.add.title')} onClose={onClose} initialFocusRef={inputRef} maxWidth={480}>
      <SegmentedToggle
        ariaLabel={t('threadReferences.add.title')}
        value={mode}
        onChange={(next) => { setMode(next); setFailure(null); }}
        options={(['input', 'wiki', 'thread'] as const).map((value) => ({ value, label: t(`threadReferences.add.${value}`) }))}
      />
      {mode === 'input' && (
        <form className="reference-add" onSubmit={(event) => { event.preventDefault(); if (body && !archived) void submit(body); }}>
          <label htmlFor={inputId}>{t('threadReferences.add.inputLabel')}</label>
          <FormInput id={inputId} ref={inputRef} value={text} onChange={(event) => type(event.target.value)}
            aria-invalid={failure !== null} aria-describedby={`${inputId}-hint`} autoComplete="off" spellCheck={false} readOnly={busy}
          />
          <p id={`${inputId}-hint`} className="reference-hint">
            {body ? t('threadReferences.add.willBe', { kind: t(`threadActivity.kind.${body.kind}`) }) : t('threadReferences.add.hint')}
          </p>
          <Button type="submit" variant="primary" disabled={!body || archived} loading={busy}>{t('threadReferences.add.submit')}</Button>
        </form>
      )}
      {mode === 'wiki' && <WikiChoices busy={busy || archived} add={submit} />}
      {mode === 'thread' && <ThreadChoices threadId={threadId} busy={busy || archived} add={submit} />}
      <p className="reference-error" aria-live="polite">{refusal}</p>
    </ResponsiveDialog>
  );
}

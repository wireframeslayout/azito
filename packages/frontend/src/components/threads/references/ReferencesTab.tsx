import type { ThreadReference } from '@azito/contract';
import { useContext, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useIsReadOnly } from '../../../hooks/useAuthSelf';
import { useConfirm } from '../../../hooks/useConfirm';
import { usePressedTarget } from '../../../hooks/usePressedTarget';
import { splitUnusual } from '../../../lib/unusualCharacters';
import { focusWhenUsable } from '../../frame/next/tabs/focusWhenUsable';
import { Button, EmptyState, FilterField, LoadingState, Notice } from '../../ui';
import { Icon } from '../../ui/Icon';
import { ThreadActivityContext, type ActivityHost } from '../activity/threadActivityContext';
import AddReferenceDialog from './AddReferenceDialog';
import NoteSection from './NoteSection';
import { referenceErrorText, type ReferenceErrorCode } from './referenceErrors';
import { referenceName } from './referenceKinds';
import ReferenceList, { type ReferenceActions } from './ReferenceList';
import RenameReferenceDialog from './RenameReferenceDialog';
import { useReferenceTargets } from './useReferenceTargets';
import { useThreadReferences } from './useThreadReferences';
import './references.css';

interface ReferencesTabProps {
  isVisible: boolean;
  setDirty: (dirty: boolean) => void;
}

/** What a thread uses, and its note. */
export default function ReferencesTab(props: ReferencesTabProps) {
  const host = useContext(ThreadActivityContext);
  if (!host) throw new Error('A references tab outside a thread');
  return <References key={host.threadId} host={host} {...props} />;
}

function References({ host, isVisible, setDirty }: ReferencesTabProps & { host: ActivityHost }) {
  const { t } = useTranslation('workspace');
  const readOnly = useIsReadOnly();
  const confirm = useConfirm();
  const pressed = usePressedTarget();
  const target = useReferenceTargets(host, () => {}, isVisible);
  const store = useThreadReferences(host, isVisible);
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<ThreadReference | null>(null);
  const [highlight, setHighlight] = useState<number | null>(null);
  /** The place of a row that was just removed: the keyboard goes to what took it. */
  const [emptied, setEmptied] = useState<{ at: number } | null>(null);
  /** Said in the live region; `seq` says the same words again. */
  const [said, setSaid] = useState<{ text: string; failed: boolean; seq: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  // One mark for the tab: what either of them holds keeps it up.
  const [renameDirty, setRenameDirty] = useState(false);
  const [noteDirty, setNoteDirty] = useState(false);
  const unsaved = renameDirty || noteDirty;
  useEffect(() => {
    if (!unsaved) return;
    setDirty(true);
    return () => setDirty(false);
    // The callback is made anew at every render.
  }, [unsaved]);
  const addButton = useRef<HTMLButtonElement>(null);
  const { references, error } = store;
  const archived = !!host.detail.data && host.detail.data.archivedAt !== null;
  const locked = archived || readOnly;

  const say = (text: string, failed = false) => setSaid((before) => ({ text, failed, seq: (before?.seq ?? 0) + 1 }));
  const failed = (code: ReferenceErrorCode) => say(referenceErrorText(t, code), true);

  const menuButtons = () => [...(root.current?.querySelectorAll<HTMLElement>('[data-ref-menu]') ?? [])];
  const buttonOf = (id: number) => root.current?.querySelector<HTMLElement>(`[data-ref-menu="${id}"] button`);

  useEffect(() => {
    if (highlight === null) return;
    // Once the dialog has gone and the row is there.
    requestAnimationFrame(() => focusWhenUsable(() => buttonOf(highlight)));
  }, [highlight]);

  useEffect(() => {
    if (!emptied) return;
    // Drawn without the row by now. Back to the button that adds when there is no row left.
    focusWhenUsable(() => {
      const rest = menuButtons();
      return rest[Math.min(emptied.at, rest.length - 1)]?.querySelector('button') ?? addButton.current;
    });
  }, [emptied]);

  const actions: ReferenceActions = {
    rename: setRenaming,
    setArtifact: (reference, artifact) => {
      setSaid(null);
      void store.update(reference.id, { artifact }).then((code) => { if (code) failed(code); });
    },
    remove: (reference) => {
      setSaid(null);
      const name = splitUnusual(referenceName(reference), true).map((piece) => piece.code ?? piece.text).join('');
      void confirm({
        title: t('threadReferences.removeTitle'),
        message: t('threadReferences.removeMessage', { name }),
        confirmLabel: t('threadReferences.remove'),
        danger: true,
      }).then(async (yes) => {
        if (!yes) return;
        const at = menuButtons().findIndex((element) => element.dataset.refMenu === String(reference.id));
        const code = await store.remove(reference.id);
        if (code) {
          failed(code);
          return;
        }
        say(t('threadReferences.removed'));
        setEmptied({ at });
      });
    },
  };

  const onAdded = (reference: ThreadReference, created: boolean) => {
    setAdding(false);
    setQuery('');
    setHighlight(reference.id);
    say(t(created ? 'threadReferences.added' : 'threadReferences.alreadyAdded'));
  };

  const renamedGone = !!renaming && !!references && !references.some((reference) => reference.id === renaming.id);
  const closeRename = () => {
    setRenaming(null);
    // The button the keyboard would go back to is leaving with its row.
    if (renamedGone) setEmptied({ at: 0 });
  };

  const list = () => {
    if (!references) {
      if (!error) return <LoadingState />;
      return (
        <div role="alert">
          <EmptyState title={t('threadReferences.loadFailed')} action={<Button onClick={() => store.refresh()}>{t('threadReferences.retry')}</Button>} />
        </div>
      );
    }
    return (
      <>
        {error && (
          <Notice tone="danger" role="alert" action={<Button size="sm" onClick={() => store.refresh()}>{t('threadReferences.retry')}</Button>}>
            {t('threadReferences.loadFailed')}
          </Notice>
        )}
        <ReferenceList references={references} query={query} removed={store.removed} target={target}
          actions={locked ? null : actions} highlight={highlight} onPressRefused={() => say(t('threadReferences.pressedChanged'))}
        />
      </>
    );
  };

  return (
    <div className="references-tab" ref={root} {...pressed}>
      <div className="references-inner">
        <header className="references-head">
          <h2 className="references-title">{t('threadReferences.title')}</h2>
          {!locked && (
            <Button ref={addButton} size="sm" variant="primary" onClick={() => { setSaid(null); setHighlight(null); setAdding(true); }}>
              <Icon name="plus" size={14} /> {t('threadReferences.add.title')}
            </Button>
          )}
        </header>
        {archived && <p className="reference-hint">{t('threadReferences.archived')}</p>}
        <div aria-live="polite">
          {said && <p key={said.seq} className={said.failed ? 'reference-error' : 'reference-status'}>{said.text}</p>}
        </div>
        {references && references.length > 0 && <FilterField label={t('threadReferences.filter')} value={query} onChange={setQuery} />}
        {list()}
        <NoteSection host={host} isVisible={isVisible} onDirtyChange={setNoteDirty} />
      </div>
      {adding && <AddReferenceDialog threadId={host.threadId} archived={archived} add={store.add} onAdded={onAdded} onClose={() => setAdding(false)} />}
      {renaming && (
        <RenameReferenceDialog reference={renaming} archived={archived} update={store.update} setDirty={setRenameDirty}
          gone={renamedGone}
          onClose={closeRename}
        />
      )}
    </div>
  );
}

import type { ThreadReference } from '@azito/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHeldStill } from '../../../hooks/useHeldStill';
import { useKeptPlaces } from '../../../hooks/useKeptPlaces';
import { pressValue, usePressGuard } from '../../../hooks/usePressGuard';
import { OWN_GUARD } from '../../../hooks/usePressedTarget';
import { lastInputModality } from '../../../lib/inputModality';
import { formatRelativeTime } from '../../../utils/time';
import type { ContextMenuItem } from '../../ContextMenu';
import { MenuButton, VisibleText } from '../../ui';
import { Icon } from '../../ui/Icon';
import { ListRow } from '../../ui/ListRow';
import { isKnownKind, referenceIcon, referenceName, type RowTarget } from './referenceKinds';

export interface ReferenceActions {
  rename(reference: ThreadReference): void;
  setArtifact(reference: ThreadReference, artifact: boolean): void;
  remove(reference: ThreadReference): void;
}

interface ReferenceListProps {
  references: ThreadReference[];
  query: string;
  removed: ReadonlySet<number>;
  target: (reference: ThreadReference) => RowTarget;
  /** Null where nothing may be changed. */
  actions: ReferenceActions | null;
  highlight: number | null;
  onPressRefused: () => void;
}

interface Row {
  key: string;
  gone: boolean;
  reference: ThreadReference;
}

/**
 * The references in the order they were added. Nothing moves while the list is being pointed at, pressed or has a menu
 * open: what another device takes away stays in its place, and cannot be pressed.
 */
export default function ReferenceList({ references, query, removed, target, actions, highlight, onPressRefused }: ReferenceListProps) {
  const { t } = useTranslation('workspace');
  const { still, handlers: hold } = useHeldStill();
  const guard = usePressGuard(onPressRefused);
  const [menuOpen, setMenuOpen] = useState(false);

  const words = query.trim().toLowerCase();
  const matches = (reference: ThreadReference) => words === '' || [
    referenceName(reference), t(`threadActivity.kind.${reference.kind}`), ...Object.values(reference.target),
  ].join(' ').toLowerCase().includes(words);

  const known = references.filter(isKnownKind);
  const matching = known.filter(matches).map((reference): Row => ({ key: String(reference.id), gone: false, reference }));
  const groups = useKeptPlaces([{ id: 'references', rows: matching }], still || menuOpen, words);
  const current = new Map(known.map((reference) => [reference.id, reference]));
  // One that stays in the data and only stopped matching is not gone.
  const rows = (groups[0]?.rows ?? []).filter((row) => !removed.has(row.reference.id)).map((row) => {
    const now = current.get(row.reference.id);
    return now ? { ...row, gone: false, reference: now } : row;
  });

  if (rows.length === 0) return <p className="references-empty">{t(words ? 'threadReferences.noMatch' : 'threadReferences.empty')}</p>;

  const menuItems = (reference: ThreadReference, gone: boolean, opened: RowTarget): ContextMenuItem[] => {
    if (gone) return [{ label: t('threadReferences.gone'), disabled: true, onClick: () => {} }];
    const items: ContextMenuItem[] = [];
    if (opened && 'href' in opened) items.push({ label: t('threadReferences.open'), onClick: () => { window.open(opened.href, '_blank', 'noopener,noreferrer'); } });
    if (opened && 'run' in opened) items.push({ label: t('threadReferences.open'), onClick: opened.run });
    if (!actions) return items;
    items.push({ label: t('threadReferences.rename'), onClick: () => actions.rename(reference) });
    // A pull request is listed among what was made with or without the mark.
    if (reference.kind !== 'pull_request') {
      items.push({
        label: t(reference.artifact ? 'threadReferences.unmarkArtifact' : 'threadReferences.markArtifact'),
        onClick: () => actions.setArtifact(reference, !reference.artifact),
      });
    }
    if (!reference.automatic) items.push({ label: t('threadReferences.remove'), danger: true, onClick: () => actions.remove(reference) });
    return items;
  };

  return (
    <div {...{ [OWN_GUARD]: true }} {...hold}
      // Only a keyboard holds the list by its focus: after a click the focus stays on a row, and would hold it for good.
      onFocus={() => { if (lastInputModality() === 'keyboard') hold.onFocus(); }}
      onPointerDownCapture={(event) => { hold.onPointerDownCapture(); guard.handlers.onPointerDownCapture(event); }}
      onPointerCancelCapture={guard.handlers.onPointerCancelCapture} onKeyDownCapture={guard.handlers.onKeyDownCapture}
      onClickCapture={guard.handlers.onClickCapture}
    >
      <ul className="references-list">
        {rows.map(({ key, gone, reference }) => {
          const opened = gone ? null : target(reference);
          const name = referenceName(reference);
          const items = menuItems(reference, gone, opened);
          const meta = [
            t(`threadActivity.kind.${reference.kind}`),
            gone ? t('threadReferences.gone') : formatRelativeTime(reference.createdAt),
            reference.artifact && t('threadReferences.artifact'),
          ].filter(Boolean).join(' · ');
          return (
            <ListRow
              key={key}
              size="sm"
              separateActions
              iconTone="plain"
              className={gone ? 'reference-row is-gone' : 'reference-row'}
              selected={highlight === reference.id}
              icon={<Icon name={referenceIcon(reference)} size={14} />}
              title={<span className="reference-title"><VisibleText text={name} /></span>}
              description={(
                <>
                  <span className="reference-meta">{meta}</span>
                  {opened && 'reason' in opened && <span className="reference-note">{opened.reason}</span>}
                  {reference.automatic && <span className="reference-note">{t('threadReferences.automatic')}</span>}
                </>
              )}
              href={opened && 'href' in opened ? opened.href : undefined}
              linkProps={opened && 'href' in opened ? { 'data-press': pressValue('open', key, opened.href) } : undefined}
              onClick={opened && 'run' in opened ? opened.run : undefined}
              buttonProps={{ 'data-press': pressValue('open', key) }}
              rightActions={items.length > 0 && (
                <span data-press={pressValue('menu', key)} data-ref-menu={key}>
                  <MenuButton label={t('threadReferences.menu', { name })} className="icon-btn toolbar-btn" items={items} onOpenChange={setMenuOpen}>
                    <Icon name="more" size={16} />
                  </MenuButton>
                </span>
              )}
            />
          );
        })}
      </ul>
    </div>
  );
}

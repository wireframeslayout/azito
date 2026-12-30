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

/** What decides which items a menu has, as it was when the menu was opened. */
interface MenuShape {
  id: number;
  locked: boolean;
  automatic: boolean;
  artifact: boolean;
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
  const [menu, setMenu] = useState<MenuShape | null>(null);

  const words = query.trim().toLowerCase();
  const matches = (reference: ThreadReference) => words === '' || [
    referenceName(reference), t(`threadActivity.kind.${reference.kind}`), ...Object.values(reference.target),
  ].join(' ').toLowerCase().includes(words);

  const known = references.filter(isKnownKind);
  const matching = known.filter(matches).map((reference): Row => ({ key: String(reference.id), gone: false, reference }));
  const groups = useKeptPlaces([{ id: 'references', rows: matching }], still || menu !== null, words);
  const current = new Map(known.map((reference) => [reference.id, reference]));
  // One that stays in the data and only stopped matching is not gone.
  const rows = (groups[0]?.rows ?? []).filter((row) => !removed.has(row.reference.id)).map((row) => {
    const now = current.get(row.reference.id);
    return now ? { ...row, gone: false, reference: now } : row;
  });

  if (rows.length === 0) return <p className="references-empty">{t(words ? 'threadReferences.noMatch' : 'threadReferences.empty')}</p>;

  const shapeOf = ({ id, automatic, artifact }: ThreadReference): MenuShape => ({ id, automatic, artifact, locked: !actions });

  // No item comes, goes or moves while the menu is open: one that can no longer be done is disabled where it is.
  const menuItems = (reference: ThreadReference, gone: boolean, opened: RowTarget): ContextMenuItem[] => {
    const shape = menu?.id === reference.id ? menu : shapeOf(reference);
    const item = (name: string, label: string, run: (() => void) | null, ...what: unknown[]): ContextMenuItem => ({
      key: name,
      press: pressValue(name, String(reference.id), ...what),
      label,
      disabled: run === null,
      onClick: () => run?.(),
    });
    let open: (() => void) | null = null;
    if (opened && 'href' in opened) open = () => { window.open(opened.href, '_blank', 'noopener,noreferrer'); };
    if (opened && 'run' in opened) open = opened.run;
    const items = [item('open', t('threadReferences.open'), open)];
    if (shape.locked) return items;
    const change = gone ? null : actions;
    items.push(item('rename', t('threadReferences.rename'), change && (() => change.rename(reference))));
    // A pull request is listed among what was made with or without the mark.
    if (reference.kind !== 'pull_request') {
      const marked = !shape.artifact;
      items.push(item('artifact', t(marked ? 'threadReferences.markArtifact' : 'threadReferences.unmarkArtifact'),
        change && (() => change.setArtifact(reference, marked)), marked));
    }
    if (!shape.automatic) {
      const remove = change && !reference.automatic ? () => change.remove(reference) : null;
      items.push({ ...item('remove', t('threadReferences.remove'), remove), danger: true });
    }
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
              rightActions={(
                <span data-press={pressValue('menu', key)} data-ref-menu={key}>
                  <MenuButton label={t('threadReferences.menu', { name })} className="icon-btn toolbar-btn" items={items}
                    onOpenChange={(open) => setMenu(open ? shapeOf(reference) : null)}
                  >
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

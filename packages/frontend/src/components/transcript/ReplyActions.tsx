import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useLongPress } from '../../hooks/useLongPress';
import { Button } from '../ui';
import { ActionSheet } from '../ui/ActionSheet';
import { Icon } from '../ui/Icon';

/** A conversation that was forked from a reply, as the reply lists it. */
export interface ReplyFork {
  key: number;
  label: string;
  /** Said beside the name (e.g. that it is archived). */
  note?: string;
  onOpen: () => void;
}

export interface ReplyActionsModel {
  /** Not set: this reply cannot be forked from now. */
  onFork?: () => void;
  forks: ReplyFork[];
}

/**
 * A reply that ended a turn, with what can be done from it underneath. On a phone the fork button is kept for a screen reader
 * and a keyboard only; a long press on the reply offers it. The text stays selectable.
 */
export default function ReplyActions({ onFork, forks, children }: ReplyActionsModel & { children: ReactNode }) {
  const { t } = useTranslation('transcript');
  const isMobile = useIsMobile();
  const bindLongPress = useLongPress();
  const [listOpen, setListOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const listId = useId();
  if (!onFork && forks.length === 0) return <>{children}</>;
  return (
    <div {...(isMobile && onFork ? bindLongPress(() => setSheetOpen(true)) : {})}>
      {children}
      <div className="reply-actions">
        {onFork && (
          <Button type="button" variant="ghost" size="sm" className={isMobile ? 'reply-fork is-by-press' : 'reply-fork'} onClick={onFork}>
            <Icon name="fork" size={14} />
            {t('fork.fromHere')}
          </Button>
        )}
        {forks.length > 0 && (
          <Button type="button" variant="ghost" size="sm" aria-expanded={listOpen} aria-controls={listId} onClick={() => setListOpen((open) => !open)}>
            <Icon name={listOpen ? 'chevron-down' : 'chevron-right'} size={14} />
            {t('fork.fromThisReply', { count: forks.length })}
          </Button>
        )}
        {listOpen && (
          <ul id={listId} className="reply-forks">
            {forks.map((fork) => (
              <li key={fork.key}>
                <Button type="button" variant="ghost" size="sm" className="reply-fork-link" onClick={fork.onOpen}>
                  <span className="reply-fork-name">{fork.label}</span>
                  {fork.note && <span className="reply-fork-note">{fork.note}</span>}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {/* Only while it is open: a sheet for every reply of a long conversation would each hold a place among the overlays. */}
      {sheetOpen && onFork && (
        <ActionSheet
          open
          onClose={() => setSheetOpen(false)}
          title={t('fork.sheetTitle')}
          items={[{ label: t('fork.fromHere'), onClick: onFork }]}
        />
      )}
    </div>
  );
}

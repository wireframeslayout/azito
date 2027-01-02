import { useContext } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useHeldStill } from '../../../hooks/useHeldStill';
import { useKeptPlaces } from '../../../hooks/useKeptPlaces';
import { pressValue, usePressGuard } from '../../../hooks/usePressGuard';
import { splitUnusual } from '../../../lib/unusualCharacters';
import ContextMenu, { useContextMenu } from '../../ContextMenu';
import { Icon } from '../../ui/Icon';
import { markButtons, type ActionMark, type MarkButton, type SubthreadMark } from './markModel';
import type { ThreadMarkIds } from './placeMarks';
import { ThreadMarksContext, type ThreadMarksValue } from './threadMarksContext';
import './marks.css';

/** A menu takes plain text: what cannot be seen in it is written as its code, as `VisibleText` shows it. */
const plainVisible = (text: string): string => splitUnusual(text, true).map((piece) => piece.code ?? piece.text).join('');

interface MarkRowProps {
  actions: readonly ActionMark[];
  subthreads: SubthreadMark[];
  onAction: ThreadMarksValue['openAction'];
  onThread: ThreadMarksValue['openThread'];
}

/** The short row that says what was made here, and takes to it. */
export function MarkRow({ actions, subthreads, onAction, onThread }: MarkRowProps) {
  const { t } = useTranslation('chat');
  const menu = useContextMenu();
  // A button that joins the row, or one whose words change, must not come under a press.
  const { still, handlers } = useHeldStill();
  const guard = usePressGuard(() => {});
  const groups = useKeptPlaces(
    [{ id: 'marks', rows: markButtons(actions, subthreads).map((button) => ({ key: button.key, gone: false, button })) }],
    still || menu.menu !== null,
    'marks',
  );

  const press = (button: MarkButton, element: HTMLButtonElement) => {
    if (button.key !== 'subthread') {
      onAction(button.key, button.target);
      return;
    }
    if (button.threads.length === 1) {
      onThread(button.threads[0].threadId, button.threads[0].title || null);
      return;
    }
    // A touch does not focus what it presses: the menu gives the keyboard back to where it was.
    element.focus({ preventScroll: true });
    const box = element.getBoundingClientRect();
    menu.showAt(box.left, box.bottom, button.threads.map((thread) => {
      const name = `#${thread.threadId} ${plainVisible(thread.title)}`;
      return {
        key: String(thread.threadId),
        label: thread.archived ? t('marks.subthread.archivedItem', { name }) : name,
        onClick: () => onThread(thread.threadId, thread.title || null),
      };
    }), { label: t('marks.subthread.choose'), anchor: element });
  };

  return (
    <div className="thread-marks">
      {/* One element each: both listen to the press. */}
      <div {...guard.handlers}>
        <div className="thread-marks-row" {...handlers}>
          {groups.flatMap((group) => group.rows).map(({ key, gone, button }) => (
            <button
              key={key}
              type="button"
              className="thread-mark raised-surface"
              data-over={button.over || undefined}
              data-press={pressValue('mark', key, button.key === 'subthread' ? button.threads.map((thread) => thread.threadId) : button.target.id)}
              disabled={gone}
              aria-haspopup={button.key === 'subthread' && button.threads.length > 1 ? 'menu' : undefined}
              onClick={(event) => press(button, event.currentTarget)}
            >
              <Icon name={button.icon} size={14} />
              <span>{t(button.labelKey, button.values)}</span>
              <Icon name="chevron-right" size={14} />
            </button>
          ))}
        </div>
      </div>
      {/* Outside the log, which scrolls and clips. */}
      {menu.menu && createPortal(<ContextMenu menu={menu.menu} onClose={menu.hide} />, document.body)}
    </div>
  );
}

/** The row of an entry, with what the thread knows of its ids now. */
export default function EntryMarks({ ids }: { ids: ThreadMarkIds }) {
  const context = useContext(ThreadMarksContext);
  if (!context?.marks) return null;
  const actions = context.marks.actions.filter((mark) => ids.actions.includes(mark.id));
  const subthreads = context.marks.subthreads.filter((mark) => ids.subthreads.includes(mark.threadId));
  if (actions.length === 0 && subthreads.length === 0) return null;
  return <MarkRow actions={actions} subthreads={subthreads} onAction={context.openAction} onThread={context.openThread} />;
}

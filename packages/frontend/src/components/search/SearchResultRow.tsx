import { formatWindowId } from '@azito/shared';
import { useTranslation } from 'react-i18next';
import { statusLabelKey } from '../../lib/taskStatus';
import { normalizeSearch, type SearchItem } from '../../lib/globalSearch/searchIndex';
import { Icon } from '../ui/Icon';

interface RowProps {
  id: string;
  selected: boolean;
  onSelect: () => void;
  onOpen: () => void;
}
interface SearchResultRowProps extends RowProps {
  item: SearchItem;
  query: string;
  status?: 'sleeping' | 'offline';
  activityStatus?: 'working' | 'blocked';
}

const WAITING_TASKS = ['phase_review', 'waiting_input', 'pending_approval'];

/**
 * One result, on one line: its name and its project. A state is shown only when somebody has to act; the rest (number,
 * server, state) is in the tooltip and read out, and the number is shown when it is what was searched for.
 */
export function SearchResultRow({ id, item, query, selected, status, activityStatus, onSelect, onOpen }: SearchResultRowProps) {
  const { t } = useTranslation(['navigation', 'common', 'workspace']);
  const taskStatus = item.task && item.kind === 'task' ? t(`common:status.${statusLabelKey(item.task.status)}`) : undefined;
  // A window waits when its task does: its agent is idle then, and reports nothing by itself.
  const waiting = item.task && WAITING_TASKS.includes(item.task.status) ? t(`common:status.${statusLabelKey(item.task.status)}`)
    : activityStatus === 'blocked' ? t('workspace:activeWindows.planReview') : undefined;
  // An untitled chat's generated name already contains its W-number, so do not print the number a second time.
  const numberInTitle = item.kind === 'chat' && item.untitled === true;
  const number = numberInTitle ? undefined
    : item.kind === 'window' ? formatWindowId(item.id)
    : item.kind === 'chat' && item.number !== undefined ? formatWindowId(item.number)
    : item.kind === 'task' ? `#${item.id}` : undefined;
  const byNumber = item.identifiers.includes(normalizeSearch(query)) ? number : undefined;
  const projectName = item.kind === 'project' ? undefined : item.projectName;
  const details = [byNumber ? undefined : number, item.window?.serverName, waiting ? undefined : taskStatus, status && t(`navigation:globalSearch.${status}`)].filter(Boolean).join(' · ');
  return <div id={id} role="option" aria-selected={selected} className="global-search-row" title={[item.title, projectName, details].filter(Boolean).join(' · ')} onMouseMove={onSelect} onClick={onOpen}>
    <Icon name={item.window ? 'terminal' : item.kind === 'task' ? 'tasks' : item.kind === 'chat' ? 'transcript' : 'projects'} size={16} />
    <span className="global-search-name">{item.title}</span>
    {waiting && <span className="global-search-waiting">{waiting}</span>}
    <span className="global-search-meta">{[byNumber, projectName].filter(Boolean).join(' · ')}</span>
    {details && <span className="sr-only">{details}</span>}
  </div>;
}

/** The row under a kind that shows all of its results. */
export function SearchMoreRow({ id, label, selected, onSelect, onOpen }: RowProps & { label: string }) {
  return <div id={id} role="option" aria-selected={selected} className="global-search-row is-more" onMouseMove={onSelect} onClick={onOpen}>{label}</div>;
}

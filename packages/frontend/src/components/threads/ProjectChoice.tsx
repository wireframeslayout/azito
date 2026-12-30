import type { ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useWorkspaceCatalog } from '../../hooks/useWorkspaceCatalog';
import { Button, FormSelect, Notice, Spinner } from '../ui';
import { Icon } from '../ui/Icon';

interface ProjectChoiceProps {
  value: number | null;
  onChange: (projectId: number) => void;
  /** `chip`: one of the small choices under a text box. `field`: a form's full-width field. */
  variant: 'chip' | 'field';
  id?: string;
  /** What the field is called; "project" when absent. */
  label?: string;
  /** Offers "across projects" above the projects. */
  cross?: { selected: boolean; onSelect: () => void };
  /** The projects of the thread: they are listed first, apart from the others. */
  threadProjects?: readonly number[];
  /** What was chosen is not there any more: it says so, and names no other. */
  missing?: boolean;
}

/** Which project something of a thread is for. */
export default function ProjectChoice({ value, onChange, variant, id, label, cross, threadProjects, missing }: ProjectChoiceProps) {
  const { t } = useTranslation(['workspace', 'chat']);
  const { allProjects, projectsLoaded, error, refresh } = useWorkspaceCatalog();

  if (!projectsLoaded) {
    return error
      ? <Notice tone="danger" role="alert" action={<Button type="button" size="sm" onClick={() => void refresh()}>{t('chat:retry')}</Button>}>{t('thread.projectsFailed')}</Notice>
      : <span className="thread-project-state" role="status"><Spinner size={14} />{t('thread.projectsLoading')}</span>;
  }
  if (allProjects.length === 0) return <Notice tone="warning">{t('thread.noProjects')}</Notice>;

  // A project that is gone is not shown as another one.
  const listed = !missing && allProjects.some((project) => project.id === value) ? value! : '';
  const option = (project: { id: number; name: string }) => <option key={project.id} value={project.id}>{project.name}</option>;
  const props = {
    id, 'aria-label': label ?? t('thread.project'), value: cross?.selected ? 'cross' : listed,
    onChange: (e: ChangeEvent<HTMLSelectElement>) => (e.target.value === 'cross' ? cross!.onSelect() : onChange(Number(e.target.value))),
  };
  const options = (
    <>
      <option value="" disabled>{t(missing ? 'place.notFound' : 'thread.chooseProject')}</option>
      {cross && <option value="cross">{t('newThread.cross')}</option>}
      {threadProjects ? (
        <>
          <optgroup label={t('place.threadProjects')}>{allProjects.filter((project) => threadProjects.includes(project.id)).map(option)}</optgroup>
          <optgroup label={t('place.otherProjects')}>{allProjects.filter((project) => !threadProjects.includes(project.id)).map(option)}</optgroup>
        </>
      ) : allProjects.map(option)}
    </>
  );
  // The chip is what is drawn: the select in it has no look of its own.
  if (variant === 'field') return <FormSelect {...props}>{options}</FormSelect>;
  return (
    <span className="chat-new-chip chat-new-choice">
      <Icon name="projects" size={14} />
      <select {...props}>{options}</select>
      <span className="chat-new-chevron" aria-hidden="true"><Icon name="chevron-down" size={14} /></span>
    </span>
  );
}

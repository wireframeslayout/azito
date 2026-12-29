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
}

/** Which project something of a thread is for. */
export default function ProjectChoice({ value, onChange, variant, id }: ProjectChoiceProps) {
  const { t } = useTranslation(['workspace', 'chat']);
  const { allProjects, projectsLoaded, error, refresh } = useWorkspaceCatalog();

  if (!projectsLoaded) {
    return error
      ? <Notice tone="danger" role="alert" action={<Button type="button" size="sm" onClick={() => void refresh()}>{t('chat:retry')}</Button>}>{t('thread.projectsFailed')}</Notice>
      : <span className="thread-project-state" role="status"><Spinner size={14} />{t('thread.projectsLoading')}</span>;
  }
  if (allProjects.length === 0) return <Notice tone="warning">{t('thread.noProjects')}</Notice>;

  const select = (
    <FormSelect id={id} aria-label={t('thread.project')} value={value ?? ''} onChange={(e) => onChange(Number(e.target.value))}>
      <option value="" disabled>{t('thread.chooseProject')}</option>
      {allProjects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
    </FormSelect>
  );
  if (variant === 'field') return select;
  return (
    <span className="chat-new-chip chat-new-choice">
      <Icon name="projects" size={14} />
      {select}
      <span className="chat-new-chevron" aria-hidden="true"><Icon name="chevron-down" size={14} /></span>
    </span>
  );
}

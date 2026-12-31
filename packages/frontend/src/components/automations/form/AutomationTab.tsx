import { useEffect, useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import type { AutomationView } from '@azito/contract';
import { callApiWithStatus } from '../../../api/contractClient';
import { useLoaded } from '../../../hooks/useLoaded';
import { useToast } from '../../../hooks/useToast';
import { paths } from '../../../paths';
import FormField from '../../FormField';
import type { TabBodyProps, TabData } from '../../frame/next/tabs/tabTypes';
import ProjectChoice from '../../threads/ProjectChoice';
import { Button, LoadingState, Notice, VisibleText } from '../../ui';
import { focusScreenTab } from '../focusTab';
import { refusalText } from '../refusalText';
import NewKindToggle from '../NewKindToggle';
import '../automations.css';
import AutomationForm from './AutomationForm';
import { clearAutomationDraft, draftScope } from './draft';

/** The form of a new automation, or of one being changed, as a tab of the screen: what is half written stays. */
export default function AutomationTab({ data, open, close, replace, setData }: TabBodyProps<TabData['automation']>) {
  const { t } = useTranslation('automations');
  const { showToast } = useToast();
  const navigate = useNavigate();
  const projectId = useId();
  // Taken once: chosen again in the form, it is not put back when the tab is read again.
  const [asked, setAsked] = useState(data.workflow);
  useEffect(() => {
    if (data.workflow === undefined) return;
    setAsked(data.workflow);
    setData({ ...data, workflow: undefined });
  }, [data.workflow]);

  const openThread = (threadId: number) => {
    open('thread', { threadId });
    close();
    focusScreenTab(`thread:${threadId}`);
  };
  const settings = {
    onProjectSettings: (project: number) => (section: 'settings' | 'repositories') => open('project', { projectId: project, section }),
    onProfileSettings: () => navigate(paths.settings('execution-profiles')),
    onOpenThread: openThread,
  };

  if (data.automationId !== undefined) {
    return (
      <div className="automation-tab">
        <h2 className="automation-title">{t('form.editTitle')}</h2>
        <Existing id={data.automationId}>
          {(automation) => (
            <AutomationForm
              projectId={automation.projectId}
              automation={automation}
              onSaved={(saved) => { showToast(t('form.saved')); openThread(saved.threadId); }}
              // One that is there already stays in its form.
              onMadeWithMore={() => undefined}
              onCancel={() => { clearAutomationDraft(draftScope(automation.id, automation.projectId)); openThread(automation.threadId); }}
              onOpenThread={openThread}
              onProjectSettings={settings.onProjectSettings(automation.projectId)}
              onProfileSettings={settings.onProfileSettings}
            />
          )}
        </Existing>
      </div>
    );
  }

  return (
    <div className="automation-tab">
      <NewKindToggle value="automation" onChange={() => { replace('new-thread', { projectId: data.projectId }); focusScreenTab('new-thread'); }} />
      <h2 className="automation-title">{t('form.newTitle')}</h2>
      <FormField label={t('form.project')} htmlFor={projectId}>
        <ProjectChoice id={projectId} variant="field" value={data.projectId ?? null} onChange={(chosen) => setData({ projectId: chosen })} />
      </FormField>
      {data.projectId !== undefined && (
        <AutomationForm
          key={`${data.projectId}:${asked}`}
          projectId={data.projectId}
          automation={null}
          workflow={asked}
          onSaved={(saved) => { replace('thread', { threadId: saved.threadId }); focusScreenTab(`thread:${saved.threadId}`); }}
          onMadeWithMore={(saved) => replace('automation', { automationId: saved.id })}
          onCancel={close}
          onOpenThread={openThread}
          onProjectSettings={settings.onProjectSettings(data.projectId)}
          onProfileSettings={settings.onProfileSettings}
        />
      )}
    </div>
  );
}

function Existing({ id, children }: { id: number; children: (automation: AutomationView) => ReactNode }) {
  const { t } = useTranslation('automations');
  const loaded = useLoaded<AutomationView>(`automation:${id}`, () => callApiWithStatus('GET /api/automations/:id', { params: { id: String(id) } }));
  if (loaded.data) return children(loaded.data);
  if (!loaded.error) return <LoadingState />;
  return (
    <Notice tone="danger" role="alert" sub={loaded.error.code && <VisibleText text={refusalText(t, loaded.error.code, loaded.error.error)} />} action={<Button size="sm" onClick={loaded.refresh}>{t('retry')}</Button>}>
      {t(loaded.error.code === 'automation_not_found' ? 'form.gone' : 'form.loadFailed')}
    </Notice>
  );
}

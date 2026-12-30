import { SettingsContent, useProjectSettings } from '../../../ProjectSettings';
import ReadScopeGate from '../../../ReadScopeGate';
import type { PersistedTab } from '../../../../hooks/useTabPersistence';
import type { ProjectSectionProps } from './projectSections';

/** The new screen has none of the current screen's tabs for the settings to close. */
const NO_TABS: PersistedTab[] = [];
const closeNothing = () => {};

export default function ProjectSettingsSection(props: ProjectSectionProps) {
  return (
    <ReadScopeGate>
      <Settings {...props} />
    </ReadScopeGate>
  );
}

function Settings({ data }: ProjectSectionProps) {
  const settings = useProjectSettings(data.projectId!, NO_TABS, closeNothing);
  return <SettingsContent settings={settings} alwaysShowSectionPicker />;
}

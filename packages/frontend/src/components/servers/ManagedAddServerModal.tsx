import type { useAddServerForm } from '../../hooks/useAddServerForm';
import { AddServerModal } from '../workspace/ServerModals';

/** The "add a server" dialog, over the form `useAddServerForm` holds. */
export default function ManagedAddServerModal({ form }: { form: ReturnType<typeof useAddServerForm> }) {
  return (
    <AddServerModal
      open={form.addServerModal}
      onClose={() => form.setAddServerModal(false)}
      onSubmit={form.handleAddServer}
      loading={form.addLoading}
      name={form.addName}
      onNameChange={form.setAddName}
      autoInstall={form.addAutoInstall}
      onAutoInstallChange={form.setAddAutoInstall}
      type={form.addType}
      onTypeChange={form.setAddType}
      host={form.addHost}
      onHostChange={form.setAddHost}
      port={form.addPort}
      onPortChange={form.setAddPort}
      token={form.addToken}
      onTokenChange={form.setAddToken}
      muxRuntime={form.addMuxRuntime}
      onMuxRuntimeChange={form.setAddMuxRuntime}
      installSteps={form.addInstallSteps}
    />
  );
}

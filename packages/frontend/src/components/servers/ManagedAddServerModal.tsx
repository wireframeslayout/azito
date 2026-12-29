import type { useServerManagement } from '../../hooks/useServerManagement';
import { AddServerModal } from '../workspace/ServerModals';

/** The "add a server" dialog, over the form `useServerManagement` holds. */
export default function ManagedAddServerModal({ mgmt }: { mgmt: ReturnType<typeof useServerManagement> }) {
  return (
    <AddServerModal
      open={mgmt.addServerModal}
      onClose={() => mgmt.setAddServerModal(false)}
      onSubmit={mgmt.handleAddServer}
      loading={mgmt.addLoading}
      name={mgmt.addName}
      onNameChange={mgmt.setAddName}
      autoInstall={mgmt.addAutoInstall}
      onAutoInstallChange={mgmt.setAddAutoInstall}
      type={mgmt.addType}
      onTypeChange={mgmt.setAddType}
      host={mgmt.addHost}
      onHostChange={mgmt.setAddHost}
      port={mgmt.addPort}
      onPortChange={mgmt.setAddPort}
      token={mgmt.addToken}
      onTokenChange={mgmt.setAddToken}
      muxRuntime={mgmt.addMuxRuntime}
      onMuxRuntimeChange={mgmt.setAddMuxRuntime}
      installSteps={mgmt.addInstallSteps}
    />
  );
}

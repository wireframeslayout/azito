import { useEffect } from 'react';
import { useServerManagement } from '../../../../hooks/useServerManagement';
import ManagedAddServerModal from '../../../servers/ManagedAddServerModal';

/** The server list's "add" dialog, opened each time `openRequest` changes. It stays mounted, so what was typed stays. */
export default function AddServerDialog({ openRequest }: { openRequest: number }) {
  const mgmt = useServerManagement();
  const { setAddServerModal } = mgmt;
  useEffect(() => { setAddServerModal(true); }, [openRequest, setAddServerModal]);
  return <ManagedAddServerModal mgmt={mgmt} />;
}

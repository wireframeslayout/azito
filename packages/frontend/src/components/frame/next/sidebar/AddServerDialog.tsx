import { useEffect } from 'react';
import { useAddServerForm } from '../../../../hooks/useAddServerForm';
import ManagedAddServerModal from '../../../servers/ManagedAddServerModal';

/** The server list's "add" dialog, opened each time `openRequest` changes. It stays mounted, so what was typed stays. */
export default function AddServerDialog({ openRequest }: { openRequest: number }) {
  const form = useAddServerForm();
  const { setAddServerModal } = form;
  useEffect(() => { setAddServerModal(true); }, [openRequest, setAddServerModal]);
  return <ManagedAddServerModal form={form} />;
}

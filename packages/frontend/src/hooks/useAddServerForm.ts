import type { RouteBody } from '@azito/contract';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApi } from '../api/contractClient';
import type { InstallStep } from '../components/ui';
import { useServerStatuses } from './useServerStatuses';
import { useToast } from './useToast';
import type { MuxRuntime } from '@azito/shared';

/** The "add a server" form and its sending. It fetches the list only after adding, never on a timer. */
export function useAddServerForm() {
  const { t } = useTranslation('servers');
  const { refresh: refreshStatuses } = useServerStatuses();
  const { showToast } = useToast();

  const [addServerModal, setAddServerModal] = useState(false);
  const [addName, setAddName] = useState('');
  const [addAutoInstall, setAddAutoInstall] = useState(true);
  const [addType, setAddType] = useState<'agent'>('agent');
  const [addHost, setAddHost] = useState('');
  const [addPort, setAddPort] = useState('3002');
  const [addToken, setAddToken] = useState('');
  const [addMuxRuntime, setAddMuxRuntime] = useState<MuxRuntime>('system');
  const [addInstallSteps, setAddInstallSteps] = useState<InstallStep[]>([]);
  const [addLoading, setAddLoading] = useState(false);

  const refreshAll = useCallback(async () => {
    // refresh は /servers の取得だけを待つ（各サーバーの状態の探査はバックグラウンドで進む）。
    try {
      await refreshStatuses();
    } catch (err) {
      console.warn('[useAddServerForm] refreshAll: refreshStatuses failed:', err);
    }
  }, [refreshStatuses]);

  const handleAddServer = useCallback(async () => {
    if (!addName.trim()) return showToast(t('validation.nameRequired'), { error: true });
    if (!addHost.trim()) return showToast(t('validation.hostRequired'), { error: true });

    if (addAutoInstall) {
      setAddLoading(true);
      setAddInstallSteps([]);
      // Also when the request is refused or does not get there: the button does not stay at "installing".
      const res = await (callApi('POST /api/servers', { body: { name: addName.trim(), host: addHost.trim(), autoInstall: true } }) as Promise<{
        ok?: boolean; error?: string; code?: string; steps?: InstallStep[]; type?: string; fallback?: boolean; startMethod?: string; misaoError?: string;
      }>).finally(() => setAddLoading(false));
      if (res.steps) setAddInstallSteps(res.steps);
      if (res.error && !res.fallback) return showToast(res.code === 'macos_local_network_permission' ? t('localNetwork.guidance') : res.error, { error: true });
      if (res.fallback) {
        showToast(t('toast.agentInstallFellBack', { error: res.error }), { error: true });
      }
      if (res.type === 'agent' && res.startMethod === 'nohup') {
        showToast(t('toast.agentStartedViaNohup'));
      }
      // The agent is installed and registered; only misao is missing, and the server's Setup row can install it again.
      if (res.misaoError) showToast(t('setup.misaoInstallFailedOnAdd', { error: res.misaoError }), { error: true });
      setAddServerModal(false);
      setAddName(''); setAddHost(''); setAddAutoInstall(true);
      setAddType('agent'); setAddPort('3002'); setAddToken('');
      setAddInstallSteps([]);
      refreshAll();
      return;
    }

    if (addType === 'agent') {
      if (!addPort.trim()) return showToast(t('validation.portRequired'), { error: true });
      if (!addToken.trim()) return showToast(t('validation.tokenRequired'), { error: true });
    }
    const body: Record<string, unknown> = {
      name: addName.trim(),
      type: addType,
      host: addHost.trim(),
      muxRuntime: addMuxRuntime,
    };
    if (addType === 'agent') {
      body.agentPort = parseInt(addPort.trim(), 10);
      body.agentToken = addToken.trim();
    }
    const res = await callApi('POST /api/servers', { body: body as RouteBody<'POST /api/servers'> });
    if (res.error) return showToast(res.error, { error: true });
    setAddServerModal(false); setAddName(''); setAddHost('');
    setAddAutoInstall(true); setAddType('agent'); setAddPort('3002'); setAddToken('');
    setAddMuxRuntime('system');
    refreshAll();
  }, [addName, addHost, addAutoInstall, addType, addPort, addToken, addMuxRuntime, refreshAll, showToast, t]);

  return {
    refreshAll,
    handleAddServer,
    addServerModal, setAddServerModal,
    addName, setAddName,
    addAutoInstall, setAddAutoInstall,
    addType, setAddType,
    addHost, setAddHost,
    addPort, setAddPort,
    addToken, setAddToken,
    addMuxRuntime, setAddMuxRuntime,
    addInstallSteps,
    addLoading,
  };
}

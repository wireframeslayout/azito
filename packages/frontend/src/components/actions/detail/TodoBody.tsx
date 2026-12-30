// A to-do as it is read before it is done: the steps, what stops without it, and what it is done with.

import type { RouteResponse } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { useToast } from '../../../hooks/useToast';
import { splitUnusual } from '../../../lib/unusualCharacters';
import type { CodeCopy } from '../../markdownActions';
import { copyText } from '../../storage/storageFiles';
import { useTodoChecks } from '../todoChecks';
import Evidence from './Evidence';
import { AgentText } from './QuoteCard';

function useCodeCopy(): CodeCopy {
  const { t } = useTranslation('workspace');
  const { showToast } = useToast();
  const onCopy = async (source: string, block: HTMLElement) => {
    // Without the Clipboard API, copying moves the focus to a field of its own.
    const button = document.activeElement as HTMLElement | null;
    try {
      await copyText(source);
      button?.focus();
      showToast(t('actions.copy.copied'));
    } catch {
      button?.focus();
      window.getSelection()!.selectAllChildren(block);
      const marked = splitUnusual(source).some((piece) => piece.code);
      showToast(t(marked ? 'actions.copy.selectedMarked' : 'actions.copy.selected'), { error: true });
    }
  };
  return { label: t('actions.copy.button'), hiddenNote: t('actions.copy.hidden'), onCopy: (source, block) => void onCopy(source, block) };
}

export default function TodoBody({ itemKey, detail }: { itemKey: string; detail: RouteResponse<'GET /api/actions/:id'> }) {
  const { t } = useTranslation('workspace');
  const codeCopy = useCodeCopy();
  const [checked, setChecked] = useTodoChecks(itemKey, detail.rev);
  return (
    <>
      {detail.detail && (
        <div className="action-surface">
          <AgentText content={detail.detail} codeCopy={codeCopy} checklist={{ checked, onChange: setChecked }} />
        </div>
      )}
      {detail.blocks && (
        <section className="action-section">
          <h4>{t('actions.detail.blocks')}</h4>
          <div className="action-surface"><AgentText content={detail.blocks} codeCopy={codeCopy} /></div>
        </section>
      )}
      <Evidence evidence={detail.evidence} />
    </>
  );
}

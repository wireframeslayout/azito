import { useTranslation } from 'react-i18next';
import { useToast } from '../../hooks/useToast';
import { copyText } from '../storage/storageFiles';
import { Button } from '../ui';

/** For a text that cannot be saved where it was: the person takes it elsewhere. */
export function CopyTextButton({ text }: { text: string }) {
  const { t } = useTranslation('files');
  const { showToast } = useToast();
  const copy = async () => {
    try {
      await copyText(text);
      showToast(t('editor.textCopied'));
    } catch { showToast(t('viewer.copyFailed')); }
  };
  return <Button size="sm" onClick={() => void copy()}>{t('editor.copyText')}</Button>;
}

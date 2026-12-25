import { useTranslation } from 'react-i18next';
import { useClickOutside } from '../../hooks/useClickOutside';
import { OptionList } from './OptionList';

interface FileMentionPaletteProps {
  files: string[];
  highlight: number;
  onSelect: (path: string) => void;
  onDismiss: () => void;
}

/** The files offered for an `@…` word, above the input like the `/` commands. */
export default function FileMentionPalette({ files, highlight, onSelect, onDismiss }: FileMentionPaletteProps) {
  const { t } = useTranslation('transcript');
  const ref = useClickOutside<HTMLDivElement>(onDismiss);
  return (
    <div ref={ref} role="menu" aria-label={t('promptBar.filePalette')} className="raised-surface file-mention-palette" style={{ background: 'var(--bg-elevated)', boxShadow: 'var(--shadow-2)' }}>
      <OptionList options={files.map((path) => ({ value: path, label: path }))} selectedValues={new Set()} activeValue={files[highlight]} onSelect={onSelect} />
    </div>
  );
}

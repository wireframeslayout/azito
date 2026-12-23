import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { formatSizeCompact } from '../../../utils/formatSize';
import { Button, ResponsiveDialog } from '../../ui';
import { Icon } from '../../ui/Icon';
import { fileIconFor } from '../fileIconFor';
import type { ConflictQuestion } from './FileUploadProvider';
import { isSameScope, type UploadScope } from './uploadItems';

/** The one question of an upload: what to do with the names already taken. Closing it sends nothing. */
export function UploadConflictDialog({ question, viewing }: { question: ConflictQuestion; viewing: UploadScope }) {
  const { t, i18n } = useTranslation('files');
  const mobile = useIsMobile();
  const keepBoth = useRef<HTMLButtonElement>(null);
  const { items, answer, origin } = question;
  const describe = (time: number | undefined, size: number | undefined): string => [
    time === undefined ? null : new Intl.DateTimeFormat(i18n.language, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(time),
    size === undefined ? null : formatSizeCompact(size),
  ].filter(Boolean).join(' · ');

  return (
    <ResponsiveDialog mobile={mobile} title={t('upload.conflict.title', { count: items.length })} onClose={() => answer(null)} initialFocusRef={keepBoth} maxWidth={480}>
      {!isSameScope(origin, viewing) && <p className="upload-conflict-place">{origin.serverName} · {origin.destination}</p>}
      <ul className="upload-conflicts">
        {items.map(({ path, existing, file }) => {
          const { icon, color } = fileIconFor(file.name);
          return (
            <li key={path}>
              <Icon name={existing.kind === 'directory' ? 'files' : icon} size={16} style={{ color }} />
              <div>
                <div className="upload-conflict-name">{path}</div>
                <small>{t('upload.conflict.compare', { now: describe(existing.mtimeMs, existing.size) || t(`upload.conflict.kinds.${existing.kind}`), next: describe(file.lastModified, file.size) })}</small>
                {existing.unverifiable && <small>{t(`upload.reasons.unverifiable_${existing.unverifiable}`)}</small>}
              </div>
            </li>
          );
        })}
      </ul>
      <div className="upload-conflict-actions">
        <Button variant="danger" type="button" onClick={() => answer('overwrite')}>{t('upload.conflict.overwrite')}</Button>
        <Button type="button" onClick={() => answer('skip')}>{t('upload.conflict.skip')}</Button>
        <Button ref={keepBoth} variant="primary" type="button" onClick={() => answer('keepBoth')}>{t('upload.conflict.keepBoth')}</Button>
      </div>
    </ResponsiveDialog>
  );
}

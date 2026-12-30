import { useTranslation } from 'react-i18next';
import { formatRelativeTime } from '../../../utils/time';
import MarkdownRenderer from '../../MarkdownRenderer';
import { VisibleText } from '../../ui';
import { useNoteWriter } from './noteWriter';
import type { ThreadNote } from './ThreadNoteBackend';

/** The note as it was saved. */
export default function NoteView({ note }: { note: ThreadNote }) {
  const { t, i18n } = useTranslation('workspace');
  const writer = useNoteWriter();
  if (note.version === 0 || note.body.trim() === '' || note.updatedAt === null) {
    return <p className="references-empty">{t('threadReferences.note.empty')}</p>;
  }
  return (
    <>
      <p className="reference-note-by">
        <VisibleText text={writer(note.updatedBy)} oneLine /> · <time dateTime={note.updatedAt} title={new Date(note.updatedAt).toLocaleString(i18n.language)}>{formatRelativeTime(note.updatedAt)}</time>
      </p>
      <MarkdownRenderer key={i18n.language} content={note.body} className="reference-note-body"
        remoteImageLabel={(url) => t('threadReferences.note.loadImage', { url })}
      />
    </>
  );
}

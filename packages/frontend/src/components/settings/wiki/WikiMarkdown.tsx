import { useTranslation } from 'react-i18next';
import MarkdownRenderer from '../../MarkdownRenderer';

/** A wiki page's body: written by agents, so nothing outside is fetched until the person asks. */
export function WikiMarkdown({ content }: { content: string }) {
  const { t, i18n } = useTranslation('wiki');
  return <MarkdownRenderer key={i18n.language} content={content} remoteImageLabel={(url) => t('loadImage', { url })} />;
}

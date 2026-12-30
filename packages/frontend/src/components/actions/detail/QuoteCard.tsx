// Text that somebody else wrote, shown as that: inside its own surface, saying whose it is, and with nothing in it that loads
// or passes for a part of the screen.

import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import MarkdownRenderer from '../../MarkdownRenderer';
import { Button, VisibleText } from '../../ui';

export function AgentMarkdown({ content }: { content: string }) {
  const { t, i18n } = useTranslation('workspace');
  return <MarkdownRenderer key={i18n.language} content={content} quoted remoteImageLabel={(url) => t('actions.detail.loadImage', { url })} />;
}

interface QuoteCardProps {
  /** Said above the text: what kind of text it is, and that the hub has not checked it. */
  label: string;
  content: string;
  source?: string;
  /** When the content is from. */
  when?: string;
  url?: string;
}

export default function QuoteCard({ label, content, source, when, url }: QuoteCardProps) {
  const { t } = useTranslation('workspace');
  const [full, setFull] = useState(false);
  const [cut, setCut] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const bodyId = useId();

  useEffect(() => {
    const element = body.current!;
    const measure = () => { if (!full) setCut(element.scrollHeight > element.clientHeight); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element.firstElementChild!);
    return () => observer.disconnect();
  }, [content, full]);

  return (
    <figure className="action-quote">
      <figcaption>
        <span className="action-quote-label">{label}</span>
        {(source || when) && (
          <span className="action-quote-meta">
            {source && <span><VisibleText text={source} oneLine /></span>}
            {when && <span>{when}</span>}
          </span>
        )}
      </figcaption>
      <div ref={body} id={bodyId} className={full ? 'action-quote-body' : 'action-quote-body is-clamped'}>
        <AgentMarkdown content={content} />
      </div>
      {cut && (
        <Button size="sm" variant="ghost" aria-expanded={full} aria-controls={bodyId} onClick={() => setFull((value) => !value)}>
          {t(full ? 'actions.detail.showLess' : 'actions.detail.showAll')}
        </Button>
      )}
      {url && (
        <a className="action-quote-link" href={url} target="_blank" rel="noopener noreferrer"><VisibleText text={url} oneLine /></a>
      )}
    </figure>
  );
}

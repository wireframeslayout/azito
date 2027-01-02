// Text that somebody else wrote, shown as that: inside its own surface, saying whose it is, and with nothing in it that loads
// or passes for a part of the screen.

import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Checklist, CodeCopy } from '../../markdownActions';
import MarkdownRenderer from '../../MarkdownRenderer';
import { Button, VisibleText } from '../../ui';
import SourceText from './SourceText';

interface AgentTextProps {
  content: string;
  codeCopy?: CodeCopy;
  checklist?: Checklist;
}

function AgentMarkdown(props: AgentTextProps & { onUnshown: (unshown: boolean) => void }) {
  const { t, i18n } = useTranslation('workspace');
  const { content } = props;
  const drawn = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);

  // A table that runs off to the right looks like one that ends there.
  useEffect(() => {
    const element = drawn.current!;
    const measure = () => setWide([...element.querySelectorAll('.md-table-wrap')].some((table) => table.scrollWidth > table.clientWidth + 1));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [content, i18n.language]);

  return (
    <div ref={drawn}>
      {wide && <p className="action-unshown">{t('actions.detail.wideTable')}</p>}
      <MarkdownRenderer key={i18n.language} {...props} quoted />
    </div>
  );
}

/** Says where the drawn text leaves something of the written one out. */
function Unshown() {
  const { t } = useTranslation('workspace');
  return <p className="action-unshown">{t('actions.detail.unshown')}</p>;
}

/** Text somebody else wrote, drawn, with the way to read it as it was written. */
export function AgentText(props: AgentTextProps) {
  const [unshown, setUnshown] = useState(false);
  const { content } = props;
  return (
    <>
      {unshown && <Unshown />}
      <AgentMarkdown {...props} onUnshown={setUnshown} />
      <SourceText text={content} />
    </>
  );
}

/** Every second piece stood between backquotes. */
const Named = ({ text }: { text: string }) => text.split(/`([^`]*)`/).map((piece, index) => (
  index % 2 === 1 ? <code key={index} className="action-quote-name raised-surface"><VisibleText text={piece} /></code> : <VisibleText key={index} text={piece} />
));

interface QuoteCardProps {
  /** Said above the text: what kind of text it is, and that the hub has not checked it. */
  label: string;
  content: string;
  source?: string;
  /** When the content is from. */
  when?: string;
  url?: string;
  /** Shown as it is written, nothing of it drawn: a text of the hub's own that quotes others. */
  plain?: boolean;
  /** Of a `plain` text of the hub's own: what stands between backquotes in it is a name, and is drawn as one. */
  marksNames?: boolean;
}

export default function QuoteCard({ label, content, source, when, url, plain, marksNames }: QuoteCardProps) {
  const { t } = useTranslation('workspace');
  const [full, setFull] = useState(false);
  const [unshown, setUnshown] = useState(false);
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
      {unshown && <Unshown />}
      <div ref={body} id={bodyId} className={full ? 'action-quote-body' : 'action-quote-body is-clamped'}>
        {plain
          ? <p className="action-quote-plain">{marksNames ? <Named text={content} /> : <VisibleText text={content} />}</p>
          : <AgentMarkdown content={content} onUnshown={setUnshown} />}
      </div>
      {cut && (
        <Button size="sm" variant="ghost" aria-expanded={full} aria-controls={bodyId} onClick={() => setFull((value) => !value)}>
          {t(full ? 'actions.detail.showLess' : 'actions.detail.showAll')}
        </Button>
      )}
      {!plain && <SourceText text={content} />}
      {url && (
        <a className="action-quote-link" href={url} target="_blank" rel="noopener noreferrer"><VisibleText text={url} oneLine /></a>
      )}
    </figure>
  );
}

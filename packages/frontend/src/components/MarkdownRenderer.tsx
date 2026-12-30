import { useEffect, useRef } from 'react';
import { buildMarkdownHtml } from './markdownHtml';
import DOMPurify from 'dompurify';
import { loadOnClick, sanitizeQuoted, sanitizeWithoutRemote } from './remoteMedia';
import { revealUnusual } from '../lib/unusualCharacters';
import { randomUuid } from '../lib/uuid';
import { addCopyButtons, addTaskBoxes, type Checklist, type CodeCopy } from './markdownActions';
import { leavesTextOut } from './unshownText';

interface MarkdownRendererProps {
  content: string;
  className?: string;
  style?: React.CSSProperties;
  /** For text someone else wrote: nothing is fetched to show it, and `label` words the button that loads an image. */
  remoteImageLabel?: (url: string) => string;
  /** With `remoteImageLabel`, for text somebody is about to act on: see `sanitizeQuoted`. */
  quoted?: boolean;
  /** With `quoted`: told after each drawing whether some of the text is not on screen. */
  onUnshown?: (unshown: boolean) => void;
  /** A button beside each code block. Its words are read when the text is drawn. */
  codeCopy?: CodeCopy;
  /** The boxes of `- [ ]` can be ticked. */
  checklist?: Checklist;
}

export default function MarkdownRenderer({ content, className, style, remoteImageLabel, quoted, onUnshown, codeCopy, checklist }: MarkdownRendererProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const boxes = useRef<{ input: HTMLInputElement; written: boolean }[]>([]);
  // What the controls added to the text call, as it is now.
  const actions = useRef({ codeCopy, checklist });
  actions.current = { codeCopy, checklist };

  useEffect(() => {
    if (!containerRef.current) return;

    const marks = { nonce: randomUuid(), copy: codeCopy !== undefined, tasks: checklist !== undefined };
    const { html, mermaidBlocks, codes, tasks } = buildMarkdownHtml(content, quoted, marks);
    const sanitize = quoted ? sanitizeQuoted : sanitizeWithoutRemote;
    containerRef.current.innerHTML = remoteImageLabel ? sanitize(html, remoteImageLabel) : DOMPurify.sanitize(html);

    // A diagram can name images in its labels: in text from someone else it is shown as its source.
    if (remoteImageLabel) {
      containerRef.current.querySelectorAll('.mermaid-placeholder').forEach((el) => {
        const pre = document.createElement('pre');
        const source = mermaidBlocks[parseInt(el.getAttribute('data-idx') || '0', 10)] ?? '';
        pre.textContent = quoted ? revealUnusual(source) : source;
        el.replaceWith(pre);
      });
      if (quoted) onUnshown?.(leavesTextOut(content, containerRef.current.textContent!));
    } else if (mermaidBlocks.length > 0) {
      import('mermaid').then(({ default: mermaid }) => {
        mermaid.initialize({ startOnLoad: false, theme: 'dark', securityLevel: 'strict' });
        const placeholders = containerRef.current?.querySelectorAll('.mermaid-placeholder');
        placeholders?.forEach(async (el) => {
          const idx = parseInt(el.getAttribute('data-idx') || '0', 10);
          const code = mermaidBlocks[idx];
          if (!code) return;
          try {
            const id = `mermaid-${Date.now()}-${idx}`;
            const { svg } = await mermaid.render(id, code);
            el.innerHTML = svg;
          } catch {
            el.innerHTML = `<pre style="color: var(--danger);">Mermaid render error</pre>`;
          }
        });
      });
    }
    if (codeCopy) addCopyButtons(containerRef.current, marks.nonce, codes, codeCopy, (source, block) => actions.current.codeCopy!.onCopy(source, block));
    boxes.current = addTaskBoxes(containerRef.current, marks.nonce, tasks, (checked) => actions.current.checklist!.onChange(checked));
    // The label is worded anew on every render; it only changes with the language, which remounts the screen's text.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content]);

  // Apart from the drawing, so that ticking keeps the focus and the place.
  useEffect(() => {
    const checked = checklist?.checked;
    boxes.current.forEach(({ input, written }, index) => { input.checked = checked ? checked.includes(index) : written; });
  });

  return (
    <div
      ref={containerRef}
      onClick={remoteImageLabel ? loadOnClick : undefined}
      className={`md-content ${className || ''}`}
      style={{
        ...style,
      }}
    />
  );
}

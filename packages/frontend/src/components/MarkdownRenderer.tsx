import { useEffect, useRef } from 'react';
import { buildMarkdownHtml } from './markdownHtml';
import DOMPurify from 'dompurify';
import { loadOnClick, sanitizeQuoted, sanitizeWithoutRemote } from './remoteMedia';
import { revealUnusual } from '../lib/unusualCharacters';
import { drawnText, leavesTextOut } from './unshownText';
import { buildLiteralHtml } from './literalMarkdown';

/** Draws a text somebody is about to act on; true where some of it is not on screen. */
function drawQuoted(container: HTMLElement, content: string, label: (url: string) => string): boolean {
  try {
    const { html, source } = buildLiteralHtml(content);
    container.innerHTML = sanitizeQuoted(html, label);
    return leavesTextOut(source, drawnText(container));
  } catch {
    // What cannot be drawn is still to be read: the text as it was written.
    const written = document.createElement('pre');
    written.className = 'md-raw';
    written.textContent = revealUnusual(content);
    container.replaceChildren(written);
    return false;
  }
}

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
}

export default function MarkdownRenderer({ content, className, style, remoteImageLabel, quoted, onUnshown }: MarkdownRendererProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!containerRef.current) return;

    if (quoted && remoteImageLabel) {
      onUnshown?.(drawQuoted(containerRef.current, content, remoteImageLabel));
      return;
    }

    const { html, mermaidBlocks } = buildMarkdownHtml(content);
    containerRef.current.innerHTML = remoteImageLabel ? sanitizeWithoutRemote(html, remoteImageLabel) : DOMPurify.sanitize(html);

    // A diagram can name images in its labels: in text from someone else it is shown as its source.
    if (remoteImageLabel) {
      containerRef.current.querySelectorAll('.mermaid-placeholder').forEach((el) => {
        const pre = document.createElement('pre');
        pre.textContent = mermaidBlocks[parseInt(el.getAttribute('data-idx') || '0', 10)] ?? '';
        el.replaceWith(pre);
      });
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
    // The label is worded anew on every render; it only changes with the language, which remounts the screen's text.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content]);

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

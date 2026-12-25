import { useEffect, useRef } from 'react';
import { buildMarkdownHtml } from './markdownHtml';
import DOMPurify from 'dompurify';
import { loadOnClick, sanitizeWithoutRemote } from './remoteMedia';

interface MarkdownRendererProps {
  content: string;
  className?: string;
  style?: React.CSSProperties;
  /** For text someone else wrote: nothing is fetched to show it, and `label` words the button that loads an image. */
  remoteImageLabel?: (url: string) => string;
}

export default function MarkdownRenderer({ content, className, style, remoteImageLabel }: MarkdownRendererProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!containerRef.current) return;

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

// For Markdown that a person did not write (the wiki holds what agents wrote): showing it must not make the browser fetch
// anything from anywhere. Images become a button with their address; other things that load are taken out.
import DOMPurify from 'dompurify';
import { revealUnusual } from '../lib/unusualCharacters';

const FORBID_TAGS = ['video', 'audio', 'source', 'track', 'picture', 'iframe', 'frame', 'object', 'embed', 'svg', 'math', 'style', 'link', 'input', 'form', 'area', 'map'];
const FORBID_ATTR = ['style', 'src', 'srcset', 'poster', 'background', 'ping', 'xlink:href', 'data', 'lowsrc', 'dynsrc'];
const BUTTON_CLASS = 'md-remote';
const LOADABLE = /^(https?:\/\/|data:image\/)/i;

/** Sanitized HTML that loads nothing. `label` words the button that stands for an image. */
export function sanitizeWithoutRemote(html: string, label: (url: string) => string): string {
  return DOMPurify.sanitize(withoutImages(html, label), { FORBID_TAGS, FORBID_ATTR });
}

const writtenOf = (element: Element): string | null => {
  const written = element.getAttribute('data-to');
  return written === null ? null : decodeURIComponent(written);
};

function withoutImages(html: string, label: (url: string) => string, withAlt = false): string {
  // The content of a template belongs to a document without a browsing context: nothing in it is fetched (HTML, "template
  // contents"). e2e/specs/wiki-remote.spec.ts counts the requests in a real browser.
  const template = document.createElement('template');
  template.innerHTML = html;
  const parsed = template.content;
  // A button written in the text must not pass for one of ours.
  parsed.querySelectorAll('button').forEach((button) => button.replaceWith(...button.childNodes));
  parsed.querySelectorAll('img').forEach((image) => {
    const url = image.getAttribute('src') ?? '';
    const button = template.content.ownerDocument.createElement('button');
    button.type = 'button';
    button.className = BUTTON_CLASS;
    button.dataset.url = url;
    button.dataset.alt = image.getAttribute('alt') ?? '';
    const alt = image.getAttribute('alt') ?? '';
    const written = writtenOf(image) ?? url;
    // In the order they were written: what stands for the image, then its address.
    button.textContent = withAlt && alt ? `${alt} — ${label(written)}` : label(written);
    image.replaceWith(button);
  });
  return template.innerHTML;
}

/** What Markdown itself makes, and the button that stands for an image. Nothing else gets through. */
const QUOTED_TAGS = [
  'p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'del', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'a',
  'table', 'thead', 'tbody', 'tr', 'th', 'td', 'div', 'button',
];
const QUOTED_ATTR = ['href', 'class', 'align', 'start', 'type', 'data-url', 'data-alt', 'data-idx', 'data-to'];
/** The classes the renderer itself writes; any other could make the text look like a part of the screen. */
const OWN_CLASS = /^(md-|language-|mermaid-placeholder$)/;

/** Whether the words of a link say where it goes. */
const saysWhere = (words: string, href: string) => [words, `mailto:${words}`, encodeURI(words), `${words}/`, `${encodeURI(words)}/`].includes(href);

/**
 * For text somebody is about to act on: nothing is loaded, only what Markdown makes is let through (the HTML in the text is
 * shown as text before this, see `buildMarkdownHtml`), a link says where it goes and opens elsewhere, and what the eye cannot
 * tell is named.
 */
export function sanitizeQuoted(html: string, label: (url: string) => string): string {
  const template = document.createElement('template');
  template.innerHTML = DOMPurify.sanitize(withoutImages(html, label, true), {
    ALLOWED_TAGS: QUOTED_TAGS, ALLOWED_ATTR: QUOTED_ATTR, ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
  });
  template.content.querySelectorAll('[class]').forEach((element) => {
    const own = [...element.classList].filter((name) => OWN_CLASS.test(name));
    if (own.length > 0) element.setAttribute('class', own.join(' '));
    else element.removeAttribute('class');
  });
  template.content.querySelectorAll('a').forEach((link) => {
    link.setAttribute('target', '_blank');
    link.setAttribute('rel', 'noopener noreferrer');
    const href = link.getAttribute('href');
    const written = writtenOf(link);
    link.removeAttribute('data-to');
    // Where the address is one the sanitizer drops, it is all the more to be read.
    if (written === null || written === link.textContent || (href !== null && saysWhere(link.textContent!, href))) return;
    const destination = document.createElement('span');
    destination.className = 'md-link-dest';
    destination.textContent = ` (${written})`;
    link.append(destination);
  });
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) node.textContent = revealUnusual(node.textContent!);
  return template.innerHTML;
}

/** A click on such a button loads that one image. */
export function loadOnClick(event: { target: EventTarget | null; preventDefault: () => void }): void {
  const button = (event.target as Element | null)?.closest?.<HTMLButtonElement>(`button.${BUTTON_CLASS}`);
  if (!button) return;
  event.preventDefault();
  const url = button.dataset.url ?? '';
  if (!LOADABLE.test(url)) return;
  const image = document.createElement('img');
  image.referrerPolicy = 'no-referrer';
  image.alt = button.dataset.alt ?? '';
  image.src = url;
  button.replaceWith(image);
}

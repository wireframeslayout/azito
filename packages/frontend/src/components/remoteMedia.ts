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
    button.textContent = label(url);
    image.replaceWith(button);
  });
  return DOMPurify.sanitize(template.innerHTML, { FORBID_TAGS, FORBID_ATTR });
}

/** The classes the renderer itself writes; any other could make the text look like a part of the screen. */
const OWN_CLASS = /^(md-|language-|mermaid-placeholder$)/;
const QUOTED_FORBIDDEN = ['id', 'role', 'tabindex', 'accesskey', 'autofocus', 'contenteditable', 'draggable', 'name'];
const KEPT_DATA = ['data-url', 'data-alt', 'data-idx'];

/**
 * For text somebody is about to act on: nothing is loaded, and besides, nothing in it passes for a part of the screen, a link
 * opens elsewhere, and what the eye cannot tell is named.
 */
export function sanitizeQuoted(html: string, label: (url: string) => string): string {
  const template = document.createElement('template');
  template.innerHTML = sanitizeWithoutRemote(html, label);
  template.content.querySelectorAll('select, textarea, option').forEach((element) => element.replaceWith(...element.childNodes));
  template.content.querySelectorAll('*').forEach((element) => {
    for (const { name } of [...element.attributes]) {
      const data = name.startsWith('data-') && !KEPT_DATA.includes(name);
      if (data || name.startsWith('aria-') || QUOTED_FORBIDDEN.includes(name)) element.removeAttribute(name);
    }
    const own = [...element.classList].filter((name) => OWN_CLASS.test(name));
    if (own.length > 0) element.setAttribute('class', own.join(' '));
    else element.removeAttribute('class');
    if (element.tagName === 'A') {
      element.setAttribute('target', '_blank');
      element.setAttribute('rel', 'noopener noreferrer');
    }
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

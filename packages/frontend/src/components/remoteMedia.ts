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
  const template = document.createElement('template');
  template.innerHTML = html;
  // What is carried beside an element is the renderer's to say: the text's own is dropped before anything reads it.
  template.content.querySelectorAll('*').forEach((element) => {
    for (const { name } of [...element.attributes]) if (name.startsWith('data-') && name !== 'data-idx') element.removeAttribute(name);
  });
  return DOMPurify.sanitize(withoutImages(template.innerHTML, (image) => [label(image.getAttribute('src') ?? '')]), { FORBID_TAGS, FORBID_ATTR });
}

/** The image as a button that names it and loads it when pressed; `words` is what the button says. */
function withoutImages(html: string, words: (image: HTMLImageElement) => (string | Node)[]): string {
  // The content of a template belongs to a document without a browsing context: nothing in it is fetched (HTML, "template
  // contents"). e2e/specs/wiki-remote.spec.ts counts the requests in a real browser.
  const template = document.createElement('template');
  template.innerHTML = html;
  const parsed = template.content;
  // A button written in the text must not pass for one of ours.
  parsed.querySelectorAll('button').forEach((button) => button.replaceWith(...button.childNodes));
  parsed.querySelectorAll('img').forEach((image) => {
    const button = parsed.ownerDocument.createElement('button');
    button.type = 'button';
    button.className = BUTTON_CLASS;
    button.dataset.url = image.getAttribute('src') ?? '';
    button.dataset.alt = image.getAttribute('alt') ?? '';
    button.append(...words(image));
    image.replaceWith(button);
  });
  return template.innerHTML;
}

/** What Markdown itself makes, and the button that stands for an image. Nothing else gets through. */
const QUOTED_TAGS = [
  'p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'del', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'a',
  'table', 'thead', 'tbody', 'tr', 'th', 'td', 'div', 'span', 'button',
];
const QUOTED_ATTR = ['href', 'class', 'align', 'type', 'data-url', 'data-alt', 'data-to', 'data-before', 'data-after', 'data-open', 'data-close'];
/** The classes the renderer itself writes; any other could make the text look like a part of the screen. */
const OWN_CLASS = /^(md-|language-)/;

const carried = (element: Element, name: string): string | null => {
  const value = element.getAttribute(`data-${name}`);
  return value === null ? null : decodeURIComponent(value);
};

/** Words of the screen's own inside a drawing: they are not looked for in the source. */
function extra(text: string): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = 'md-extra';
  span.textContent = text;
  return span;
}

/** An element holding `children`, with the marks that stood before and after them in the source. */
function marked(before: string, after: string, ...children: (string | Node)[]): HTMLSpanElement {
  const span = document.createElement('span');
  if (before) span.setAttribute('data-before', encodeURIComponent(before));
  if (after) span.setAttribute('data-after', encodeURIComponent(after));
  span.append(...children);
  return span;
}

/** The alternative text and then the address, as they were written. */
function quotedImage(image: HTMLImageElement, label: (url: string) => string): Node[] {
  const to = carried(image, 'to') ?? image.getAttribute('src') ?? '';
  const open = carried(image, 'open');
  const alt = image.getAttribute('alt') ?? '';
  const name = marked(carried(image, 'before') ?? '', open ?? carried(image, 'after') ?? '', alt);
  const said = label(to);
  const at = said.indexOf(to);
  // Where the address was not written at the image, all of what the button says of it is the screen's own.
  const address = open === null || at < 0
    ? [extra(said)]
    : [extra(said.slice(0, at)), marked('', carried(image, 'close') ?? '', to), extra(said.slice(at + to.length))];
  return [name, ...(alt ? [extra(' — ')] : []), ...address];
}

/** Whether the words of a link say where it goes. */
function saysWhere(words: string, to: string): boolean {
  const plain = (address: string) => address.replace(/^mailto:/, '').replace(/\/$/, '');
  return plain(words) === plain(to);
}

/** A link says where it goes, where its words do not, and opens elsewhere. */
function quotedLink(link: HTMLAnchorElement): void {
  link.setAttribute('target', '_blank');
  link.setAttribute('rel', 'noopener noreferrer');
  const to = carried(link, 'to')!;
  const open = carried(link, 'open');
  const close = carried(link, 'close') ?? '';
  for (const name of ['data-to', 'data-open', 'data-close']) link.removeAttribute(name);
  const mark = (value: string) => link.setAttribute('data-after', encodeURIComponent(value));
  if (saysWhere(link.textContent!, to)) {
    if (open !== null) mark(`${open}${to}${close}`);
    return;
  }
  if (open === null) {
    link.append(extra(` (${to})`));
    return;
  }
  mark(open);
  const destination = marked('', close, extra(' ('), to, extra(')'));
  destination.className = 'md-link-dest';
  link.after(destination);
}

/**
 * For the drawing of `buildLiteralHtml`, of text somebody is about to act on: nothing is loaded, only what Markdown makes is let
 * through, a link says where it goes, and what the eye cannot tell is named.
 */
export function sanitizeQuoted(html: string, label: (url: string) => string): string {
  const template = document.createElement('template');
  template.innerHTML = DOMPurify.sanitize(withoutImages(html, (image) => quotedImage(image, label)), {
    ALLOWED_TAGS: QUOTED_TAGS, ALLOWED_ATTR: QUOTED_ATTR, ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
  });
  template.content.querySelectorAll('[class]').forEach((element) => {
    const own = [...element.classList].filter((name) => OWN_CLASS.test(name));
    if (own.length > 0) element.setAttribute('class', own.join(' '));
    else element.removeAttribute('class');
  });
  template.content.querySelectorAll('a').forEach(quotedLink);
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

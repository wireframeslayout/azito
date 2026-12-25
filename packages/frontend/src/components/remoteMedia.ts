// For Markdown that a person did not write (the wiki holds what agents wrote): showing it must not make the browser fetch
// anything from anywhere. Images become a button with their address; other things that load are taken out.
import DOMPurify from 'dompurify';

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

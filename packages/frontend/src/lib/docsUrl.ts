/** The tag of a release build, whose documents describe that version (see build-hub.ts); a screen run from source reads the newest. */
const DOCS_BASE_URL = `https://github.com/wireframeslayout/azito/blob/${import.meta.env.VITE_AZITO_DOCS_REF ?? 'master'}/docs`;

export type DocsPage = 'isolated-execution' | 'security-setup' | 'devices' | 'install-and-update' | 'windows-agent';

/** A heading's anchor in each language's page. */
export interface DocsSection { ja: string; en: string }

/** devices.md: where the UI token is found. */
export const UI_TOKEN_SECTION: DocsSection = { ja: 'ui-トークンの確かめ方', en: 'finding-the-ui-token' };

/**
 * Builds a GitHub blob URL for a docs page, choosing `ja`/`en` from the
 * current display language. Docs live only in the repository (the hub does
 * not serve them), so the link always points at GitHub rather than a local
 * route.
 *
 * `language` is matched case-insensitively against a leading `ja` (so `ja`,
 * `ja-JP`, `JA` all resolve to the Japanese doc); anything else — including
 * an unset/unknown/empty language — falls back to `en`.
 */
export function buildDocsUrl(language: string, page: DocsPage, section?: DocsSection): string {
  const lang = language.toLowerCase().startsWith('ja') ? 'ja' : 'en';
  const hash = section ? `#${encodeURIComponent(section[lang])}` : '';
  return `${DOCS_BASE_URL}/${lang}/${page}.md${hash}`;
}

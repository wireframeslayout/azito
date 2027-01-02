import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';

/*
 * --text-dim of a whole-app theme reads only on resting surfaces (textColors.ts). This reads the sources and
 * fails on a lighter background that nothing switches to the floating dim text.
 * Not detected: a class whose condition is the reverse of the background's, a dim color inherited from an ancestor
 * (a class further down does not change it), and a surface painted with color-mix (or rgba / hex) directly.
 */
const SRC = fileURLToPath(new URL('..', import.meta.url));
const LIGHT = /var\(--(bg-hover|bg-elevated|bg-solid|bg-active|input-bg-active|selected-bg(-strong)?|(accent|red|green|orange|purple|success|warning|danger)-a(08|15|35))\b/;
const globalCss = readFileSync(join(SRC, 'styles/global.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

const listed = globalCss
  .match(/:root\[data-bg-scope="app"\] :where\(([^{]*)\)\s*\{\s*--text-dim:\s*var\(--floating-text\);\s*\}/)![1]
  .split(',')
  .map(selector => selector.trim());
/** Selectors whose element, and everything in it, reads the floating dim text (or the fixed default one). */
const switching = [...listed, '.floating-surface', '.upload-card', '.glass-popover', '.fixed-dark-surface'];
/** Classes that switch at rest, and those that switch only while hovered. */
const restClasses = switching.filter(s => /^\.[\w-]+$/.test(s)).map(s => s.slice(1));
const hoverClasses = [...restClasses, ...switching.flatMap(s => s.match(/^\.([\w-]+):hover(:not\(:disabled\))?$/)?.[1] ?? [])];

/** Places the reader below cannot clear, each with why it needs no switch. Key: file, then declaration or selector. */
const EXCEPTIONS: Record<string, string> = {
  'styles/global.css body': 'covered by the backdrop, which paints the theme background over it in a whole-app theme',
  'styles/global.css .resize-handle-inner:hover::after': 'a drag handle, no text',
  'styles/global.css .storage-skeleton > span': 'a loading bar, no text',
  'components/actions/actions.css .action-skeleton-row span': 'a loading bar, no text',
  'components/threads/threadTree.css .thread-skeleton span:not(.sr-only)': 'a loading bar, no text',
  'styles/global.css .transcript-bubble .md-content :not(pre) > code': 'sets color: var(--text); markdown has no dim text',
  'styles/global.css .transcript-bubble .md-content pre': 'sets color: var(--text); markdown has no dim text',
  'styles/global.css .transcript-bubble .md-content th': 'sets color: var(--text); markdown has no dim text',
  'styles/global.css .count-pill': 'written in --warning-text, no dim text',
  'components/frame/next/mobile/mobileFrame.css .next-mobile-nav-count': 'the opaque ground of a count pill, written in --warning-text',
  'styles/global.css .azito-segmented button:hover': 'sets color: var(--text) on a single label',
  'styles/global.css .azito-segmented button[aria-pressed="true"]': 'sets color: var(--segment-selected-text) on a single label',
  'styles/global.css .context-menu': 'ContextMenu puts .floating-surface on it',
  'styles/global.css .menu-item:focus:not(.row-selected)': 'only inside .context-menu / .bottom-sheet, both .floating-surface',
  'styles/global.css .bottom-sheet': 'BottomSheet puts .floating-surface on it',
  'styles/global.css .storage-drop-hint': 'StorageBrowser puts .floating-surface on it',
  'styles/global.css .input-suggest': 'InputSuggest puts .floating-surface on it',
  'styles/global.css .browser-reconnect-overlay': 'a translucent scrim behind .browser-reconnect-pill, no text of its own',
  'components/threads/activity/activity.css .activity-popover': 'AnchoredPanel puts .floating-surface on it',
  'components/transcript/transcript.css .subagent-panel': 'SubagentMenu puts .floating-surface on it',
  'styles/global.css .input-suggest .option-match': 'sets color: var(--text), a mark with no dim text',
  'styles/global.css .drag-ghost': 'a name in var(--text), no dim text',
  'styles/global.css .tree-drop-hint': 'sets color: var(--text), no dim text',
  'styles/global.css .breadcrumb-crumb.is-drop-target': 'sets color: var(--text) on a single label',
  'styles/global.css .global-search-header .global-search-filter': 'only inside .overlay-panel, which is listed',
  'styles/global.css .global-search-row[aria-selected=true]': 'only inside .overlay-panel, which is listed',
  'components/preview/xlsxThemeStyles.ts': 'the spreadsheet library\'s own parts, written in --surface-fg, never --text-dim',
  'components/ProjectSidebar.tsx#globalButtonStyle': 'the lit (active) state writes in --accent; --text-dim only when transparent',
  'components/workspace/LocalMenu.tsx#btnStyle': 'the lit (active) state writes in --accent; --text-dim only when transparent',
  'components/diff/DiffHunkView.tsx#LINE_STYLES': 'the row that paints it carries .raised-surface',
  'components/editor/CodeEditorView.tsx#customTheme': '.cm-activeLineGutter is listed; the other lit parts hold code, not dim text',
  'components/statusbar/HealthDot.tsx#HEALTH_CHIP_TOKENS': 'painted only by ServerHealthSheet, a .raised-surface sheet',
  'components/task/StatusDropdown.tsx#badgeColors': 'painted on the badge button, which carries .raised-surface',
  'components/ui/Badge.tsx#TONE_COLORS': 'the tinted tones write in their own color; the dim one is on --bg',
  'components/ui/Chip.tsx#TONE_STYLES': 'the tinted tones write in their own color',
  'components/ui/ListRow.tsx#ICON_TONES': 'the tinted icon is --accent; the dim one has no background',
  'components/ui/MobileKeyboardOverlay.tsx#CONTROL_ROW_BUTTONS': 'on .fixed-dark-surface, written in --accent',
};

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)]);

/** Whether a listed selector matches the element the selector names, or an ancestor of it. */
function covered(selector: string): boolean {
  const plain = selector
    .replace(/:not\(\.[\w-]+\)/g, '') // "not .x" is no .x
    .replace(/:not\(\[type="\w+"\]\)|\[data-[\w-]+\]/g, '') // narrows which inputs, not their state
    .replace(/\.btn-(primary|danger|ghost)(?![\w-])/g, '.btn'); // a modifier never stands without .btn
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return switching.some(known => new RegExp(known.startsWith('.') && restClasses.includes(known.slice(1))
    ? `${escape(known)}(?![\\w-])`
    : `(?<![\\w-])${escape(known)}(?![\\w-])`).test(plain));
}

function cssFindings(file: string, css: string): string[] {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, selectors, body]) => {
    if (![...body.matchAll(/(?:^|;)\s*background(?:-color)?\s*:([^;]*)/g)].some(([, value]) => LIGHT.test(value))) return [];
    return selectors.trim().split(/,(?![^(]*\))/)
      .map(s => s.trim().replace(/^(:root)?\[data-design="wired"\]\s*/, ''))
      .filter(s => !covered(s))
      .map(s => `${file} ${s}`);
  });
}

const isBackground = (name: string) => /^(background|backgroundColor|bg)$/.test(name);

function sourceFindings(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: string[] = [];
  const judged = new Set<ts.Node>();
  const declarations = new Map<string, ts.Expression>();
  const visit = (node: ts.Node, each: (n: ts.Node) => void) => { each(node); node.forEachChild(child => visit(child, each)); };
  const lightLiterals = (node: ts.Node): ts.Node[] => {
    const out: ts.Node[] = [];
    visit(node, n => {
      if ((ts.isStringLiteralLike(n) || ts.isTemplateExpression(n)) && LIGHT.test(n.getText())) out.push(n);
    });
    return out;
  };
  visit(source, n => {
    if (ts.isVariableDeclaration(n) && n.initializer && ts.isIdentifier(n.name)) declarations.set(n.name.text, n.initializer);
  });

  /** The light values that paint a background in a style expression, following same-file constants. */
  const painted = (node: ts.Node): ts.Node[] => {
    if (ts.isPropertyAssignment(node)) return isBackground(node.name.getText()) ? lightLiterals(node.initializer) : [];
    if (ts.isShorthandPropertyAssignment(node)) return [];
    if (ts.isIdentifier(node)) {
      const value = declarations.get(node.text);
      return value && ts.isObjectLiteralExpression(value) ? painted(value) : [];
    }
    const out: ts.Node[] = [];
    node.forEachChild(child => { out.push(...painted(child)); });
    return out;
  };

  visit(source, node => {
    if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) return;
    const tag = node.tagName.getText();
    const attributes = node.attributes.properties.filter(ts.isJsxAttribute);
    const attribute = (name: string) => attributes.find(a => a.name.getText() === name);
    const style = attribute('style')?.initializer;
    const atRest = style ? painted(style) : [];
    const onHover: ts.Node[] = [];
    const enter = attribute('onMouseEnter')?.initializer;
    if (enter) visit(enter, n => {
      if (ts.isBinaryExpression(n) && /style\.background(Color)?$/.test(n.left.getText())) onHover.push(...lightLiterals(n.right));
    });
    [...atRest, ...onHover].forEach(n => judged.add(n));
    // An element with nothing in it (a bar, a dot, a spinner track) has no text to read.
    const empty = ts.isJsxSelfClosingElement(node) && /^(div|span)$/.test(tag);
    if (empty) return;
    const className = attribute('className')?.initializer?.getText() ?? '';
    const has = (classes: string[]) => classes.some(c => new RegExp(`(?<![\\w-])${c}(?![\\w-])`).test(className));
    const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    if (atRest.length && !has(restClasses)) found.push(`${file}:${line} <${tag}> background`);
    if (onHover.length && !has(hoverClasses)) found.push(`${file}:${line} <${tag}> hover background`);
  });

  /** A light value kept in a constant, a map or a function: this reader cannot tell where it is painted. */
  for (const literal of lightLiterals(source)) {
    if (judged.has(literal)) continue;
    let owner = '';
    let property = '';
    for (let n: ts.Node = literal; n.parent; n = n.parent) {
      const parent: ts.Node = n.parent;
      if (!property && (ts.isPropertyAssignment(parent) || ts.isJsxAttribute(parent))) property = parent.name.getText();
      if ((ts.isVariableDeclaration(parent) || ts.isFunctionDeclaration(parent)) && parent.name) owner = parent.name.getText();
      if (owner) break;
    }
    if (ts.isStringLiteralLike(literal) && literal.text.includes('{')) continue; // a <style> sheet: read as CSS
    // Borders, shadows, text colors and spinner tracks are not surfaces.
    if (property && !isBackground(property) && property !== 'style') continue;
    found.push(`${file}#${owner}`);
  }
  visit(source, n => {
    if ((ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n)) && n.getText().includes('{')) {
      found.push(...cssFindings(file, n.getText().slice(1, -1).replace(/\$\{[^}]*\}/g, '0')));
    }
  });
  return found;
}

it('switches the dim text on every lighter background', () => {
  const found = files(SRC)
    .filter(path => /\.(tsx?|css)$/.test(path) && !/\.test\./.test(path))
    .flatMap(path => {
      const file = relative(SRC, path).split('\\').join('/');
      const text = readFileSync(path, 'utf8');
      if (!LIGHT.test(text)) return []; // parsing every source would take seconds
      return path.endsWith('.css') ? cssFindings(file, text) : sourceFindings(file, text);
    });
  const matches = (place: string, key: string) => place === key || (!key.includes(' ') && !key.includes('#') && place.startsWith(`${key} `));
  expect(
    [...new Set(found)].filter(place => !Object.keys(EXCEPTIONS).some(key => matches(place, key))),
    'Lighter backgrounds without a switch. Put raised-surface (raised-hover for a hover-only background) directly in the '
      + "element's className, or list the CSS selector in global.css; if there is no dim text there, add it to EXCEPTIONS with the reason.",
  ).toEqual([]);
  // An exception that no longer matches anything is stale.
  expect(Object.keys(EXCEPTIONS).filter(key => !found.some(place => matches(place, key)))).toEqual([]);
});

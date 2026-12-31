import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { AnnotatedDiffLine } from '@azito/shared';
import { foldDiff, splitUnusual, type DiffBlock } from '../settings/wiki/diffModel';

export const DIFF_SIGN = { same: ' ', add: '+', remove: '−' } as const;

/** A text with what the eye cannot tell marked, and the line's notes. */
export function MarkedText({ text, flags }: { text: string; flags: AnnotatedDiffLine['flags'] }) {
  const { t } = useTranslation('wiki');
  return (
    <>
      {splitUnusual(text, flags?.unusualCharacters).map((piece, i) => (piece.code
        ? <mark key={i} className="wiki-odd" title={piece.code}>{piece.code}</mark>
        : <span key={i}>{piece.text}</span>))}
      {text === '' && '\u00a0'}
      {flags?.whitespaceOnly && <span className="wiki-diff-note">{t('diff.whitespaceOnly')}</span>}
      {flags?.trailingWhitespace && <span className="wiki-diff-note">{t('diff.trailingWhitespace')}</span>}
      {flags?.unusualCharacters && <span className="wiki-diff-note">{t('diff.unusual')}</span>}
    </>
  );
}

function Line({ line }: { line: AnnotatedDiffLine }) {
  const { t } = useTranslation('wiki');
  return (
    <li className={`wiki-diff-line is-${line.type}`}>
      <span aria-hidden="true" className="wiki-diff-sign">{DIFF_SIGN[line.type]}</span>
      <span>
        {line.type !== 'same' && <span className="sr-only">{t(`diff.${line.type}`)}: </span>}
        <MarkedText text={line.text} flags={line.flags} />
      </span>
    </li>
  );
}

/**
 * The head of a list, the rest on asking. What is counted is how often it was asked, so that the numbers hold when the list
 * changes under it.
 */
function Paged<T>({ items, pageSize, countOf, render }: {
  items: T[]; pageSize: number; countOf: (rest: T[]) => number; render: (item: T, index: number) => ReactNode;
}) {
  const { t } = useTranslation('wiki');
  const [pages, setPages] = useState(1);
  const shown = pages * pageSize;
  return (
    <>
      {items.slice(0, shown).map(render)}
      {shown < items.length && (
        <li>
          <button type="button" className="wiki-diff-gap" onClick={() => setPages(pages + 1)}>{t('diff.more', { count: countOf(items.slice(shown)) })}</button>
        </li>
      )}
    </>
  );
}

function Block({ block, pageSize }: { block: DiffBlock; pageSize?: number }) {
  const { t } = useTranslation('wiki');
  const [open, setOpen] = useState(false);
  if (block.type === 'gap' && !open) {
    return (
      <li>
        <button type="button" className="wiki-diff-gap" onClick={() => setOpen(true)}>{t('diff.unchanged', { count: block.lines.length })}</button>
      </li>
    );
  }
  const line = (item: AnnotatedDiffLine, i: number) => <Line key={i} line={item} />;
  if (pageSize === undefined) return <>{block.lines.map(line)}</>;
  return <Paged items={block.lines} pageSize={pageSize} countOf={(rest) => rest.length} render={line} />;
}

/**
 * A difference line by line, long unchanged runs folded. Added and removed lines are told by sign, tint and text.
 * `pageSize`: where given, how many blocks and lines of a block are drawn at first; without it all of it is.
 */
export default function LineDiff({ lines, label, pageSize }: { lines: AnnotatedDiffLine[]; label: string; pageSize?: number }) {
  const blocks = foldDiff(lines);
  const block = (item: DiffBlock, i: number) => <Block key={i} block={item} pageSize={pageSize} />;
  return (
    <ol className="wiki-diff" aria-label={label} tabIndex={0}>
      {pageSize === undefined
        ? blocks.map(block)
        : <Paged items={blocks} pageSize={pageSize} countOf={(rest) => rest.reduce((sum, item) => sum + item.lines.length, 0)} render={block} />}
    </ol>
  );
}

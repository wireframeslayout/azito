import { useState } from 'react';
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

/** Lines drawn a part at a time, where there is a limit: a very long run would stop the screen. */
function Lines({ lines, pageSize }: { lines: AnnotatedDiffLine[]; pageSize?: number }) {
  const [shown, setShown] = useState(pageSize ?? lines.length);
  return (
    <>
      {lines.slice(0, shown).map((line, i) => <Line key={i} line={line} />)}
      {shown < lines.length && <More rest={lines.length - shown} onMore={() => setShown(shown + pageSize!)} />}
    </>
  );
}

function More({ rest, onMore }: { rest: number; onMore: () => void }) {
  const { t } = useTranslation('wiki');
  return (
    <li>
      <button type="button" className="wiki-diff-gap" onClick={onMore}>{t('diff.more', { count: rest })}</button>
    </li>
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
  return <Lines lines={block.lines} pageSize={pageSize} />;
}

/**
 * A difference line by line, long unchanged runs folded. Added and removed lines are told by sign, tint and text.
 * `pageSize`: how many blocks and lines of a block are drawn at first, the rest on asking.
 */
export default function LineDiff({ lines, label, pageSize }: { lines: AnnotatedDiffLine[]; label: string; pageSize?: number }) {
  const blocks = foldDiff(lines);
  const [shown, setShown] = useState(pageSize ?? blocks.length);
  return (
    <ol className="wiki-diff" aria-label={label} tabIndex={0}>
      {blocks.slice(0, shown).map((block, i) => <Block key={i} block={block} pageSize={pageSize} />)}
      {shown < blocks.length && <More rest={blocks.slice(shown).reduce((sum, block) => sum + block.lines.length, 0)} onMore={() => setShown(shown + pageSize!)} />}
    </ol>
  );
}

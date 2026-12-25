import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { foldDiff, splitHeader, splitUnusual, type Attribute, type DiffBlock } from './diffModel';
import type { DiffLine } from './wikiTypes';

const SIGN = { same: ' ', add: '+', remove: '−' } as const;

/** A text with what the eye cannot tell marked, and the line's notes. */
function Marked({ text, flags }: { text: string; flags: DiffLine['flags'] }) {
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

function Line({ line }: { line: DiffLine }) {
  const { t } = useTranslation('wiki');
  return (
    <li className={`wiki-diff-line is-${line.type}`}>
      <span aria-hidden="true" className="wiki-diff-sign">{SIGN[line.type]}</span>
      <span>
        {line.type !== 'same' && <span className="sr-only">{t(`diff.${line.type}`)}: </span>}
        <Marked text={line.text} flags={line.flags} />
      </span>
    </li>
  );
}

function Block({ block }: { block: DiffBlock }) {
  const { t } = useTranslation('wiki');
  const [open, setOpen] = useState(false);
  if (block.type === 'gap' && !open) {
    return (
      <li>
        <button type="button" className="wiki-diff-gap" onClick={() => setOpen(true)}>{t('diff.unchanged', { count: block.lines.length })}</button>
      </li>
    );
  }
  return <>{block.lines.map((line, i) => <Line key={i} line={line} />)}</>;
}

const ATTRIBUTE_KEYS = new Set(['title', 'kind', 'source', 'locked', 'reviewed_on']);

function Attributes({ attributes }: { attributes: Attribute[] }) {
  const { t } = useTranslation('wiki');
  const valueOf = ({ key, value }: Attribute): string => {
    if (key === 'kind') return t(`kind.${value}`);
    return key === 'locked' ? t('diff.yes') : value;
  };
  return (
    <ol className="wiki-diff" aria-label={t('diff.attributes')}>
      {attributes.map((attribute, i) => (
        <li key={i} className={`wiki-diff-line is-${attribute.type}`}>
          <span aria-hidden="true">{SIGN[attribute.type]}</span>
          <span>
            <span className="sr-only">{t(`diff.${attribute.type}`)}: </span>
            {ATTRIBUTE_KEYS.has(attribute.key) ? t(`diff.attribute.${attribute.key}`) : attribute.key}: <Marked text={valueOf(attribute)} flags={attribute.flags} />
          </span>
        </li>
      ))}
    </ol>
  );
}

/**
 * A line difference with marks for what the eye cannot tell. Added and removed lines are told by sign, tint and text.
 * `pageFile`: the lines are of a whole page file, header included.
 */
export function WikiDiff({ lines, label, pageFile = false }: { lines: DiffLine[]; label: string; pageFile?: boolean }) {
  const { attributes, body } = pageFile ? splitHeader(lines) : { attributes: [], body: lines };
  return (
    <>
      {attributes.length > 0 && <Attributes attributes={attributes} />}
      <ol className="wiki-diff" aria-label={label} tabIndex={0}>
        {foldDiff(body).map((block, i) => <Block key={i} block={block} />)}
      </ol>
    </>
  );
}

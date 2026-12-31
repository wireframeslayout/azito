import { useTranslation } from 'react-i18next';
import LineDiff, { DIFF_SIGN, MarkedText } from '../../diff/LineDiff';
import { splitHeader, type Attribute } from './diffModel';
import type { DiffLine } from './wikiTypes';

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
          <span aria-hidden="true">{DIFF_SIGN[attribute.type]}</span>
          <span>
            <span className="sr-only">{t(`diff.${attribute.type}`)}: </span>
            {ATTRIBUTE_KEYS.has(attribute.key) ? t(`diff.attribute.${attribute.key}`) : attribute.key}: <MarkedText text={valueOf(attribute)} flags={attribute.flags} />
          </span>
        </li>
      ))}
    </ol>
  );
}

/**
 * A line difference with marks for what the eye cannot tell. `pageFile`: the lines are of a whole page file, header included.
 */
export function WikiDiff({ lines, label, pageFile = false }: { lines: DiffLine[]; label: string; pageFile?: boolean }) {
  const { attributes, body } = pageFile ? splitHeader(lines) : { attributes: [], body: lines };
  return (
    <>
      {attributes.length > 0 && <Attributes attributes={attributes} />}
      <LineDiff lines={body} label={label} />
    </>
  );
}

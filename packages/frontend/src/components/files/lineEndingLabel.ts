import type { TFunction } from 'i18next';
import { lineEndingKind } from '../../utils/lineEndings';

/** The kind of line endings of a file, as shown to the person. `t` is of the `files` namespace. */
export function lineEndingLabel(text: string, t: TFunction<'files'>): string {
  const kind = lineEndingKind(text);
  return kind === 'mixed' ? t('editor.mixedLineEndings') : kind.toUpperCase();
}

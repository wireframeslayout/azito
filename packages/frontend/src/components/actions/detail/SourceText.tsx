import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { revealUnusual } from '../../../lib/unusualCharacters';
import { Button } from '../../ui';

/** The text as it was written, all of it, with what cannot be seen named: whatever the drawing of it leaves out is here. */
export default function SourceText({ text }: { text: string }) {
  const { t } = useTranslation('workspace');
  const [shown, setShown] = useState(false);
  const id = useId();
  return (
    <div className="action-source">
      <Button size="sm" variant="ghost" aria-expanded={shown} aria-controls={id} onClick={() => setShown((value) => !value)}>
        {t(shown ? 'actions.detail.hideSource' : 'actions.detail.showSource')}
      </Button>
      {/* Line ends of either kind are line ends, not characters to point out. */}
      <pre id={id} hidden={!shown} tabIndex={0}>{shown && revealUnusual(text.replace(/\r\n/g, '\n'))}</pre>
    </div>
  );
}

import { useState, type ReactNode } from 'react';
import { VisibleText } from '../../ui';

/** A text someone else may have written, as it is, closed until asked for: a long one is not drawn before that. */
export default function TextFold({ title, note, text }: { title: string; note?: ReactNode; text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="automation-fold" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary><VisibleText text={title} />{note}</summary>
      {open && <pre className="automation-text" tabIndex={0} aria-label={title}><VisibleText text={text} /></pre>}
    </details>
  );
}

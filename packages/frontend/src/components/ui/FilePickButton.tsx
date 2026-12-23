import { useRef, type ChangeEvent } from 'react';
import { Icon, type IconName } from './Icon';
import { Spinner } from './Spinner';

interface FilePickButtonProps {
  /** Accessible name; also the tooltip when enabled. */
  label: string;
  onFiles: (files: File[]) => void;
  /** Why it cannot be used right now. Set: the button stays focusable (aria-disabled), says why in its tooltip, and opens nothing. */
  disabledReason?: string;
  /** Shows a spinner in place of the icon (an upload is in progress). Picking more files stays possible. */
  busy?: boolean;
  icon?: IconName;
  /** Side of the square button in px. */
  size?: number;
}

/** An outlined square icon button that opens the file picker (several files) and hands the chosen ones to `onFiles`. */
export function FilePickButton({ label, onFiles, disabledReason, busy = false, icon = 'attach', size = 38 }: FilePickButtonProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const disabled = disabledReason !== undefined;

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    // Reset so choosing the same file again fires another change.
    e.target.value = '';
    if (files.length > 0) onFiles(files);
  };

  return (
    <>
      <button
        type="button"
        className="file-pick-btn"
        onClick={() => { if (!disabled) inputRef.current?.click(); }}
        aria-disabled={disabled}
        aria-label={label}
        title={disabled ? disabledReason : label}
        style={{ width: size, height: size }}
      >
        {busy ? <Spinner size={14} /> : <Icon name={icon} size={16} />}
      </button>
      <input ref={inputRef} type="file" multiple hidden tabIndex={-1} aria-hidden="true" onChange={handleChange} />
    </>
  );
}

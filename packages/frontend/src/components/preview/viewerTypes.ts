import type { ContextMenuItem } from '../ContextMenu';

/** What the bar and the info dialog need to know about the open file, wherever it lives (project storage or a server). */
export interface ViewerFile {
  name: string;
  /** Where the file is, shown as the tooltip of the name (the bar itself never shows a path). */
  tooltip: string;
  /** The folder of the file, shown in the info dialog. */
  location: string;
  download: () => void;
  /** Menu rows about the file itself (copy its URL or path, open it in an editor). */
  menuItems: ContextMenuItem[];
  /** Size and modification time, asked only when the info dialog opens. */
  stat: () => Promise<FileStat>;
}

export interface FileStat { size?: number; modified?: string }

export interface InfoDetail { label: string; value: string }

export interface ViewSwitch {
  /** Accessible name of the switch. */
  label: string;
  options: Array<{ value: string; label: string }>;
  value: string;
  onChange: (value: string) => void;
}

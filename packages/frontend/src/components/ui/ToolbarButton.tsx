import type { ButtonHTMLAttributes } from 'react';
import { Icon, type IconName } from './Icon';

interface ToolbarButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'title' | 'aria-label'> {
  icon: IconName;
  /** Tooltip and accessible name. */
  label: string;
}

/** A square icon button for a sidebar's row of actions; 44px on a phone. */
export function ToolbarButton({ icon, label, className, ...rest }: ToolbarButtonProps) {
  return <button type="button" {...rest} title={label} aria-label={label} className={['icon-btn toolbar-btn', className].filter(Boolean).join(' ')}><Icon name={icon} size={16} /></button>;
}

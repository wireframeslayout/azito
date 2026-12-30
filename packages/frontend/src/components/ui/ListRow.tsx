import { Children, cloneElement, isValidElement, type AnchorHTMLAttributes, type ButtonHTMLAttributes, type CSSProperties, type ReactElement, type ReactNode } from 'react';
import { useIsMobile } from '../../hooks/useIsMobile';
import { Icon } from './Icon';

interface ListRowGroupProps {
  children: ReactNode;
}

export function ListRowGroup({ children }: ListRowGroupProps) {
  const items = Children.toArray(children).filter(isValidElement) as ReactElement<ListRowProps>[];

  return (
    <ul
      style={{
        listStyle: 'none',
        margin: 0,
        padding: 0,
        border: '1px solid var(--border)',
        borderRadius: 'var(--radius-md)',
        overflow: 'hidden',
        background: 'var(--bg-card)',
      }}
    >
      {items.map((child, i) => {
        const isLast = i === items.length - 1;
        return cloneElement(child, {
          key: child.key ?? i,
          style: {
            ...child.props.style,
            borderBottom: isLast ? undefined : '1px solid var(--border)',
          },
        });
      })}
    </ul>
  );
}

interface ListRowProps {
  icon?: ReactNode;
  /** The tile behind the icon: the default well, the accent for the recommended choice, or none. */
  iconTone?: 'default' | 'accent' | 'plain';
  title: ReactNode;
  description?: ReactNode;
  chips?: ReactNode;
  rightActions?: ReactNode;
  selected?: boolean;
  accentColor?: string;
  size?: 'md' | 'sm';
  onClick?: () => void;
  /** More of the row's own button (where `onClick` makes it one). */
  buttonProps?: ButtonHTMLAttributes<HTMLButtonElement> & { 'data-press'?: string };
  href?: string;
  /** More of the row's own link (where `href` makes it one). */
  linkProps?: AnchorHTMLAttributes<HTMLAnchorElement> & { 'data-press'?: string };
  showChevron?: boolean;
  /** `rightActions` stand beside the row also while it is not pressable, so that they are not made anew when that changes. */
  separateActions?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
  style?: CSSProperties;
  /** On the list item, for what is drawn over the whole row. */
  className?: string;
}

const ICON_TONES: Record<'default' | 'accent' | 'plain', CSSProperties> = {
  default: { background: 'var(--bg)', border: '1px solid var(--border)' },
  accent: { background: 'var(--accent-a15)', color: 'var(--accent)' },
  plain: { color: 'var(--text-dim)' },
};

const rowInnerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 12,
  padding: '12px 16px',
  position: 'relative',
  transition: 'background 0.12s',
  width: '100%',
};

const rowInnerSmStyle: CSSProperties = {
  ...rowInnerStyle,
  padding: '8px 12px',
  gap: 8,
};

export function ListRow({ icon, iconTone = 'default', title, description, chips, rightActions, selected, accentColor, size = 'md', onClick, buttonProps, href, linkProps, showChevron, separateActions, disabled, ariaLabel, style, className: itemClassName }: ListRowProps) {
  const isSm = size === 'sm';
  const isMobile = useIsMobile();
  const iconSize = isSm ? 24 : 30;
  const iconRadius = isSm ? 5 : 7;
  const baseStyle = isSm ? rowInnerSmStyle : rowInnerStyle;
  const className = ['list-row', selected ? 'row-selected' : ''].filter(Boolean).join(' ');
  const stackChips = isMobile && !!chips;
  // A button or a link cannot hold buttons: where the row is one itself, its actions stand beside it.
  const splitActions = !!rightActions && !!(separateActions || onClick || href);
  const actions = rightActions && (
    <div
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}
    >
      {rightActions}
    </div>
  );

  const content = (
    <>
      {accentColor && (
        <span
          aria-hidden="true"
          style={{
            position: 'absolute',
            inset: '0 auto 0 0',
            width: 3,
            background: accentColor,
          }}
        />
      )}
      {icon !== undefined && (
        <div
          style={{
            width: iconSize,
            height: iconSize,
            flexShrink: 0,
            borderRadius: iconRadius,
            ...ICON_TONES[iconTone],
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: isSm ? 'var(--font-sm)' : 'var(--font-base)',
            overflow: 'hidden',
          }}
        >
          {icon}
        </div>
      )}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          style={{
            fontSize: isSm ? 'var(--font-sm)' : 'var(--font-md)',
            fontWeight: 600,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            minWidth: 0,
          }}
        >
          {title}
        </div>
        {description && (
          <div
            style={{
              fontSize: isSm ? 'var(--font-xs)' : 'var(--font-xs)',
              color: 'var(--text-dim)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              marginTop: 2,
              minWidth: 0,
            }}
          >
            {description}
          </div>
        )}
        {stackChips && (
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 6,
              rowGap: 4,
              marginTop: 5,
              fontSize: 'var(--font-xs)',
            }}
          >
            {chips}
          </div>
        )}
      </div>
      {chips && !stackChips && (
        <div
          style={{
            flex: '0 1 auto',
            minWidth: 0,
            maxWidth: '50%',
            fontSize: 'var(--font-xs)',
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'flex-end',
            alignItems: 'center',
            gap: 6,
            rowGap: 4,
          }}
        >
          {chips}
        </div>
      )}
      {!splitActions && actions}
      {showChevron && <span aria-hidden="true" style={{ color: 'var(--text-dim)' }}><Icon name="chevron-right" size={14} /></span>}
      {(onClick || href) && !showChevron && (
        <span
          className="list-row-arrow"
          aria-hidden="true"
          style={{ color: 'var(--text-dim)', fontSize: 'var(--font-sm)', opacity: 0, transition: 'opacity 0.12s', flexShrink: 0 }}
        >
          &rarr;
        </span>
      )}
    </>
  );

  return (
    <li style={style} className={itemClassName}>
      {splitActions ? (
        <div className={className} style={{ ...baseStyle, padding: 0, gap: 0 }}>
          {href ? (
            <a {...linkProps} href={href} target="_blank" rel="noopener noreferrer" className="list-row-main" aria-label={ariaLabel}
              style={{ ...baseStyle, flex: 1, minWidth: 0, color: 'inherit', textDecoration: 'none' }}>
              {content}
            </a>
          ) : !onClick ? (
            <div className="list-row-main" style={{ ...baseStyle, flex: 1, minWidth: 0 }}>{content}</div>
          ) : (
            <button
              {...buttonProps}
              type="button"
              className="list-row-main"
              aria-label={ariaLabel}
              onClick={onClick}
              disabled={disabled}
              style={{ ...baseStyle, flex: 1, minWidth: 0, cursor: disabled ? 'not-allowed' : 'pointer' }}
            >
              {content}
            </button>
          )}
          <div style={{ display: 'flex', flexShrink: 0, paddingRight: isSm ? 12 : 16 }}>{actions}</div>
        </div>
      ) : href ? (
        <a {...linkProps} href={href} target="_blank" rel="noopener noreferrer" className={className} aria-label={ariaLabel}
          style={{ ...baseStyle, color: 'inherit', textDecoration: 'none' }}>
          {content}
        </a>
      ) : onClick ? (
        <button
          {...buttonProps}
          type="button"
          className={className}
          aria-label={ariaLabel}
          onClick={onClick}
          disabled={disabled}
          style={{
            ...baseStyle,
            border: 'none',
            font: 'inherit',
            color: 'inherit',
            textAlign: 'left',
            cursor: disabled ? 'not-allowed' : 'pointer',
          }}
        >
          {content}
        </button>
      ) : (
        <div className={className} style={baseStyle}>
          {content}
        </div>
      )}
    </li>
  );
}

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../hooks/useIsMobile';
import { ActionSheet } from '../ui/ActionSheet';
import { Icon } from '../ui/Icon';
import { TRANSCRIPT_STYLES, type TranscriptStyle } from './transcriptStyle';

/** The height the list needs under the button (one row per style, with its padding and the gap). */
const PANEL_SPACE = TRANSCRIPT_STYLES.length * 36 + 16;

interface StyleSwitcherProps {
  value: TranscriptStyle;
  onChange: (style: TranscriptStyle) => void;
  /** アイコンのみのトリガーにする（会話ヘッダーの1段化でヘッダー幅を節約するため）。 */
  compact?: boolean;
}

/**
 * トランスクリプト表示スタイルの切替ドロップダウン。ConversationView のヘッダー右側に置く。
 * 位置決め・外側クリック/Esc で閉じる挙動は UsageDropdown の慣習に合わせている。スマホでは入力欄が画面の下端に
 * あって下に開けないので、シートで出す。PC でも下に入りきらなければ上に開く。
 */
export function StyleSwitcher({ value, onChange, compact = false }: StyleSwitcherProps) {
  const { t } = useTranslation('transcript');
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const [panelPos, setPanelPos] = useState<{ top?: number; bottom?: number; right: number }>({ top: 0, right: 0 });
  const isMobile = useIsMobile();

  useEffect(() => {
    if (!open || isMobile) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, isMobile]);

  const toggle = () => {
    if (!open && btnRef.current) {
      const rect = btnRef.current.getBoundingClientRect();
      const right = window.innerWidth - rect.right;
      const opensUp = window.innerHeight - rect.bottom < PANEL_SPACE && rect.top > window.innerHeight - rect.bottom;
      setPanelPos(opensUp ? { bottom: window.innerHeight - rect.top + 4, right } : { top: rect.bottom + 4, right });
    }
    setOpen((o) => !o);
  };

  return (
    <div ref={containerRef} style={{ position: 'relative' }}>
      <button
        ref={btnRef}
        type="button"
        onClick={toggle}
        aria-haspopup={isMobile ? 'dialog' : 'listbox'}
        aria-expanded={open}
        aria-label={t('styleSwitcher.ariaLabel')}
        title={compact ? t(`styleSwitcher.option.${value}`) : undefined}
        className={['icon-btn', open ? 'raised-surface' : undefined].filter(Boolean).join(' ')}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          height: 38,
          padding: compact ? '0 8px' : '4px 10px',
          borderRadius: 'var(--radius-md)',
          border: '1px solid var(--border)',
          background: open ? 'var(--bg-hover)' : 'transparent',
          color: 'var(--text-dim)',
          cursor: 'pointer',
          fontSize: 'var(--font-sm)',
          whiteSpace: 'nowrap',
        }}
      >
        {compact ? (
          <Icon name="palette" size={16} />
        ) : (
          <>
            {t(`styleSwitcher.option.${value}`)}
            <Icon name="chevrons-up-down" size={14} />
          </>
        )}
      </button>

      {isMobile && (
        <ActionSheet open={open} onClose={() => setOpen(false)} title={t('styleSwitcher.ariaLabel')}
          items={TRANSCRIPT_STYLES.map((style) => ({ label: t(`styleSwitcher.option.${style}`), selected: style === value, onClick: () => onChange(style) }))} />
      )}

      {open && !isMobile && (
        <div className="raised-surface"
          role="listbox"
          aria-label={t('styleSwitcher.ariaLabel')}
          style={{
            position: 'fixed',
            ...panelPos,
            zIndex: 300,
            minWidth: 150,
            borderRadius: 'var(--radius-md)',
            background: 'var(--bg-solid)',
            border: '1px solid var(--border)',
            boxShadow: 'var(--shadow-2)',
            padding: 4,
            overflow: 'hidden',
          }}
        >
          {TRANSCRIPT_STYLES.map((style) => {
            const selected = style === value;
            return (
              <button
                key={style}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => { onChange(style); setOpen(false); }}
                className={selected ? 'row-hover row-selected' : 'row-hover'}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  width: '100%',
                  border: 'none',
                  color: selected ? 'var(--accent)' : 'var(--text)',
                  fontFamily: 'inherit',
                  fontSize: 'var(--font-sm)',
                  fontWeight: selected ? 600 : 400,
                  padding: '7px 10px',
                  borderRadius: 'var(--radius-sm)',
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
              >
                {t(`styleSwitcher.option.${style}`)}
                {selected && <Icon name="check" size={14} />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

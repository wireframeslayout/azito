import type { KeyboardEvent } from 'react';
import { Icon, type IconName } from './Icon';
import { nextEnabledOption } from './segmentedToggleLogic';

export interface SegmentedToggleOption<T extends string> {
  value: T;
  label: string;
  icon?: IconName;
  /** この選択肢を選べない。理由は `disabledReason`（title と aria-describedby 用）で示す。 */
  disabled?: boolean;
  disabledReason?: string;
  /** `disabledReason` を画面上に出している要素の id（スクリーンリーダー向けに関連付ける）。 */
  describedBy?: string;
}

interface SegmentedToggleProps<T extends string> {
  options: SegmentedToggleOption<T>[];
  value: T;
  onChange: (value: T) => void;
  size?: 'sm' | 'md';
  ariaLabel?: string;
  /** `underline`: sections of a screen, the chosen one marked by a line under it instead of a filled face. */
  appearance?: 'segment' | 'underline';
  /** 全体を操作不可にする（読み込み中など）。 */
  disabled?: boolean;
  wrap?: boolean;
}

/**
 * 2〜3択の面切替トグル（例: 端末⇄チャット）。タブ相当だが独立したビューを排他表示する用途向けに、
 * 面（--segment-track の土台に選択セグメントを --segment-selected で載せる）で階層を作る。既存の下線タブ
 * （MiniTabBar）とは用途が異なる: あちらは複数タブの並列表示、こちらは同一領域の表示モード切替。
 * デザイン方針によりボーダーは使わない（--bg-* トークンのみで階層表現）。
 */
export function SegmentedToggle<T extends string>({ options, value, onChange, size = 'sm', appearance = 'segment', ariaLabel, disabled = false, wrap = false }: SegmentedToggleProps<T>) {
  const padding = size === 'sm' ? 'var(--space-1) var(--space-2)' : 'var(--space-1) var(--space-3)';
  const fontSize = size === 'sm' ? 'var(--font-xs)' : 'var(--font-sm)';
  const iconSize = 14;
  const underlined = appearance === 'underline';

  // 左右キーで有効な隣の選択肢へ移る（tablist の標準操作）。
  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const next = nextEnabledOption(options, value, e.key === 'ArrowRight' ? 1 : -1, disabled);
    if (!next) return;
    e.preventDefault();
    onChange(next.value);
    const buttons = e.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="tab"]');
    buttons[options.indexOf(next)]?.focus();
  };

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      aria-disabled={disabled || undefined}
      onKeyDown={handleKeyDown}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 'var(--space-1)',
        padding: underlined ? 0 : 'var(--space-1)',
        borderRadius: underlined ? 0 : 'var(--radius-md)',
        background: underlined ? undefined : 'var(--segment-track)',
        flexShrink: 0,
        flexWrap: wrap ? 'wrap' : undefined,
        maxWidth: wrap ? '100%' : undefined,
      }}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        const isDisabled = disabled || opt.disabled === true;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            className={['segmented-toggle-btn', underlined ? 'underline-tab' : active && 'raised-surface'].filter(Boolean).join(' ')}
            aria-selected={active}
            title={opt.disabled && opt.disabledReason ? `${opt.label}: ${opt.disabledReason}` : opt.label}
            disabled={isDisabled}
            aria-describedby={opt.disabled ? opt.describedBy : undefined}
            onClick={() => { if (!active) onChange(opt.value); }}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 'var(--space-1)',
              padding,
              fontSize,
              fontWeight: active ? 600 : 400,
              fontFamily: 'inherit',
              border: 'none',
              borderRadius: underlined ? 'var(--radius-sm) var(--radius-sm) 0 0' : 'var(--radius-sm)',
              // The underlined ones take theirs from the style sheet, which has a hover.
              background: underlined ? undefined : active ? 'var(--segment-selected)' : 'transparent',
              color: active ? 'var(--text)' : 'var(--text-dim)',
              cursor: isDisabled ? 'not-allowed' : 'pointer',
              opacity: isDisabled && !active ? 0.5 : 1,
              whiteSpace: 'nowrap',
              transition: 'background 0.12s, color 0.12s',
            }}
          >
            {opt.icon && <Icon name={opt.icon} size={iconSize} />}
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

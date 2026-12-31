import { Fragment, useEffect, useId, useRef, type KeyboardEvent } from 'react';

export interface OptionListItem {
  value: string;
  label: string;
  description?: string;
  /** DOM id for an option (aria-activedescendant). */
  id?: string;
  /** Heading of the run this option belongs to; shown where the heading changes. */
  section?: string;
  /** Secondary text beside the label (for example an argument hint). */
  hint?: string;
  /** `data-press`: for a caller that checks a click against what was pressed. */
  press?: string;
  /** Marks the first option that answers the current missing part. */
  answerMissing?: boolean;
  /** Part of `label` to mark as matching what was typed. */
  match?: { start: number; length: number };
}

/**
 * 選択肢の意味づけ。'listbox' は従来どおり（入力候補・決着済みカード）。'radio' / 'checkbox' は質問の
 * 選択肢用で、単一選択・複数選択をスクリーンリーダーと見た目（○ / ☐）の両方で区別する。
 */
export type OptionListKind = 'listbox' | 'radio' | 'checkbox';

interface OptionListProps {
  options: OptionListItem[];
  kind?: OptionListKind;
  /** DOM id of the list. */
  id?: string;
  /** Accessible name of the list when no labelling element is given. */
  ariaLabel?: string;
  /** グループ名を与える要素の id（質問文など）。 */
  ariaLabelledBy?: string;
  /** 操作を受け付けない（送信中など）。見た目と aria-disabled に出す。 */
  disabled?: boolean;
  /** 選択済み option の value 集合。 */
  selectedValues: Set<string>;
  /**
   * キーボード操作/ホバーでハイライト中の value（対話利用、入力候補）。
   * selectedValues とは独立 — 「確定済み選択」の ✓ 表示とは別に、現在の候補位置を示す背景ハイライト。
   */
  activeValue?: string;
  /** 指定時は各行をクリック/キーボードで選択可能にする（対話利用）。省略時は従来どおり表示専用。 */
  onSelect?: (value: string) => void;
  /**
   * 各行自体をフォーカス可能にし、キーボードでも選択できるようにする（onSelect 指定時のみ有効）。
   * 既定は false: 入力候補のようにキー操作を入力欄側で受け止める呼び出し元では、行が
   * タブ順に入ると逆にフォーカスが分散するため。行のタップが唯一の操作手段になる用途
   * （回答カード）では true にして、キーボードだけでも操作できるようにする。
   * kind="radio" ではラジオグループの作法に従う: Tab の止まりはグループで 1 つ（選択中の行、無ければ最初の行）、
   * 矢印キー（上下・左右）で前後の行へ移って選択し（端で折り返す）、Home / End で最初・最後の行へ。
   * Enter / Space は今の行を選ぶ。checkbox は行ごとに Tab で止まり、Enter / Space で切り替える。
   */
  focusable?: boolean;
}

/**
 * 選択肢リスト表示（label + description、選択済みは ✓ とアクセント色）。props 駆動の汎用部品 —
 * InteractionCard（AskUserQuestion の質問カード、Issue #338 フェーズA）向けに切り出したが、
 * 入力候補でも再利用するため、onSelect/activeValue を渡した場合のみ
 * 対話可能なリストとして振る舞う（省略時は従来どおり表示専用、transcript 固有の状態は持たせない）。
 */
const CHOICE_MARKERS = { radio: { off: '○', on: '●' }, checkbox: { off: '☐', on: '☑' } } as const;

function groupRole(kind: OptionListKind, interactive: boolean): string | undefined {
  if (kind === 'listbox') return interactive ? 'listbox' : undefined;
  if (!interactive) return 'list';
  return kind === 'radio' ? 'radiogroup' : 'group';
}

function rowRole(kind: OptionListKind, interactive: boolean): string | undefined {
  if (kind === 'listbox') return interactive ? 'option' : undefined;
  return interactive ? kind : 'listitem';
}

/** ラジオグループの矢印・Home / End が指す行の位置。そのキーでなければ null。 */
function radioTargetIndex(key: string, index: number, count: number): number | null {
  switch (key) {
    case 'ArrowDown':
    case 'ArrowRight':
      return (index + 1) % count;
    case 'ArrowUp':
    case 'ArrowLeft':
      return (index - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}

function HighlightedLabel({ label, match }: { label: string; match?: OptionListItem['match'] }) {
  if (!match || match.length <= 0 || match.start < 0 || match.start >= label.length) return <>{label}</>;
  const end = Math.min(label.length, match.start + match.length);
  return (
    <>
      {label.slice(0, match.start)}
      <mark className="option-match">{label.slice(match.start, end)}</mark>
      {label.slice(end)}
    </>
  );
}

export function OptionList({ options, kind = 'listbox', id, ariaLabel, ariaLabelledBy, disabled = false, selectedValues, activeValue, onSelect, focusable = false }: OptionListProps) {
  const interactive = onSelect !== undefined;
  const isChoice = kind !== 'listbox';
  const operable = interactive && !disabled;
  const rowRefs = useRef<Array<HTMLDivElement | null>>([]);
  const generatedId = useId();
  const headingBase = id ?? generatedId;
  const isRadio = kind === 'radio';
  const selectedIndex = options.findIndex((option) => selectedValues.has(option.value));
  const activeIndex = options.findIndex((option) => option.value === activeValue);
  // ラジオグループの Tab の止まり: 選択中の行、無ければ最初の行。
  const tabStopIndex = selectedIndex >= 0 ? selectedIndex : 0;

  useEffect(() => {
    if (activeIndex < 0) return;
    rowRefs.current[activeIndex]?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, activeValue, options.length]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>, index: number): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault(); // Space によるスクロールを抑える
      onSelect?.(options[index].value);
      return;
    }
    const target = isRadio ? radioTargetIndex(event.key, index, options.length) : null;
    if (target === null) return;
    event.preventDefault();
    rowRefs.current[target]?.focus();
    onSelect?.(options[target].value);
  };

  const renderRow = (option: OptionListItem, index: number) => {
    const isSelected = selectedValues.has(option.value);
    const isActive = activeValue === option.value;
    const marker = isChoice ? CHOICE_MARKERS[kind][isSelected ? 'on' : 'off'] : '✓';
    return (
      <div
        key={option.id ?? option.value}
        id={option.id}
        data-press={option.press}
        data-answer-missing={option.answerMissing ? '' : undefined}
        ref={(element) => { rowRefs.current[index] = element; }}
        role={rowRole(kind, interactive)}
        className={[isChoice && 'option-row-choice', isChoice && operable && 'is-operable', (isSelected || isActive) && 'raised-surface'].filter(Boolean).join(' ') || undefined}
        aria-selected={interactive && !isChoice ? isActive : undefined}
        aria-checked={interactive && isChoice ? isSelected : undefined}
        aria-disabled={interactive && disabled ? true : undefined}
        onClick={operable ? () => onSelect(option.value) : undefined}
        tabIndex={operable && focusable ? (isRadio && index !== tabStopIndex ? -1 : 0) : undefined}
        onKeyDown={operable && focusable ? (event) => handleKeyDown(event, index) : undefined}
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          gap: 'var(--space-2)',
          padding: isChoice ? 'var(--space-2)' : '5px 8px',
          borderRadius: 'var(--radius-sm)',
          // 質問の選択肢（choice）は hover を CSS 側で付けるので、既定の背景は指定しない。
          background: isSelected ? 'var(--accent-a15)' : isActive ? 'var(--bg-hover)' : isChoice ? undefined : 'transparent',
          cursor: operable ? 'pointer' : undefined,
        }}
      >
        <span
          aria-hidden="true"
          className="option-marker"
          style={{
            flexShrink: 0,
            width: 14,
            lineHeight: 'var(--font-sm)',
            fontSize: 'var(--font-sm)',
            fontWeight: 700,
            color: isSelected ? 'var(--accent)' : isChoice ? 'var(--text-dim)' : 'transparent',
          }}
        >
          {marker}
        </span>
        <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          <div
            className="option-title"
            style={{
              ...(option.hint || option.match ? { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 'var(--space-1)' } : {}),
              fontSize: 'var(--font-sm)',
              lineHeight: 1.4,
              color: isSelected || isActive ? 'var(--text)' : 'var(--text-dim)',
              fontWeight: isSelected ? 600 : 400,
            }}
          >
            {option.hint || option.match ? (
              <>
                <span><HighlightedLabel label={option.label} match={option.match} /></span>
                {option.hint && (
                  <span className="option-hint" style={{ fontSize: 'var(--font-xs)', fontWeight: 400, color: 'var(--text-dim)' }}>
                    {option.hint}
                  </span>
                )}
              </>
            ) : option.label}
          </div>
          {option.description && (
            <div className="option-description" style={{ fontSize: 'var(--font-xs)', lineHeight: 1.4, color: 'var(--text-dim)' }}>
              {option.description}
            </div>
          )}
        </div>
      </div>
    );
  };

  const groups: Array<{ section?: string; entries: Array<{ option: OptionListItem; index: number }> }> = [];
  options.forEach((option, index) => {
    const last = groups.at(-1);
    if (last && last.section === option.section) last.entries.push({ option, index });
    else groups.push({ section: option.section, entries: [{ option, index }] });
  });

  return (
    <div
      id={id}
      role={groupRole(kind, interactive)}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      aria-disabled={interactive && disabled ? true : undefined}
      style={{ display: 'flex', flexDirection: 'column', gap: isChoice ? 'var(--space-1)' : 2 }}
    >
      {groups.map((group, groupIndex) => group.section === undefined ? (
        <Fragment key={`group-${groupIndex}`}>
          {group.entries.map(({ option, index }) => renderRow(option, index))}
        </Fragment>
      ) : (
        <div key={`group-${groupIndex}`} role="group" aria-labelledby={`${headingBase}-section-${groupIndex}`} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <div id={`${headingBase}-section-${groupIndex}`} className="option-section">{group.section}</div>
          {group.entries.map(({ option, index }) => renderRow(option, index))}
        </div>
      ))}
    </div>
  );
}

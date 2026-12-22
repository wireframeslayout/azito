export interface OptionListItem {
  value: string;
  label: string;
  description?: string;
}

/**
 * 選択肢の意味づけ。'listbox' は従来どおり（コマンドパレット・決着済みカード）。'radio' / 'checkbox' は質問の
 * 選択肢用で、単一選択・複数選択をスクリーンリーダーと見た目（○ / ☐）の両方で区別する。
 */
export type OptionListKind = 'listbox' | 'radio' | 'checkbox';

interface OptionListProps {
  options: OptionListItem[];
  kind?: OptionListKind;
  /** グループ名を与える要素の id（質問文など）。 */
  ariaLabelledBy?: string;
  /** 操作を受け付けない（送信中など）。見た目と aria-disabled に出す。 */
  disabled?: boolean;
  /** 選択済み option の value 集合。 */
  selectedValues: Set<string>;
  /**
   * キーボード操作/ホバーでハイライト中の value（対話利用、コマンドパレット Issue #338 フェーズC）。
   * selectedValues とは独立 — 「確定済み選択」の ✓ 表示とは別に、現在の候補位置を示す背景ハイライト。
   */
  activeValue?: string;
  /** 指定時は各行をクリック/キーボードで選択可能にする（対話利用）。省略時は従来どおり表示専用。 */
  onSelect?: (value: string) => void;
  /**
   * 各行自体をフォーカス可能にし、Enter/Space でも選択できるようにする（onSelect 指定時のみ有効）。
   * 既定は false: コマンドパレットのようにキー操作を入力欄側で受け止める呼び出し元では、行が
   * タブ順に入ると逆にフォーカスが分散するため。行のタップが唯一の操作手段になる用途
   * （回答カード）では true にして、キーボードだけでも操作できるようにする。
   */
  focusable?: boolean;
}

/**
 * 選択肢リスト表示（label + description、選択済みは ✓ とアクセント色）。props 駆動の汎用部品 —
 * InteractionCard（AskUserQuestion の質問カード、Issue #338 フェーズA）向けに切り出したが、
 * コマンドパレット（Issue #338 フェーズC）でも再利用するため、onSelect/activeValue を渡した場合のみ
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

export function OptionList({ options, kind = 'listbox', ariaLabelledBy, disabled = false, selectedValues, activeValue, onSelect, focusable = false }: OptionListProps) {
  const interactive = onSelect !== undefined;
  const isChoice = kind !== 'listbox';
  const operable = interactive && !disabled;
  return (
    <div
      role={groupRole(kind, interactive)}
      aria-labelledby={ariaLabelledBy}
      aria-disabled={interactive && disabled ? true : undefined}
      style={{ display: 'flex', flexDirection: 'column', gap: isChoice ? 'var(--space-1)' : 2 }}
    >
      {options.map((option) => {
        const isSelected = selectedValues.has(option.value);
        const isActive = activeValue === option.value;
        const marker = isChoice ? CHOICE_MARKERS[kind][isSelected ? 'on' : 'off'] : '✓';
        return (
          <div
            key={option.value}
            role={rowRole(kind, interactive)}
            className={isChoice ? `option-row-choice${operable ? ' is-operable' : ''}` : undefined}
            aria-selected={interactive && !isChoice ? isActive : undefined}
            aria-checked={interactive && isChoice ? isSelected : undefined}
            aria-disabled={interactive && disabled ? true : undefined}
            onClick={operable ? () => onSelect(option.value) : undefined}
            tabIndex={operable && focusable ? 0 : undefined}
            onKeyDown={operable && focusable ? (e) => {
              if (e.key !== 'Enter' && e.key !== ' ') return;
              e.preventDefault(); // Space によるスクロールを抑える
              onSelect(option.value);
            } : undefined}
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
                style={{
                  fontSize: 'var(--font-sm)',
                  lineHeight: 1.4,
                  color: isSelected || isActive ? 'var(--text)' : 'var(--text-dim)',
                  fontWeight: isSelected ? 600 : 400,
                }}
              >
                {option.label}
              </div>
              {option.description && (
                <div style={{ fontSize: 'var(--font-xs)', lineHeight: 1.4, color: 'var(--text-dim)' }}>
                  {option.description}
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

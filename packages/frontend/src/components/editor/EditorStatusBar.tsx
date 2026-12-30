import React from 'react';
import { useTranslation } from 'react-i18next';

type SaveStatus = 'clean' | 'dirty' | 'saving' | 'saved' | 'conflict';

interface EditorStatusBarProps {
  vimModeDisplay: string;
  line: number;
  col: number;
  vimEnabled: boolean;
  onVimToggle: () => void;
  saveStatus: SaveStatus;
  /** The kind of line endings the file has. */
  lineEnding: string;
}

const SAVE_LABEL_KEYS: Record<SaveStatus, string | null> = {
  clean: null,
  dirty: 'editor.statusBar.modified',
  saving: 'editor.statusBar.saving',
  saved: 'editor.statusBar.saved',
  conflict: 'editor.statusBar.conflict',
};

export default function EditorStatusBar({
  vimModeDisplay,
  line,
  col,
  vimEnabled,
  onVimToggle,
  saveStatus,
  lineEnding,
}: EditorStatusBarProps) {
  const { t } = useTranslation('files');
  const saveLabelKey = SAVE_LABEL_KEYS[saveStatus];

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        minHeight: 24,
        padding: '0 12px',
        background: 'var(--bg-card)',
        borderTop: '1px solid var(--border)',
        fontSize: 'var(--font-xs)',
        fontFamily: "'JetBrainsMono Nerd Font', 'JetBrains Mono', 'Consolas', monospace",
        color: 'var(--text-dim)',
        gap: 0,
        flexShrink: 0,
        userSelect: 'none',
        whiteSpace: 'nowrap',
      }}
      role="status"
      aria-label={t('editor.statusBar.label')}
    >
      {/* Vim mode display (left) */}
      <span style={{ minWidth: vimModeDisplay ? 100 : 0, fontWeight: 600, color: vimModeDisplay ? 'var(--accent)' : 'transparent' }}>
        {vimModeDisplay || ' '}
      </span>

      <span style={{ flex: 1 }} />

      {/* Cursor position */}
      <span style={{ marginRight: 12 }}>
        {t('editor.statusBar.cursor', { line, col })}
      </span>

      {/* Separator */}
      <span style={{ margin: '0 4px', color: 'var(--border)' }}>{'│'}</span>

      {/* VIM toggle */}
      <button
        className={vimEnabled ? 'raised-surface' : undefined}
        onClick={onVimToggle}
        title={t(vimEnabled ? 'editor.statusBar.disableVim' : 'editor.statusBar.enableVim')}
        aria-pressed={vimEnabled}
        style={{
          background: vimEnabled ? 'var(--accent-a15)' : 'transparent',
          border: '1px solid',
          borderColor: vimEnabled ? 'var(--accent)' : 'var(--border)',
          color: vimEnabled ? 'var(--accent)' : 'var(--text-dim)',
          cursor: 'pointer',
          fontSize: 10,
          fontWeight: 600,
          padding: '1px 6px',
          borderRadius: 3,
          lineHeight: '16px',
          margin: '0 4px',
        }}
      >
        VIM
      </button>

      {/* Separator */}
      <span style={{ margin: '0 4px', color: 'var(--border)' }}>{'│'}</span>

      {/* Encoding */}
      <span style={{ marginRight: 12 }}>UTF-8</span>
      <span style={{ marginRight: 12 }}>{lineEnding}</span>

      {/* Save status */}
      {saveLabelKey && (
        <>
          <span style={{ margin: '0 4px', color: 'var(--border)' }}>{'│'}</span>
          <span style={{
            color: saveStatus === 'conflict' ? 'var(--orange)' :
                   saveStatus === 'dirty' ? 'var(--text-dim)' :
                   saveStatus === 'saved' ? 'var(--green)' :
                   'var(--text-dim)',
            fontWeight: saveStatus === 'conflict' ? 600 : 400,
          }}>
            {t(saveLabelKey)}
          </span>
        </>
      )}
    </div>
  );
}

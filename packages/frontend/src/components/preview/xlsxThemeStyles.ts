/**
 * The grid's chrome (toolbar, formula bar, sheet tabs, menus) in the theme's colours; appended to the library's own CSS.
 * Text is `--surface-fg`, which follows a custom theme's foreground (the app's `--text` is fixed to the dark one).
 */
export const xlsxThemeStyles = `
.fortune-container { color: #222; background: #fff; }
.fortune-stat-area { display: none; }
:scope.is-viewing .luckysheet-sheets-item-function { display: none; }
.fortune-fx-icon, .fortune-fx-editor, .fortune-zoom-container, .fortune-zoom-button, .fortune-context-menu .luckysheet-cols-menuitem, .fortune-context-menu .luckysheet-cols-menuitem .luckysheet-cols-menuitem-content, .fortune-context-menu *, .fortune-toolbar-select *, .fortune-toolbar-more-container *, .fortune-sheet-list * { color: var(--surface-fg); }
.fortune-fx-icon svg, .fortune-fx-editor svg, .fortune-zoom-button svg { fill: currentColor; }
.fortune-toolbar, .fortune-fx-editor, .luckysheet-sheet-area { background-color: var(--bg-card); color: var(--surface-fg); border-color: transparent; }
.fortune-toolbar-divider { background-color: var(--hairline); }
.fortune-toolbar-button, .fortune-toolbar-combo, .fortune-toolbar-combo-text { color: var(--surface-fg); }
.fortune-toolbar-button:hover, .fortune-toolbar-combo:hover, .fortune-toolbar-combo-arrow:hover, .fortune-toolbar-button:active { background-color: var(--bg-hover); }
.fortune-toolbar-select, .fortune-toolbar-color-picker, .fortune-toolbar-more-container, .fortune-context-menu, .fortune-zoom-ratio-menu { background: var(--bg-elevated); color: var(--surface-fg); border-color: transparent; box-shadow: var(--shadow-2); }
.fortune-toolbar-select-option:hover, .fortune-zoom-ratio-item:hover, .fortune-zoom-button:hover, .fortune-sheet-list :hover { background: var(--bg-hover); }
.fortune-toolbar-subtext, .fortune-zoom-ratio { color: var(--surface-fg); }
.fortune-context-menu .luckysheet-cols-menuitem:hover { background-color: var(--bg-hover); }
.fortune-context-menu-divider, .fortune-toolbar-menu-divider { background-color: var(--hairline); }
.fortune-name-box-container, .fortune-fx-input-container { border-color: var(--hairline); }
.fortune-fx-editor .fortune-name-box, .fortune-fx-editor .fortune-fx-input { background-color: var(--bg-card); color: var(--surface-fg); }
.fortune-sheettab-container .boundary { background: transparent; }
.fortune-sheettab-container .boundary-left, .fortune-sheettab-container .boundary-right { background-image: none; }
.luckysheet-sheet-area div.luckysheet-sheets-item { background-color: transparent; color: color-mix(in srgb, var(--surface-fg) 70%, var(--surface-base)); border-color: transparent; }
.luckysheet-sheet-area div.luckysheet-sheets-item:hover, .fortune-sheettab-button:hover, .fortune-sheettab-scroll:hover { background-color: var(--bg-hover); color: var(--surface-fg); }
.luckysheet-sheet-area div.luckysheet-sheets-item-active, .luckysheet-sheet-area div.luckysheet-sheets-item-active:hover { background-color: var(--bg-hover); color: var(--surface-fg); }
`;

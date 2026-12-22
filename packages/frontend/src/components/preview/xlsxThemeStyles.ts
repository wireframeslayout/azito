/** The grid's chrome (toolbar, formula bar, sheet tabs, menus) in the theme's colours; appended to the library's own CSS. */
export const xlsxThemeStyles = `
.fortune-container { color: #222; background: #fff; }
.fortune-stat-area { display: none; }
.fortune-toolbar, .fortune-fx-editor, .luckysheet-sheet-area { background-color: var(--bg-card); color: var(--text); border-color: transparent; }
.fortune-toolbar-divider { background-color: var(--hairline); }
.fortune-toolbar-button, .fortune-toolbar-combo, .fortune-toolbar-combo-text { color: var(--text); }
.fortune-toolbar-button:hover, .fortune-toolbar-combo:hover, .fortune-toolbar-combo-arrow:hover, .fortune-toolbar-button:active { background-color: var(--bg-hover); }
.fortune-toolbar-select, .fortune-toolbar-color-picker, .fortune-toolbar-more-container, .fortune-context-menu, .fortune-zoom-ratio-menu { background: var(--bg-elevated); color: var(--text); border-color: transparent; box-shadow: var(--shadow-2); }
.fortune-toolbar-select-option:hover, .fortune-zoom-ratio-item:hover, .fortune-zoom-button:hover, .fortune-sheet-list :hover { background: var(--bg-hover); }
.fortune-toolbar-subtext, .fortune-zoom-ratio { color: var(--text); }
.fortune-context-menu-divider, .fortune-toolbar-menu-divider { background-color: var(--hairline); }
.fortune-name-box-container, .fortune-fx-input-container { border-color: var(--hairline); }
.fortune-fx-editor .fortune-name-box, .fortune-fx-editor .fortune-fx-input { background-color: var(--bg-card); color: var(--text); }
.fortune-sheettab-container .boundary { background: transparent; }
.fortune-sheettab-container .boundary-left, .fortune-sheettab-container .boundary-right { background-image: none; }
.luckysheet-sheet-area div.luckysheet-sheets-item { background-color: transparent; color: var(--text-dim); border-color: transparent; }
.luckysheet-sheet-area div.luckysheet-sheets-item:hover, .fortune-sheettab-button:hover, .fortune-sheettab-scroll:hover { background-color: var(--bg-hover); color: var(--text); }
.luckysheet-sheet-area div.luckysheet-sheets-item-active, .luckysheet-sheet-area div.luckysheet-sheets-item-active:hover { background-color: var(--bg-hover); color: var(--text); }
`;

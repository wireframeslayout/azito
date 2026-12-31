import { panelDomId } from '../frame/next/tabs/domIds';
import { focusWhenUsable } from '../frame/next/tabs/focusWhenUsable';

/** The keyboard goes to the tab of the screen that has just been opened: what asked for it is no longer seen. */
export const focusScreenTab = (key: string): void => focusWhenUsable(() => document.getElementById(panelDomId('', key)));

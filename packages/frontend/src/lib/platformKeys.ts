/** The label of a Ctrl shortcut on this device: `⌘A` on macOS and iPadOS, `Ctrl+A` elsewhere. */
export function commandKeyLabel(key: string, platform: string = navigator.platform): string {
  return /^(Mac|iP)/.test(platform) ? `⌘${key}` : `Ctrl+${key}`;
}

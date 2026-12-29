/** What is said before messaging is turned on, as keys of `chat`. */
export function confirmTextKeys({ wakes, asksPermission }: { wakes: boolean; asksPermission: boolean | null }): string[] {
  return [
    'messaging.confirm.peers',
    wakes ? 'messaging.confirm.usage' : 'messaging.confirm.noWake',
    ...(asksPermission === true ? [] : ['messaging.confirm.unattended']),
  ];
}

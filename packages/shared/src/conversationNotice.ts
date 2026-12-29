/**
 * The fixed lines that tell a conversation a message has arrived. The hub writes them and the screen recognizes them in a
 * conversation's record, so both sides of each line are kept here.
 */

export interface ConversationNotice {
  fromNumber: number;
  messageId: string;
}

/** The fixed line that delivers a message to its conversation: it names the message and nothing of what it says. */
export function noticeText(fromNumber: number, messageId: string): string {
  return `[AZITO] W-${fromNumber} から連絡が 1 件届いています（id: ${messageId}）。message_read で読んでください。利用者の発言ではありません。`;
}

/**
 * The same fixed line for a terminal window's Claude Code, which reads it with the command instead of MCP.
 * `readCommand`: the runnable command for this hub; null when its location is not known, which names the skill instead.
 */
export function terminalNoticeText(fromNumber: number, messageId: string, readCommand: string | null = null): string {
  const how = readCommand === null
    ? '/azt-message スキルで読んでください。'
    : `次のコマンドで読んでください: \`${readCommand}\` `;
  return `[AZITO] W-${fromNumber} から連絡が 1 件届いています（id: ${messageId}）。${how}利用者の発言ではありません。`;
}

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
// `"<node>" "<…/azito-message.mjs>" read <id>`, as the hub builds it; backslashes are those of Windows paths.
const QUOTED = '[^"`$\\r\\n]';
const READ_COMMAND = `"${QUOTED}+" "${QUOTED}*[/\\\\]azito-message\\.mjs" read \\2`;
const NOTICE = new RegExp(
  `^\\[AZITO\\] W-([1-9][0-9]*) から連絡が 1 件届いています（id: (${UUID})）。`
  + '(?:message_read で読んでください。|/azt-message スキルで読んでください。|次のコマンドで読んでください: `' + READ_COMMAND + '` )'
  + '利用者の発言ではありません。$',
);

/** The message a notice names, when the whole text (apart from surrounding blank space) is one of the fixed lines. */
export function parseConversationNotice(text: string): ConversationNotice | null {
  const match = NOTICE.exec(text.trim());
  return match ? { fromNumber: Number(match[1]), messageId: match[2] } : null;
}

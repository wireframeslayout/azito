import type { EntryGroup } from '../groupEntries';

/** スタイル毎のグループ描画コンポーネントに共通の props（B1: ロールグルーピング）。 */
export interface StyleGroupProps {
  group: EntryGroup;
  /** thinking チップの経過秒数表示（C2）に使う、グループ先頭エントリの直前エントリのタイムスタンプ。先頭グループでは null。 */
  prevTimestamp: string | null;
  /** assistant 見出しに表示するラベル（agentType.toUpperCase()）。bubble/flow の GroupHeading にのみ使われる。 */
  agentLabel: string;
  /**
   * The thread of a chat conversation: the person's messages in a bubble on the right, the agent's answers as text across the
   * width, with no heading (the time and model sit small under them). Only the bubble style has this form.
   */
  thread?: boolean;
}

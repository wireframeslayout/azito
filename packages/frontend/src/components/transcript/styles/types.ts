import type { EntryGroup } from '../groupEntries';

/** 会話ログのグループ描画コンポーネントに共通の props（B1: ロールグルーピング）。 */
export interface StyleGroupProps {
  group: EntryGroup;
  /** thinking チップの経過秒数表示（C2）に使う、グループ先頭エントリの直前エントリのタイムスタンプ。先頭グループでは null。 */
  prevTimestamp: string | null;
  /** 発言者を読み上げ用に伝えるラベル（agentType.toUpperCase()）。 */
  agentLabel: string;
  mediaMatches?: ReadonlyMap<string, string>;
}

# 稼働検知 Tier 判定リファレンス

AZITO がエージェントウィンドウの「稼働中 / ブロック中 / 非稼働」をどう判定しているかの全仕様です。
5層の観測ソースと優先順位、停止理由（reason）、タイミング定数、診断パネルの読み方、
質問（AskUserQuestion）のライフサイクル、サーバータイプ別の対応範囲を扱います。

判定の中核は `packages/server/src/modules/operations/AgentActivityMonitor.ts` です。
以下に挙げる定数名はすべて実装のものと一致します。

## 1. 全体像 -- 優先順位ラダー

`AgentActivityMonitor` が **5秒ごと**にウィンドウ（キー = `serverName::target`、ペインサフィックス
正規化済み）を評価します。各キーは上から順に問い合わされ、**最初に判定を下した層で確定**します。
これにより「上位層の idle を下位層の working が上書きする」ことは構造的に起こりません。

```
Tier 0  tui-supervisor（イベント駆動・最優先）
        エージェントを包む PTY ラッパーが WebSocket で active / idle / exit を直接報告。
        反映 〜1秒。接続中のキーでは下位層を完全にバイパス
   |  未接続 / フレーム未受信なら
   v
Tier 1  Claude Code hooks（イベント駆動）
        UserPromptSubmit で start、Stop で stop を webhook 送信。反映 即時。
        クラッシュ時は「前面が素のシェルに戻った」ことで失効
   |  シグナルが無ければ
   v
Tier 2  ペイン分類（ポーリング・タイトル/画面規則）
        ペインタイトルのグリフ（◐◑◒◓ = 稼働 / ✳ = idle）と画面末尾の文言
        （"esc to interrupt" = 稼働、許可プロンプト = ブロック）で分類。反映 〜5秒
   |  分類不能（unknown）なら
   v
Tier 3  活動量ヒューリスティック（ポーリング）
        tmux の window_activity が 30秒以内に進み、かつ前面コマンドが素のシェルでないこと。
        開始はデバウンス付き
   |  それでも判定できなければ
   v
Tier 4  プロセス実在＋セッショントランスクリプト（バックグラウンドプローブ）
        ps ツリーで claude/codex を検出し、セッション JSONL の末尾を分類。
        supervisor も hooks も無い手動起動ペインの受け皿。working のみの加算的判定
```

### 3つの特例

| 特例 | 内容 |
|---|---|
| 実行ラン（タスク実行） | 実行中として登録されたランは検知なしで稼働扱い（登録 = 稼働）。supervisor が付いていればその active/idle がこれを精緻化する |
| 純 supervisor エントリ | `windows` テーブルに行が無くても、supervisor が接続していればそれ自体を根拠に稼働スナップショットへ載る（例: `azs claude` の手動ペイン） |
| blocked 精緻化 | Tier 0 が idle を報告したキー（および Tier 2 が idle タイトルを分類したキー）に限り、画面規則で「応答待ちプロンプト」（AskUserQuestion の選択画面等）を追加確認し、該当すれば **blocked** に精緻化する。blocked の間は completed 遷移を発行せず、解消時に初めて完了扱い。**working への昇格は行わない**（ラダー不変条件の維持） |

blocked 精緻化が必要な理由は、supervisor がタイトルしか見えないためです。Claude Code は
AskUserQuestion を表示中もタイトルの idle グリフ（`✳ `）を維持するため、タイトルだけを見る
supervisor は idle を報告します。

## 2. Tier 0 -- supervisor（リアルタイム主系）

`tui-supervisor` はエージェントの PTY を包んで起動し、ハブへ永続 WebSocket（`/ws/supervisor`）で
接続します（10秒ハートビート、切断時は指数バックオフで無期限再接続）。

### supervisor 内部の 3 段判定器（S1 → S2 → S3）

supervisor は画面規則・タイトル・バイト量の 3 段ラダーで判定する。上位の段が `unknown` 以外を
返した時点で下位は参照されない。

| 段 | 判定器 | 内容 |
|---|---|---|
| S1 screen | 画面規則 | `@xterm/headless` に PTY 出力を流し込み、プロンプト箱（`─` 罫線 2 本と `❯`）の上のブロックを `classifyScreen()` で規則評価。blocked > working > idle の優先順位で最初にマッチしたルールが勝つ。`skip`（transcript viewer 等）は直前の状態を維持 |
| S2 title | タイトル追跡 | PTY 出力中の OSC 0/2 タイトルを解析。**認識済みマーカー**（稼働 `⠀-⣿ ◐◑◒◓ ✻✶✽✢∗` / idle `✳ ` / `Action Required`）を**一度観測した後のみ**タイトル権威モードに移行。1チャンク内の全タイトルを累積判定（チャンク境界に非依存）。tmux 配下の Claude Code ≥2.1.236 ではタイトルが `✳` 固定のため S1 に劣後する |
| S3 bytes | バイト量追跡 | 3秒窓の出力バイト量で active/idle を判定。S1・S2 が `unknown` の場合のみ有効（タイトル権威モード移行前の generic TUI 等） |

画面規則（`classifyScreen` / `classifyTitle` / `splitPromptBox`）は `@azito/shared`
（`packages/shared/src/agentScreenRules.ts`）に集約され、server 側 Tier 2 と共用する。

activity フレームには `decidedBy: 'screen' | 'title' | 'bytes'` が付与され、ハブ側の稼働検知
診断に表示される。

送信: 状態**遷移時**に activity フレームを送信＋active 中は15秒ごとに再送（keepalive）。
子プロセス終了は `child_exit` として明示送信。

### ハブ側の扱い

接続中の supervisor が報告した状態は**そのキーの正**であり、Tier 1〜4 は照会されません。
状態の消滅は `child_exit` / WS 切断のみ（推測による失効なし）。稼働開始の反映は実測 **約1秒**です。

診断上、Tier 0 判定には「そのシグナルを受信した時刻」（`evidenceAt`）が紐付きます。supervisor が
再接続してまだフレームを送っていない間は、古い接続の判定を「Tier 0 生存」として表示しません
（判定なし・フレーム待ちに降格）。

### 子プロセスへの TMUX / TMUX_PANE 再エクスポート

`PtyProxy` は子コマンドを `$SHELL -lc` で起動します（PATH 解決のためログインシェルは必須）。
しかしログインプロファイルの処理で `TMUX` / `TMUX_PANE` が失われることがあり、Claude Code の
hooks（`azito-activity` / `azito-interaction` / `azito-notify` / `azito-question`）はいずれも
`TMUX_PANE` が空だと早期 exit するため、supervisor でラップした全ウィンドウで Tier 1 シグナル・
回答待ちバナー・完了通知が沈黙していました。

現在は `buildLoginShellCommand()`（`packages/tui-supervisor/src/PtyProxy.ts`）が、値が存在する
場合のみコマンド文字列の先頭で両変数を再エクスポートします。プロファイル評価の後に実行される
ため確実に復元されます。tmux 外での起動時は何も注入しません。

### supervisor の資格情報解決（AZITO_PREFIX 対応）

supervisor は `resolveHubEnv()`（`packages/tui-supervisor/src/env.ts`）で `AZITO_URL` /
`AZITO_WEBHOOK_TOKEN` を解決します。解決順序は「プロセス環境変数 → env ファイル」です。

ハブが `--prefix` モードで運用されている場合（`AZITO_HARNESS_PREFIX` が設定されている場合）、
ハブは supervisor の起動コマンドに `AZITO_PREFIX=<prefix>` を env 変数として埋め込みます
（`SupervisorLaunch.wrapWithSupervisor()`）。supervisor は `AZITO_PREFIX` に従って
`~/.azito/azitoctl-<prefix>.env` を読み、ハブの `AZITO_WEBHOOK_TOKEN` を取得します。
prefix 未設定時は従来どおり `~/.azito/azitoctl.env` を読みます。

これは Tier 1（hook）の「宛先プロファイルの原子的解決」（下記§3）と同じ `AZITO_PREFIX` 規約に
従います。`harness/setup.sh --prefix <name>` が書いた env ファイルを、hook と supervisor が
同じ規約で選択します。

### S3: バイト量ヒューリスティック（Combined mode）

S1・S2 が `unknown` の場合にのみ有効。Claude Code ≥2.1.236 on tmux では S1（画面規則）が先に
判定するため、通常はここに到達しない。S1 対応以前の supervisor や、タイトル・画面いずれも判定
できない generic TUI のフォールバックとして残る。

- バイト量ヒューリスティックで idle/active を判定する
- エコー緩和: **当該 tick に新規出力がある**閾値超過が `ACTIVE_CONSECUTIVE_TICKS`（2）tick 連続
  した場合のみ idle→active に遷移する（単発のキーストロークエコーでは遷移しない）
- `working` / `blocked` タイトルが観測された瞬間に S2（title-authoritative mode）に昇格する
- S3 で emit される active frame は `decidedBy: 'bytes'`、`status` なし

### S1 の working → idle 確認

S1（画面規則）で working → idle に遷移する際のみ、`IDLE_CONFIRMATIONS`（3）回の連続確認を行う
（各 `IDLE_RECHECK_MS`（100ms）間隔、上限 `IDLE_HOLD_CAP_MS`（700ms））。Claude Code の
スピナー行消去 → プロンプト箱描画の過渡状態で一瞬 idle に見える誤判定を防ぐ。idle → working /
blocked は即時遷移する。

| 定数 | 値 | 説明 |
|------|---|------|
| `ACTIVE_CONSECUTIVE_TICKS` | 2 | S3: idle→active 遷移に必要な連続閾値超過 tick 数 |
| `DEBOUNCE_MS` | 120 | S1: 画面評価のデバウンス（個別チャンク） |
| `MAX_DEBOUNCE_MS` | 300 | S1: 画面評価のデバウンス上限（初回ペンディングからの最大遅延） |
| `IDLE_RECHECK_MS` | 100 | S1: working→idle 確認の間隔 |
| `IDLE_CONFIRMATIONS` | 3 | S1: working→idle 確認の回数 |
| `IDLE_HOLD_CAP_MS` | 700 | S1: working→idle 確認の上限時間 |

### 登録時のスナップショット frame

`HubClient` は `registered` メッセージ受信時に `ActivityTracker` の現在状態をスナップショット
として activity frame を1枚送信する（`ready` 再送と同じ位置）。これにより、登録前に発生した
状態遷移が失われても、接続直後にハブが最新状態を認識できる。再接続時も同様に発火する。

## 3. Tier 1 -- Claude Code hooks

| 要素 | 内容 |
|---|---|
| シグナル | `UserPromptSubmit` フック → `start`、`Stop` フック → `stop` を `POST /api/webhooks/agent-activity` へ（共有 `AZITO_WEBHOOK_TOKEN`） |
| キー解決 | tmux の `#{?session_grouped,#{session_group},#{session_name}}` -- ブラウザタブ用リンクドセッション（`_azito_*`）経由でも正典セッション名で `windows` テーブルと突合。一致した**全ウィンドウ行**に反映 |
| 効果 | 該当キーの Tier 2/3 をバイパスして即時に状態を反転 |
| 失効 | クラッシュフェイルセーフ: Stop を受けないまま前面ペインが素のシェルに戻ったら解除。ウィンドウ消滅でも解除 |
| 前提 | 各サーバーで `harness/setup.sh` による配線が必要。未配線環境では発火しない（下位層が受け持つ） |

### 宛先プロファイルの原子的解決（AZITO_PREFIX 規約）

`AZITO_URL` / `AZITO_WEBHOOK_TOKEN` / `AZITO_SERVER_NAME` の3変数は、**常に単一のプロファイルと
してまとめて解決**されます。変数単位のマージは行いません。

| ルール | 条件 | 動作 |
|---|---|---|
| 1 | 3変数がすべて環境に存在する | その一式をそのまま使う（env ファイルは読まない） |
| 2 | それ以外 | 環境にある部分的な値をすべて破棄し、`AZITO_PREFIX` で選ばれた env ファイル（`~/.azito/azitoctl[-<prefix>].env`、mode 600）から一式を読む |

ルール2が「隙間を埋める」のではなく「捨てる」のは、ハブが作成する全 tmux セッション/ウィンドウへ
`AZITO_URL` を注入するため「URL だけある」状態が常態だからです。部分プロファイルを採用すると、
env ファイルの**別ハブのトークン**を注入された URL へ送ってしまいます（認証失敗であると同時に
資格情報の漏洩）。

したがって宛先の切り替えは個別変数の上書きではなく **`AZITO_PREFIX` のみ**で行います。
`harness/setup.sh --prefix <name> ...` がその env ファイルを書き、settings.json の hook コマンドへ
`AZITO_PREFIX` だけを埋め込みます。トークンは `curl --config -`（stdin）経由で渡され、argv には
現れません。

解決後、`AZITO_WEBHOOK_TOKEN` または `AZITO_SERVER_NAME` が空なら hook は何もせず exit 0 します。

対象スクリプト: `harness/hooks/azito-activity.sh`、`azito-interaction.sh`、`azito-question.sh`、`azito-session.sh`、`azito-subagent.sh`。

### セッション ID の追従（SessionStart フック / `sessionId`）

`/resume` や `/subtask` などで Claude Code のセッション ID が会話の途中で変わると、`windows.agent_session_id`
がウィンドウ作成時の値のまま残り、再起動時の `--resume` が古いセッションを開いてしまいます。これを防ぐため、
フックは stdin の JSON から `session_id` を読み、UUID 形式のときだけ webhook ボディに `sessionId` を付けます
（`azito-activity.sh` の `start`/`stop` も同様）。`SessionStart` フック（`azito-session.sh`、`setup.sh` が登録）は
`event: "session"` で送ります。

- ハブは突合した**エージェントウィンドウ**（`window_type = 'agent'`）の `agent_session_id` が `sessionId` と異なるときだけ更新する
- `event: "session"` は稼働状態（Tier 1 の hook 状態）を変更しない
- 更新は `GET /api/debug/activity` の `sessionUpdate`（`from` / `to` / `at` / `event`）に現れる

SessionStart は `claudeConfigDir`、`claudeConfigDirExplicit`、`hookTimestamp` も送り、local の設定先を pane ごとに記録します。分割 pane（ordinal ≥ 2）も対象です。設定先を記録済みの窓は start / stop で ID を更新せず、スリープ中の窓は更新しません。不正な設定先は破棄し、ID の追従は続けます。詳細は [隔離実行](isolated-execution.md) を参照してください。

### ウィンドウ同定方式（段階4: muxPaneRef 優先）

Tier 0（supervisor）と Tier 1（hook）が送ってくるシグナルをハブ側の `windows` テーブル行に紐付ける際、以下の優先順位で同定します:

| 優先度 | 方式 | 内容 |
|---|---|---|
| 1 | `muxPaneRef`（tmux `%N`） | `PaneHandleResolver` がペイン ID を `IMuxClient.refFromPaneHandle()` → `windowRepo.findByServerAndRef()` で逆引き。結果は 30 秒（正）/ 5 秒（負）キャッシュされ、`sessions:updated` で無効化される |
| 2 | 4 要素照合（フォールバック） | session 名 + windowSpec（名前 or 番号）+ paneIndex の組み合わせで `windows.findAll()` を走査する従来方式。`muxPaneRef` が無い場合、または逆引き失敗時に使用 |

supervisor の `register` 受理時に `muxPaneRef` がある場合、ハブは即座にバックグラウンドで逆引きを発火しキャッシュを温めます（`PaneHandleResolver.warm()`）。これにより、hook シグナルが届く前でも診断パネルの supervisor 行は `muxPaneRef` ベースで照合されます。

診断パネル（`GET /api/debug/activity`）の各行に `supervisorMatchedBy`（supervisor との照合方法）と `hook.matchedBy`（hook シグナルの照合方法）が追加されています。

## 4. Tier 2 -- ペイン分類（タイトル/画面）

5秒ポーリングでペインタイトルと画面末尾を規則分類します（`paneStateClassifier.ts`）。
先勝ちの規則リストで、supervisor 側のタイトル追跡と**同一のグリフ集合**を使います
（変更時は `packages/tui-supervisor/src/TitleStateTracker.ts` の `WORKING_SPINNER_RE` も
更新する規約）。

| エージェント | 規則（上から先勝ち） |
|---|---|
| claude | 画面に選択/確認プロンプト（"enter to select" ＋ "esc to cancel"、"do you want to proceed?"）→ **blocked** ／ タイトル先頭が稼働グリフ → working ／ `✳ ` → idle ／ 画面に "esc to interrupt" → working ／ プロンプト枠（`❯`）→ idle |
| codex | タイトルに "Action Required" → **blocked** ／ 稼働グリフ → working ／ 画面に確認文言（"allow command?"、"enter to submit"、"[y/n]" 等）→ blocked ／ 非空タイトルのみ → idle |

`claude` / `codex` 以外（`generic` 等）は常に `unknown` を返し、Tier 3 へ落ちます
（`CLASSIFIABLE_AGENT_TYPES`）。

### `api_error` ルール（error 状態）

claude の画面規則には `api_error` があります。Claude Code の API エラー表示（`API Error` に
`Request timed out` / `Overloaded` / `Connection error` / `Service unavailable` のいずれかが続く行）を、
プロンプト箱の上部（`above` 領域）で検出し、`error` 状態として分類します。

- 通常の `idle`（正常完了）とは区別され、停止遷移の reason は `api_error` になります（§7）
- priority は 80 で、`permission_prompt`（85）より低い。選択/確認プロンプトが出ている間は blocked が優先されます

### 画面確認の3値（blocked / not_blocked / unknown）

画面確認（`screenVerdict()`）の答えは3値です。`unknown` は「blocked でない」の同義語ではなく
**「見られなかった」**を意味します。

| 答え | 発生条件 |
|---|---|
| `blocked` | 画面規則が blocked に一致 |
| `not_blocked` | 画面を読めて、blocked ではなかった |
| `unknown` | `capture-pane` が失敗/非0終了、tmux スナップショット（`listSessions`）がそのサーバーで失敗、または分類規則を持たないエージェント種別 |

`unknown` のとき、そのキーは**直前 tick に公開していた状態を保持**します
（`heldStatusOnUnknown()`）。これは**保留であって昇格ではありません** -- 既に持っていた状態
（working か blocked）を維持するだけで、より良い状態にはなりません。かつ有界で、失敗が
**`UNKNOWN_HOLD_MS`（30秒）**続いたらその層本来の判定に戻ります。`unknownSince` は連続失敗の
**最初**の時刻で、後続の失敗ではリセットされません（成功でクリア）。

### 再キャプチャの抑制と並列度

`capture-pane` は往復コストが高いため、次のキャッシュ規則で回数を抑えます。

- 同一 tick 内の再問い合わせはキャッシュ値を返す
- 直前の答えが `not_blocked` で、かつ `window_activity` が前回成功時から進んでいなければ
  再キャプチャしない（再描画のないペインは繰り返し読まない）
- キャッシュ済みの `blocked` は**決して再利用しない** -- プロンプトが消えた瞬間を捉えることが
  目的であり、入力枠しか再描画しないペインは activity だけではキャッシュを無効化できないため
- `unknown` も再利用しない（毎 tick 読み直す）

キャプチャはラダー実行前に `prefetchScreenVerdicts()` でまとめて先読みし、**サーバー単位で最大
`SCREEN_CHECK_CONCURRENCY`（4）並列**で走らせます。逐次実行だと1 tick のコストが全ペインの往復の
合計になり、tick 間隔を超えて次の tick が落とされるためです。サーバー間は並列です。

## 5. Tier 3 -- 活動量ヒューリスティック

| 条件 | 内容 |
|---|---|
| 稼働 | tmux `window_activity` が **30秒以内**（`ACTIVITY_THRESHOLD_SEC`）に進んでいる、かつ前面ペインのコマンドが素のシェルでない（シェルでのキー入力エコーも activity を進めるための除外） |
| 開始デバウンス | 未確認キーは直近 `START_WINDOW_TICKS`（4 tick ≒ 20秒）の窓内で `START_CONFIRM_ADVANCES`（2回）の活動前進を集めて開始を確定 -- 一瞬の出力（ペインへのフォーカスによる再描画は activity をちょうど1回進める）で誤点灯しない |
| 停止 | 30秒間 activity が進まない、または前面が素のシェルに戻る |

デバウンスが「連続 N tick」ではなくスライド窓内の回数なのは、15秒おきにしか出力しない
バースト型のエージェントを取りこぼさないためです。

## 6. Tier 4 -- プロセス＋トランスクリプト（プローブ）

supervisor も hooks も無く、タイトルも活動量も語らないウィンドウの受け皿です。
**バックグラウンドで15秒ごと**にスナップショットを更新し、`collect()` はキャッシュを参照する
だけです（tick をブロックしない）。

| 段階 | 内容 |
|---|---|
| 1. プロセス実在 | サーバー単位で1回取得した `list-panes` / `ps` スナップショットから、ペインの子孫プロセスに claude/codex（basename）を探す。無ければ offline |
| 2. セッション解決 | ウィンドウの `agentSessionId`（未紐付けなら resolver の cwd 照合を低頻度・バックオフ付きで自動起動し、採用ガード付きで書き戻し） |
| 3. 末尾走査 | セッション JSONL の末尾をエスカレーション後方スキャンで走査し、`in_progress` / `terminal_final` / `terminal_interrupted` / `terminal_local` / `unknown` に分類（下記） |
| 4. 判定 | **working と判定するのは**: 末尾が `in_progress` かつ「最後の意味のあるエントリの timestamp」が **120秒以内**（`SESSION_ACTIVITY_WINDOW_MS`）のときのみ。`terminal_*` と unknown は working 根拠にならない（ファイル mtime は使わない -- resume 時の housekeeping 書き込みで誤点灯しないため） |
| 5. 完了合成 | `terminal_final` を観測したら completedAt を運び、どの tick も稼働を目撃できなかった短いターンでも **completed 遷移をサーバーが合成発行**（30秒受理窓、二重発行防止付き） |

### 末尾走査（エスカレーション後方スキャン）

実セッションの末尾は attachment（1件で数KB〜）や `ai-title` / `file-history-snapshot` といった
housekeeping レコードで埋まることが常態です。固定 16KB の単発窓では意味のあるエントリに届かず
`unknown` を返し、Tier 4 の working/completed 判定とチャットの回答待ちゲートが実セッションで
ほぼ常に沈黙していました（実測: 25KB のセッションで user 発話 627B の後ろに attachment 5件
約24KB）。

現在は `scanSessionTailState()`（`packages/server/src/modules/transcripts/sources/entryHelpers.ts`）が
段階的に窓を広げます。

| 項目 | 値 |
|---|---|
| 走査窓の段階（`TAIL_STATE_SCAN_WINDOWS`） | 16KB → 64KB → 256KB |
| エスカレーション条件 | その段階で意味のあるエントリが1件も得られなかった場合のみ |
| 打ち切り | 意味のあるエントリを発見 ／ 窓がファイル先頭に到達（`hasOlder === false`）／ 最大窓（256KB）を使い切って `unknown` |
| 読み取り総量の上限 | **672KB**（= 2 × (16+64+256)KB）。1段階あたり「改行探索のプローブ」＋「本読み」の最大2走査 |

各段階は前段の続きから遡るのではなく、常に EOF から一回り大きい窓を読み直します。
`readBeforeWindow` にはオーバーサイズ行の窓拡張（既定で要求サイズの最大8倍まで遡る）を止める
`maxExpandWindows: 1` を渡しており、これにより遡る深さは末尾から厳密に 256KB に収まります
（この抑止が無いと実測 1.7MB の同期読みが発生し得ました）。窓を埋め尽くす 256KB 超の単一
レコードはその段階で改行が見つからず、最終段階まで進んでも決着しないので `unknown` になります。

### 安全装置

1. Tier 4 は **working のみの加算的判定** -- idle/offline は Tier 3 へフォールスルーし、未紐付け
   ウィンドウで上位判定を沈黙させない
2. プローブ取得が失敗し続けた場合、**最終成功から60秒**（`PROCESS_PROBE_MAX_AGE_MS`）を超えた
   キャッシュは使わない（失敗は「新しい答えが無い」であって「何も動いていない」ではないが、
   古い答えで停止済みのエージェントを永久に点灯させてはならない）
3. 実行ラン終了直後のキーは「プローブが非稼働を観測するまで」Tier 4 を無効化（終了遷移の
   飲み込み防止）

## 7. 停止遷移の reason

`agent:activity` 通知ペイロードには `windowId?: number`（`windows` テーブルの主キー、解決可能な場合のみ）が付きます。`supervisor:ready` にも同様に `windowId?: number` が含まれます。Push 通知のディープリンク URL にも `windowId=` パラメータが付与されます（旧パラメータ `server` / `target` も併記）。

稼働→停止の遷移イベントには**停止理由**が付きます。UI の「完了」行は `completed` のみから
生成されます（中断・削除・オフラインは完了扱いしない）。

| reason | 発生経路 | UI での扱い |
|---|---|---|
| `completed` | supervisor の active→idle ／ hook の Stop ／ Tier 2 の working→idle ／ Tier 4 の `terminal_final` 観測（合成含む） | 「完了」行を生成（保持は設定に従う。再完了で更新・未確認に戻る）。完了 push 通知 |
| `interrupted` | 末尾が中断マーカー（停止ボタン・Esc） | 完了行を作らない |
| `api_error` | Tier 2 がペイン画面に Claude の API エラーメッセージを検出（§4）。エージェントは停止しているが、正常完了ではない | 完了行を作らない。「API エラーで停止しました」通知 |
| `deleted` | tmux ウィンドウ消滅（live→gone のエッジで一度だけ）／ `windows` 行の削除。改名・スリープは行が残るので含まない | 該当の完了行も即時除去 |
| `offline` | プロセス消滅・クラッシュフェイルセーフ・supervisor の `child_exit` / 切断 | 完了行を作らない |
| `unknown` | 活動が枯れた等、終端の証拠が無い停止 | 完了行を作らない |

`completed` / `interrupted` は鮮度ゲート（`COMPLETION_SYNTHESIS_MAX_AGE_MS` 以内の観測）を通った
場合のみ採用されます。

## 8. タイミング定数

| 定数 | 値 | 意味 |
|---|---|---|
| `POLL_INTERVAL_MS` | 5秒 | monitor の評価 tick（Tier 2/3 の反映粒度） |
| `START_CONFIRM_ADVANCES` | 2回 | Tier 3 の開始確定に必要な活動前進の回数 |
| `START_WINDOW_TICKS` | 4 tick（≒20秒） | 上記回数を数えるスライド窓の幅 |
| `UNKNOWN_HOLD_MS` | 30秒 | 画面確認が `unknown` の間、直前状態を保持できる上限 |
| `SCREEN_CHECK_CONCURRENCY` | 4 | `capture-pane` のサーバー単位の同時実行上限 |
| `PROCESS_PROBE_REFRESH_MS` | 15秒 | Tier 4 スナップショットの背景更新周期 |
| `PROCESS_PROBE_MAX_AGE_MS` | 60秒 | プローブ成功からこの時間を超えたキャッシュは判定に使わない |
| `ACTIVITY_THRESHOLD_SEC` | 30秒 | Tier 3 の活動鮮度窓（稼働の維持・停止判定） |
| `SESSION_ACTIVITY_WINDOW_MS` | 120秒 | Tier 4 の「最後の意味のあるエントリ」の鮮度窓 |
| `COMPLETION_SYNTHESIS_MAX_AGE_MS` | 30秒 | 合成 completed 遷移の受理窓 |
| `OPERATION_ATTRIBUTION_TTL_MS` | 90秒 | 実行ラン終了後、合成完了をそのランに帰属させる猶予 |
| `LAST_TRANSITION_TTL_MS` | 30分 | 診断パネル用に「最終遷移」を保持する期間（判定には未使用） |
| supervisor keepalive | 15秒 | active 中の activity フレーム再送（ハブ再起動後の状態回復） |
| 完了行の保持期間 | 既定 60分（30分〜7日） | 「設定」→「通知」。フロント Provider が load 時・定期・保存時に適用。確認済み（`seenAt` あり）の行は件数の上限（既定 10）も受ける |

E2E では `AZITO_E2E_FAST_INTERVALS=1` が**観測周期のみ**（tick 1.5秒 / プローブ 3秒 /
キャッシュ TTL 2秒）を短縮します。判定閾値（`PROCESS_PROBE_MAX_AGE_MS` 60秒、`UNKNOWN_HOLD_MS`
30秒、`COMPLETION_SYNTHESIS_MAX_AGE_MS` 30秒、`SESSION_ACTIVITY_WINDOW_MS` 120秒）は本番と同一
です -- 閾値まで縮めると E2E が本番と異なる意味論を検証してしまうためです。

## 9. 診断パネルの読み方

Settings → System → **稼働検知診断**（3秒更新・読み取り専用、API は `GET /api/debug/activity`）。

| 表示 | 意味 |
|---|---|
| `tier0_supervisor` | 現在の supervisor 接続から受信したフレームがこの状態を決めている（証拠世代チェック済み）-- 「supervisor が実際に検知している」客観的根拠 |
| supervisor 列「フレーム未受信」 | 接続は生きているが activity フレームがまだ来ていない（旧ビルド supervisor／再接続直後）。判定は下位層が代行中 |
| `tier1_hook` 〜 `tier4_probe` | その層のフォールバックが判定した状態。`tier4_probe` 表示が多い場合は supervisor / hook の配線を確認 |
| `none`（稼働中） | 実行ラン登録による稼働（登録 = 稼働。検知層の判定ではない） |
| `tier0_mux` | マルチプレクサ自身（misao、§13）が報告した状態で判定された行。行の `mux` 材料にある misao 側の判定ルール名（`exit` / プロファイル名 / `title` / `bytes`）が Tier チップの横に出る |
| `heldForStopHook: true` | misao の idle を Stop hook 待ちで保留している行（§13）。mux は idle だが行はまだ稼働として見える（最長 4 秒）。保留中も画面確認は行い、blocked ならその場で blocked になる |
| `refinedBy: tier1_hook_stop` | misao 窓で `tier0_mux` の idle を Claude の Stop hook が完了と確認した印（§13）。`decidedBy` は `tier0_mux` のまま |
| `refinedBy: tier2_title` | Tier 0 が idle と判定した行を Tier 2 の画面分類が blocked へ精緻化した印（misao 窓では `tier0_mux` の working 行も対象、§13）。`decidedBy` は判定した層のまま残る（「Tier 0 idle ＋ Tier 2 blocked」と読む） |
| 最終遷移 | 直近の遷移とその reason（§7）-- 「なぜ消えたか」の証跡 |

行の並びは state 順（working → blocked → idle → offline → none）です。
`evidenceAt` が無い、または supervisor の `connectedAt` より古い `tier0_supervisor` 行は、
フロント側で「未判定」に書き換えられます（`isStaleTier0`）。

### 表示条件ゲート

診断パネルは常時表示ではありません。開発者向けの内部情報のため、次の条件を満たす環境でのみ
UI 導線が現れます（`isDiagnosticsEnabled()`）。

```
diagnosticsEnabled = (deployMode === 'source') || (updateChannel === 'rc')
```

つまり**ソースチェックアウト**か **rc チャンネル**の環境に限られます。判定結果は
update-status 応答の `diagnosticsEnabled` に載り、フロントは**フェイルクローズ**
（未取得・取得失敗時は非表示）で扱います。API（`GET /api/debug/activity`）自体は無条件で、
ゲートされるのは UI 導線のみです。

### ステータスバー導線

Settings 画面へ移動しなくても、ステータスバーの「稼働検知」項目からフローティングの
ドロップダウンで開けます（Hub 項目とフォーカス中サーバー項目の間）。

| 要素 | 内容 |
|---|---|
| ドット | offline 以外の行が無い → 消灯 ／ イベント駆動層（`tier0_supervisor` / `tier1_hook`）で判定された行がある → アクセント ／ それ以外（フォールバック層のみ）→ 減光 |
| ポーリング | 開いている間 3秒、閉じている間 30秒 |
| 表示内容 | コンパクト表示。offline 行は隠して件数だけフッターに出す。「全件表示 →」で Settings の全件テーブルへ |
| 行クリック | 該当タスク／ターミナルを開く。通知センターのナビゲーション対応オープナーを使うため、ワークスペース外のグローバルページからでも遷移できる（行には `projectId` が含まれる） |

## 10. インタラクション（質問）ライフサイクル

エージェントが AskUserQuestion で応答待ちになったとき、チャットビューで質問を表示します。カードに出すのは、**端末の画面から読み取ったピッカー**（質問文・見出し・番号つきの選択肢）で、番号は画面に描かれたものを使います（利用者が見ている選択肢と送る番号が必ず一致します）。チャットから答えられるのは、画面のピッカーが「1 問・単一選択・選択肢 9 個まで」の形のときだけです。複数の質問・複数選択・プレビューつき・形を確かめられないもの・画面を読めないときは、内容を表示したうえで端末での回答へ誘導します。
複数選択・多数の選択肢でも内容は捨てずに表示します。チャットから答えられるのは「1 問・単一選択・
選択肢 9 個まで・プレビューなし」の形だけで、それ以外は内容を表示したうえで端末での回答へ誘導します。

```
PreToolUse hook（azito-question.sh、matcher AskUserQuestion）
   |  質問文と質問の ID（tool_use_id）つきの open シグナル
   |                              Notification hook（azito-interaction.sh）
   |                                 |  質問文も ID も無い open シグナル（約1分遅れ）
   v                                 v
POST /api/webhooks/agent-interaction  →  InteractionMonitor が pending 状態を開く
   |
   |  （窓の画面を定期に読み、質問のペインの今のピッカーを構造として読み取って、指紋と一緒に InteractionMonitor に記録する）
   +--> 画面のピッカーを読めて、答えられる形（1 問・単一選択）: 「回答カード」（画面のピッカーを出し、選択肢を選び、「送信」ボタンで回答。ID の有無は問わない）
   +--> 答えられない形・画面を読めない: 「質問カード」（ハブが持つ内容、無ければ画面のピッカーを全部表示 + 端末を開くボタン）
   +--> 質問文も画面のピッカーも無い: 「回答待ちバナー」（理由が分かっていれば理由つき）
   |
   |  （同時に Tier 2 の画面規則が同じペインを blocked と分類し、稼働表示は blocked のまま
   |    維持される。この間 completed 遷移は発行されない）
   v
選択肢を選ぶ（選び直せる・まだ送らない）→「送信」ボタン → POST /api/transcripts/window-signal { action: 'answer', key, fingerprint, toolUseId?, paneId }
   |  質問の ID（あれば）・ペインの検証（isAnswerClaimable）→ 送る直前にペインの画面を読み直し、今のピッカーの指紋が受け取った指紋と完全に一致し、番号がその選択肢の範囲内か確かめる（verifyAnswerScreen）
   |  → 質問の確保（claimPendingAnswer）→ 数字キー1文字を送出
   |  どれかが通らなければ何も送らない（検証に落ちたら 409、画面が確かにピッカーでなく、一度はピッカーを見ていれば質問を閉じて 409 `question_screen_gone`、画面を読めない・まだピッカーを見ていないときは質問を残して 503 `question_screen_unreadable`、画面のピッカーが見せていたものと違えば質問を残し、読み直した内容を添えて 409 `question_screen_changed`、番号が範囲外なら 400）
   v
送信済みカード（スピナー表示）のまま余韻で残る（20 秒たっても画面が進まなければ「確認できない」+ 端末へ誘導）。
   |  この経過（送った質問・選んだ答え・確認の期限）はカードの外（ConversationView の useAnswerSubmission）が
   |  送信を始めた時点から持つので、応答より先にポーリングが質問の消滅を返してカードが外れても消えない
   |  会話の記録に、その質問の ID の tool_result が現れて pending をクローズ（ID は質問の追跡と閉じる判定のためだけに使う）
   v
チャットに answered（選択肢に ✓）／ declined のカードを正典として表示
```

チャットビューは約2秒間隔でポーリングし、`GET /api/transcripts/:agent/:id` の応答に載る
`pendingInteraction` / `pendingQuestion` からこの状態を導出します。

### 質問カードが出る条件

`pendingQuestion` は `pendingInteraction` のゲートの**内側**に入れ子になっており、カードが
バナーより広い条件で出ることはありません。

| ゲート | 条件 |
|---|---|
| ワーカー種別 | `workerType` プロファイルの `interactionSignal` が `none`（例: codex）ならモニターを参照せず `pendingInteraction: false` |
| pending 存在 | `InteractionMonitor.getPendingSnapshot(windowId)`（1 回の読み取りで識別子・内容・理由・画面のピッカー・答えられない理由をまとめて取る）。ハブが知らない質問は、会話の末尾にある未回答の AskUserQuestion がちょうど 1 つで、窓の画面にピッカーがあるとき、その ID を画面のピッカーに結びつけて拾い上げる（下の「記録からの復元」） |
| セッション末尾 | `getSessionTailState(sessionId).state === 'in_progress'`（§6 の末尾走査を使う。固定 16KB 窓だった頃このゲートがほぼ常に沈黙していた） |
| 内容の有無 | シグナルが検証済みの `content` を運んでいるか、画面からピッカーを読めていれば `pendingQuestion`（`questions` = ハブが持つ内容（無ければ空）、`screen` = 画面のピッカー（見出し・質問文・選択肢の `number` / `label` / `description`・`fingerprint`））。どちらも無ければ `pendingInteraction` だけ（バナー）。内容が無い理由が分かっていれば `pendingContentIssue`（`too_large` / `invalid_shape` / `no_node`）をバナーに添える |
| 回答可能な形 | サーバーが `pendingQuestion.answerable` で返す（`InteractionMonitor` の `questionBlocker`。回答の受け付け `claimPendingAnswer` と同じ判定）。**画面のピッカーが 1 問・単一選択の形**（下の「答えられる形」）で、ペインが分かっていて、ハブの内容があればそれも「複数の質問・複数選択・プレビューつき・AskUserQuestion 以外」と言っていないこと。選択肢は 1〜9 個。答えられない形は `terminalOnlyReason`（`multiple_questions` / `multi_select` / `preview` / `option_count` / `not_ask_user_question`、ほかに `pane_unknown` = 記録から復元した質問で、どのペインのものか分からない、`screen_unreadable` = 画面のピッカーをまだ読めていない・読めない状態が続いている・形を確かめられない（カーソルの印が見つからない・複数ある画面も含む）。読めれば答えられる状態に戻る、`cursor_on_free_input` = 端末のカーソルが足された項目（`Type something.` などの自由入力の行）にある。選択肢の行に戻せば答えられる）つきで、内容（ハブが持つもの。無ければ画面のピッカー）を表示し端末へ誘導する。質問の ID の有無は問わない |
| 送信失敗後 | カードは据え置かれ、理由（質問がすでに閉じた 409 `question_not_current` / 端末がもう質問の画面でなかった 409 `question_screen_gone` / 画面を読めず送らなかった 503 `question_screen_unreadable` / 端末の表示が見せていたものから変わっていて送らなかった 409 `question_screen_changed` / 通信失敗）を `role="alert"` で示し、端末へ誘導する。**再送できるのは `question_screen_unreadable` と `question_screen_changed` だけ**（何も送っていないと確かなので、選び直して「送信」を押し直せる）。`question_screen_changed` の応答は読み直した `pendingQuestion`（画面のピッカーと指紋）を運び、カードはそれに差し替わり、**選択は外れる**（「端末の表示が変わりました。選び直してください」）。ほかの 409 と通信の失敗は送れたかどうか分からない・もう質問ではないので再送させない（二重に数字を送ると次の入力欄へ混入する）。**送信の経過の選択は、いまのカードと同じ指紋のときだけ引き継ぐ**: 503 のあとにポーリングで画面が変わり（指紋が変わり）カードが作り直されたときは、前の番号を使わず選び直させる（選ぶまで送れない）。再送できない失敗の据え置きにも、指紋が違えば前の選択は出さない。再送できる失敗の据え置きカードは、いまの質問が端末への誘導（読めない状態が `UNREADABLE_LOOKS_LIMIT` 回続いた・複数の質問に替わった、など）のときは出さず、誘導を出す（`pendingQuestion.ts` の `selectCard`）。回答を送ってから 409 `question_screen_changed` が届くまでに会話（窓・ペイン・会話の記録）を切り替えたときは、その応答でカードを差し替えない（切り替え先に前の会話の質問を入れない）。「送信」は押したあとも `aria-disabled` で押せなくなるだけで、キーボードのフォーカスは残る |

注: セッション末尾の分類では、未回答の AskUserQuestion の tool_use レコードを（表示用とは異なり）除去せず残す。除去すると直前の前置き text が末尾とみなされて `terminal_final` になり、質問カードが出なくなるため。回答済みならば対応する tool_result が interaction として末尾側に来るので影響しない。表示（`readSession` / `readSessionBefore`）は従来どおり tool_use を除去する。

### 各段階の前提と規約

| 段階 | 内容 |
|---|---|
| 質問のフック（PreToolUse） | `harness/hooks/azito-question.sh`（Windows は `azito-hook.mjs question`）。`~/.claude/settings.json` には **PreToolUse の matcher `AskUserQuestion`** で登録する（`setup.sh` / `setup.mjs`。以前の PermissionRequest 登録は入れ直しのときに取り除く）。PreToolUse はツールの呼び出しごとにピッカーが開く前に発火し、権限を飛ばすモード（`bypassPermissions`）でも発火する。入力は `tool_use_id`（呼び出しの ID）と `tool_input` を持つ。**PermissionRequest の入力には `tool_use_id` が無い**（Claude Code 2.1.332 のバンドルで確認: `PreToolUse` は `{hook_event_name, tool_name, tool_input, tool_use_id, ...}`、`PermissionRequest` は `{hook_event_name, tool_name, tool_input, permission_suggestions, mcp_server?, ...}`）ため、質問の特定には使えない。stdin ペイロードの `tool_input`（`questions`: 1〜4 問、各 `{question, header, multiSelect, options: [{label, description, preview}]}`）を内容を捨てずに転送し、`tool_use_id` を `toolUseId`（質問の識別子。`^[A-Za-z0-9_.:-]{1,200}$` に合うときだけ）として添える。内容を運べないとき（`contentDropped`）も ID は添える。`preview` 本文は運ばず `hasPreview` だけを送る |
| 純粋な観測者であること | PreToolUse hook は stdout に書いた内容でツール呼び出しの許可や入力を左右できてしまうため、この hook はどの経路でも stdout に**一切書かず**常に exit 0 する。AskUserQuestion 以外のツール呼び出しは何もせず即座に return |
| Notification hook | `azito-interaction.sh`。質問文も質問の ID も取得できず「回答待ちである」ことだけを報告する。約1分遅れて届く。どちらのシグナルも同じペインの pending 状態を開くが、**ID を持たない合図は、ID を持つ質問を上書きも引き継ぎもしない**（`lastSignalAt` を進めるだけ）。ID を持つ質問の ID・内容を、ID の無い合図の内容で置き換えると、前の質問の識別子が別の質問へ載る |
| argv 非露出 | トークンも質問文も `curl` の argv に載せない（`ps` からローカルの全ユーザーに見える）。ペイロードは `--data-binary @-` で stdin から、トークンは `--config <(...)`（プロセス置換）から渡す。一時ファイルを残さず、トークンが別プロセスの引数になることもない |
| TMUX_PANE 前提 | hook はいずれも `TMUX_PANE` が空だと exit 0 する。supervisor 配下では §2 の再エクスポートがこの前提を満たす |
| 識別子の役割 | 質問は Claude Code の `tool_use` ID（`toolUseId`）で**追跡**する: 会話の記録の答えの行（`tool_result`）で閉じる、同じ ID の合図は同じ質問、別の ID の合図は置き換え、チャットの回答に添えてモニターの質問と一致を確かめる（一致しなければ 409 `question_not_current` で何も送らない）。**ID は、どのピッカーに番号を送るかを決めない**（それは下の指紋）。ID を持たない質問（古いフック・Notification フックだけ）も、画面のピッカーを読めてペインが分かれば答えられる（回答に ID は添えず、モニター側の ID も無いことを確かめる）。ID を持たない合図は ID を持つ質問を上書きも引き継ぎもしない。同じペインで別の ID の質問が来れば置き換える。`openedAt` はハブが質問を知った時刻で、画面の表示用と、ID の無い質問をカードで追う鍵に使う |
| ペイン束縛 | pending にはシグナル発火元の `paneIndex` を記録する。クライアントが指定した `paneId` はそのまま信用せず tmux のペイン index へ解決してから突合する -- 複数ペインのウィンドウでは、クライアントが名指しするペインがピッカーを開いているペインとは限らず、別ペインへ数字が飛べばそこで動いているプロンプトへ文字が混入する |
| 送出できるキー | 画面から読んだ選択肢の番号の数字キー1文字（`1`〜`9`）のみ。Claude Code が選択肢の後ろに足す項目（`Type something.`、罫線の下の `Chat about this`。選ぶと自由入力に入る）は選択肢から外し、その番号は送らない。「回答可能な形」（上表）に限る。複数の質問（タブと Submit の操作）・複数選択（トグルと確定）・プレビューつき（数字がカーソル移動だけで Enter が要る、Claude Code 2.1.332 のバンドルで確認）は、リポジトリに画面の見本も仕様も無くキーの列を確かめられないため、チャットからは送らず端末へ誘導する |
| 検証の原子性 | 質問の ID（あれば）・ペイン・質問形の検証はすべて確保と同じ1ステップ（`claimPendingAnswer`）で行い、成立しなかった場合は pending を消さない。確保は質問を閉じて「戻し券」を返し、受け付けたあとペインが見つからず送れなかった（またはキー送出が例外になった）ときは `restore()` で質問を元に戻して理由を返す（キーが届いていないのに閉じた扱いにしない） |
| 送る前の画面の確認 | 数字キーを送る直前に、ペインの画面を読んでいまも AskUserQuestion のピッカーが出ているか確かめる（`WindowInputService.verifyAnswerScreen`。判定は `questionScreen.ts` の `classifyQuestionScreen`で、共有の画面規則は変えていない）。結果は **3 値**: ①ピッカー（キー案内 `Enter to select · ↑/↓ to navigate · Esc to cancel` が画面の末尾にあり、選択肢の行がある）②確かに違う（許可の確認、エージェントの待機・稼働の画面、ピッカーが画面の上へ流れた後ろに別の出力がある、案内の後ろに別の行（死んだ Claude のピッカーの残りの下のシェルのプロンプトなど）が続いている）③どちらとも言えない（案内が欠けている・切れている、何も読めないなど）。**質問を閉じて 409 `question_screen_gone` を返すのは②のときだけ**。③と、画面を読めない・Claude 以外のペインは、質問をそのまま残して 503 `question_screen_unreadable`（どちらも何も送らない）。キー案内は、狭い端末で単語の間に折り返されても読めるよう、改行と連続した空白を 1 つの空白に寄せてから照合する（共有の `blocked_form` は折り返しを戻さずに探すため使わない）。案内が全部あれば、選択肢が Yes / No でもピッカーで、許可の確認と取り違えない（許可の確認と判定するのは案内が無い画面だけ。案内が切れた Yes / No の質問は③）。前面のコマンドが素のシェルなら質問の画面ではない（②）。前面のコマンドが**不明**（Windows の misao など、取れないのが普通のホスト）でも、それを理由には止めず画面の判定で決める（窓の worker 種別が Claude 以外と分かっているときは止める）。実機の見本は `packages/shared/src/__fixtures__/claude-2.1.263/blocked-ask-*`。エージェントが Stop を出さずに終わった（kill・OOM・切断）あとの押せるカードへ数字が打たれるのを防ぐ。**ピッカーが出ているだけでなく、利用者が見ていたものと同じであること**も確かめる: 画面のピッカーを**構造として**読み取り（`pickerReader.ts` の `readQuestionPicker`。下の行）、今のピッカーの**指紋が、回答に添えられた指紋と完全に一致**し、形が 1 問・単一選択のままで、番号がそのピッカーの選択肢の範囲内にあるときだけ送る。**ハブが持つ質問の内容とは比べない**（画面が正。番号は画面から読んだものなので、画面が見せていたものと同じなら、番号が指す選択肢も同じ）。結果: 読み取れない（構造が合わない・案内が欠けているのと同じ扱い）→ 503 `question_screen_unreadable`。構造は読めたが指紋が違う（次の質問・選択肢の文や数の違い・画面の幅の違い）→ 409 `question_screen_changed`（読み直した内容で `pendingQuestion` を返し、モニターの画面のピッカーも同じ内容に更新する。カードが差し替わって選び直す）。番号が範囲外 → 400 `option_out_of_range`。カーソルが `Type something.` / `Chat about this` の行にある（`cursor_on_added_item`）・選択肢が 10 個以上（`MAX_DIGIT_KEY_OPTIONS` 超え）も、指紋が合っていても `changed`（409 `question_screen_changed`。カードは端末への誘導に替わる）。**ハブが画面を保持していない状態（`screen` が無い）で受け付けた回答も、この読み直しが「単一選択・選択肢が上限内・指紋が一致」のすべてを満たさない限り送らない**（受け付けは送るかどうかを決めない）。どれも何も送らず、質問を残す。**保証する範囲**: 画面の今のピッカーの指紋が、利用者が見ていたピッカーの指紋と同じときだけ送る（質問文・見出し・label・description・番号・並び・数・画面の幅が 1 文字でも違えば送らない）。**残る場合**: ⓪カーソルが `Type something.` / `Chat about this`（自由入力の行）にあるときは、数字キーが選択にならず入力欄へ文字として入る（Claude Code 2.1.332 の本体で、焦点が入力型の項目のとき、矢印の処理に続けて数字の処理の前に抜けることを確認）。カーソルの位置は指紋に入れないため指紋では分からないので、読み取りでカーソルの行を記録し、足す項目の上にあれば**答えさせない**（`shape: cursor_on_added_item` → 理由 `cursor_on_free_input`、カードは端末への誘導）。カーソルを選択肢の行に戻せば、また答えられる ①画面の確認とキーの送出の間に端末で答えられる/画面が変わる競合は閉じない ②指紋は画面の描かれ方の同一性なので、**文面が全く同じ別の質問**（同じ内容を続けて 2 回、など）は区別できない（同じ文面なら送る番号の意味も同じ）③ID は送り先を決めないので、モニターの質問（ID）と画面のピッカーが別の質問だったとき（同じメッセージで続けて呼ばれた次の質問など）も、カードは画面のピッカーを出し、そこへ送る（利用者が見ている画面と一致する）④質問文の中に、完全なキー案内の行と罫線・見出しの行を丸ごと入れて（偽のピッカーの形を描いて）質問を作られると、範囲の始まりは画面だけでは一意に確定できず、偽の見出しから始まる範囲で読まれて本物の質問文の一部が指紋とカードに入らない（質問文を作れる者にしか作れない形。ブロックはせず、ここに残る場合として記す）。**案内の下に行が続く画面**は、その行が確かにシェルのプロンプト（`user@host:~/work$`、`C:\work>`、`PS C:\work>`、単独の `$`）なら②、それ以外（Claude Code が設定された status line を描くかもしれない行）は③にする（status line がピッカーの下に出るかは、見本・Claude Code 2.1.332 の本体の読み取りでは確かめられなかったので、閉じすぎない側に倒した）。画面を読む前にペイン一覧の取得と copy-mode の解除を済ませ、確認と送出（`sendAnswerKey`）の間には待ちを置かない。確認から送出までの短い間に端末で答えられると数字が入力欄へ入りうる残り幅は、端末側の仕組みが要るので扱っていない。**ピッカーを一度も見ていない質問**（PreToolUse のフックはピッカーが描かれる前に届く）は、画面がピッカーでなくても「終わった」の証拠にしない: 閉じず、「閉じた質問の ID」にも入れず、送り直せる 503 を返す。時間が経っても閉じない（下の「画面の定期の確認」）（`InteractionMonitor` の `pickerSeen`。送る前の確認で合ったとき、復元（画面にピッカーがあることが条件）のとき、または下の「画面の定期の確認」でピッカーを読めたときに立つ） |
| 画面のピッカーの読み取りと指紋 | `pickerReader.ts` の `readQuestionPicker(画面)` が、画面の最後のキー案内（`splitAtKeyHint`）から上へたどり、案内より上で最後の「上の罫線＋チェックボックス印（`☐` など）の見出し行」から案内までの範囲だけを材料にして、`{ header, question, options: [{ number, label, description }], shape, fingerprint }` を返す。スクロールバックに残った前のピッカー、ユーザーの発言は材料にしない。範囲は、見出しの次の質問文（折り返した行のつなぎ方は表示のためだけ: 行は空白 1 つでつなぎ、右端まで届いた行で切れ目に広い文字（全角など）があるときは何もつながない。**元の文の空白は確定できないので、安全の判定には使わない**）と、最後の `1.` の行からの `N. label` の行（行頭が `❯ ` か空白 2 つ。番号が 1 から順に連続し、3 つ以上の字下げの行は直前の行の description。label の折り返しは字下げでは description と区別できず、description 側に出る＝表示だけの違い）。番号が飛ぶ・重なる、罫線が 3 本以上ある、見出しの印の行が 2 回以上ある、範囲より上に、完全なキー案内の行（`Enter to select` で始まり `Esc to cancel` で終わる行。折り返しは寄せて照合する。質問文の中に `Esc to cancel` という文字列があるだけでは案内と見なさない）が後ろに無い「罫線＋見出しの印の行」の組がある（質問文の中の罫線と見出しで、範囲の始まりを確定できない。完全な案内の行が後ろにある前のピッカーはスクロールバックとして読み飛ばす）、質問文の中に選択肢の行の形の行がある、見出し行・質問文・`1.` の行が無い、のいずれかなら「読み取れない」（null）。Claude Code が選択肢の後ろに足す項目（`Type something.`・`Chat about this`）は選択肢から外す。**指紋**は、上の罫線から案内の最後の行までの**生の行**（ANSI を除き、行末の空白を除いたもの。空白の位置・字下げ・空行・罫線の幅はそのまま）の SHA-256。**含めないのはカーソルの位置だけ**: 選択肢の行の `❯ ` を空白 2 つに直してからハッシュする（利用者が端末で矢印キーを押すと動く部分）。そのかわりカーソルのある行は別に記録し、足す項目の上なら `shape` を `cursor_on_added_item` にする。画面の幅が変わると罫線の幅が変わり指紋も変わる（読み直して出し直す）。実機の見本（`claude-2.1.263/blocked-ask-80x24.txt`・`-120x50.txt`）から読め、カーソル位置だけが違う画面の指紋は同じ、選択肢の文が 1 文字違う・数が違う・質問文が違う・幅が違うと指紋が違うことをテストで確かめている |
| 全部の質問にまとめて答える | 複数の質問・複数選択は、Claude Code 2.1.355 以降の画面でだけ、チャットからまとめて答えられる（表示では `answersAsSet: true`、送信は window-signal の `action: 'answer_set'`、`answers` は質問ごとの番号）。条件は `isAnswerSet`: `toolUseId` と内容がある、選択肢が 9 個まで、名前が（空白を除いて）重ならない、プレビューが無い、質問が複数なら全部に見出しがある。`answerSequence.ts` の `runAnswerSequence` が、最初の質問へ `←` で戻り、数字で答え（1 つだけ選ぶ質問は次へ進み、複数選択はチェックが切り替わる）、複数選択は `→` で次へ進み、最後の一覧で `1`（Submit answers）、1 問だけの複数選択は `Submit` で Enter を押す。カーソルが `Next` / `Submit` / 空の自由入力の行にあれば、先に `↑` で選択肢へ戻す。**どのキーも、直前に読んだ画面が期待した質問（見出し・質問文・選択肢を、空白を除いて内容と比べる）のときだけ送り**、効果が 5 秒以内に見えなければ止める。確定するキーは、一覧（複数選択はチェックした順に並び、カンマか `"` を含む名前は引用符で囲まれる）が選んだ答えと一致したときだけ。その間、質問は `holdForAnswer` が持ち（二重の回答は 409）、別の質問が開くか質問が終われば、次のキーを送らずに止める。止まったら質問は開いたままで、キーを送っていれば 409 `question_answer_incomplete`、送っていなければ 503 `question_screen_unreadable`。もう一度送ると最初の質問から入れ直す。確認からキーが届くまでの短い競合は残る |
| Claude Code 2.1.355 以降の画面 | 選択画面が「Ask」の枠に作り直されたため、前後の行（読み取りと指紋、答えられる形）と案内の文は**以前の版の形**の説明で、新しい形は `askPanel.ts`（枠の場所）と `askPanelReader.ts`（中身）が読む。見本は `claude-2.1.356/`。枠は、1 列目から始まる罫線、そのすぐ下の `Ask · 見出し`（質問が複数なら `Ask  見出し ✔   見出し   Submit`）、質問文（折り返すと各行に `│ `）、`N. label` の行、Claude Code が足す 1 項目 `Type something else`、案内（`↑/↓ to navigate · enter to select · esc to cancel`。カーソルの行と幅で中身が変わり、狭いと先頭が省かれる）。枠の中はすべて字下げされるので、質問文の中の罫線や見出しと取り違えない。`single_select` は、見出しが 1 つ、check box が無い、足す項目が最後にある、カーソルの印が選択肢の行に 1 つ、案内に `enter to select` がある、のすべてを満たすときだけ。指紋にはカーソルの印と案内を入れない |
| 答えられる形（画面の判定） | `shape` は画面だけから決める（ハブの内容は否認にだけ使う）。**`single_select`**: 見出し行が `☐ 見出し`（印が 1 つで矢印・Submit なし）、選択肢の行に check box（`[ ]` `☐` など）が無い、Claude Code が足す 2 項目（`Type something.` と `Chat about this`）が見本どおり**両方**ある。**`cursor_on_added_item`**: `single_select` の形で、カーソルが `Type something.` / `Chat about this` の行にある（答えさせない。上の「残る場合」）。`single_select` になるのは、カーソルの印（`❯ N.`）が**ちょうど 1 つあり、それが選択肢の行にある**ときだけ。印がどこにも無い・複数ある画面は `unrecognized`（数字がどこへ入るか分からないので答えさせない）。**`multiple_questions`**: 見出し行に `←` `→` か印が 2 つ以上（タブと Submit の形）、またはキー案内が `Tab/Arrow keys to navigate`（Claude Code 2.1.332 の本体で、質問が 2 つ以上のときだけ案内が `↑/↓ to navigate` からこの文に変わることを確認）。**`multi_select`**: 選択肢の label が check box で始まる。**`unrecognized`**: それ以外（回答済み・提出済みの見出し `☒` `✔`、足す項目が片方しか無い、など）。`single_select` 以外は答えさせず端末へ誘導する（check box の形は見本が無く推測の判定なので、見落としても「両方ある・見出しが ☐ 1 つ」を満たさなければ答えられない側に倒れる）。ハブの内容が複数の質問・複数選択・プレビューつき（`hasPreview`）・AskUserQuestion 以外と言っていれば、画面が単一選択に見えても答えさせない（否認のみ。内容が無い・ID が無いことは理由にならない）。ペインが分からない（`paneIndex` が null）ときも答えさせない |
| 合図の時刻 | フックは合図の発生時刻 `occurredAtMs`（そのホストの時計のミリ秒）を activity / interaction / question / session の各合図に付ける（bash は `date +%s%3N`、無ければ perl。どちらも取れなければ項目を付けない。Node 版は `Date.now()`）。フックは裏で送るので、質問より前に起きた UserPromptSubmit の合図が質問のあとに届くことがある。サーバーは、質問の open の `occurredAtMs` より**前**の進行の合図では閉じない（同じ時刻は閉じる）。比べるのは同じホストのフック同士で、ハブの時計とは比べない。時刻を送らない古いフックの合図・質問は従来どおり閉じる／閉じられる。同じ ID の合図は先の質問の時刻と `openedAt` を保つ。値が不正（整数でない・負）ならログを残し時刻なしとして扱う |
| 画面の定期の確認 | 質問を持っている窓（ID や内容の有無は問わない）は、会話の記録の読み取り（チャットのポーリング）のたびに、**窓ごとに 4 秒に 1 回まで**（`SCREEN_WATCH_INTERVAL_MS`）、画面を確かめる（`questionTranscriptSync.ts` の `watchQuestionScreen` → `WindowInputService.probeQuestionScreen` → `InteractionMonitor.applyScreenProbe`）。窓の各ペイン（最大 8 つ。質問の出たペインが分かっていればそれを先に）の前面コマンド・画面を読む。**質問のペインが分かっていてそこでピッカーを読めたら、そこで打ち切る**（残りのペインは読まない。`shown` の判定に要らないため）。`ended` / `gone` の判定には全ペインが要るので、そのときだけ全部読む。エージェントの種類は、窓に無ければ 1 回の確認で 1 度だけ決める（ペインごとには決めない）。結果は 5 値: `shown`（質問のペイン（分かっていなければどれか）に読めるピッカーがある。**読んだピッカーを、カードに出すもの・指紋の元として記録**し、`pickerSeen` を立てる）。`ended`（**窓のすべてのペインを調べ**、どれも前面が素のシェル）→ ピッカーを見ていなくても**閉じる**（エージェントが終わった）。`gone`（すべてのペインを調べ、どれも確かにピッカーでない画面。素のシェルだけではない）→ ピッカーを見たことがあれば閉じる。一度も見ていない質問は**閉じない**（時間では閉じない。まだ描かれていないだけかもしれない）。`unreadable`（ピッカーは出ているが読めない、または別のペインのものだけ）と `unknown`（画面を読めない・案内の下に別の行が続く・Claude と分からないペイン・ペインが 0 件・**調べていないペインがある**）→ **質問は閉じない**。ただしこの 2 つが `UNREADABLE_LOOKS_LIMIT`（3）回続くと、最後に読んだピッカーを捨て、カードは `screen_unreadable` の**端末への誘導の表示**にする（押せる見た目のまま 503 を返し続けない）。読めれば（`shown`）また答えられる状態に戻る。結果は、確認を始めたときの質問の**世代**（`PendingState.generation`。別の質問が開くたびに増え、同じ質問の合図では変わらない）と同じときだけ当てはめる。ID の無い質問は ID で見分けられないので、確認中に次の ID の無い質問が開いても、前の質問の `ended` / `gone` で閉じない（回答 API が画面を読み直した結果・ピッカーを見た印の更新も同じ）。確認で想定される失敗（mux・agent に届かない、コマンドの失敗）は `warn` に残してその回を `unknown` とし、会話のデータは返す（それ以外の例外は握りつぶさない）。agent サーバーの窓も、画面の取得は既存の mux ドライバ（`captureScreen`）を使うので同じ経路で動く。負荷は、質問を持つ窓 1 つあたり 4 秒に 1 回のペイン一覧 + 各ペインの前面コマンドと `capture-pane`（ペイン 1 つなら 2 回の呼び出し。窓に worker 種別が無いときはプロセス一覧とペインの pid が 1 回ずつ加わる）で、質問を持たない窓では何もしない。**窓どうしを並列にしない仕組みは無い**: 抑えているのは窓 ID ごとの 4 秒の間隔だけで、別の窓の確認や、同じ agent ホストの窓の確認は同時に走りうる（ポーリングの要求ごとに 1 窓だが、要求どうしは独立）。閉じた質問は「閉じた質問の ID」に入る |
| pending のクローズ | 期限（時計）でも、会話の記録の読み取り位置でも閉じない。①チャットからの回答（`claimPendingAnswer`）②**会話の記録に、その質問の ID の `tool_result` が現れた**（`getSessionTailState` が返す `askUserQuestions.answeredIds`。ポーリングの読み取りが `InteractionMonitor.closeQuestion` へつなぐ）。**記録に無いことは終わった証拠にしない**: 一覧は上限で打ち切られ（未回答 16 件・回答済みの ID 512 件。`askUserQuestions.truncated`）、`held: 'unknown'`（読み取りの範囲に呼び出しも結果も無い）もあり得るので、**別の質問だけが未回答として並んでいても、ハブが持つ ID の呼び出しが並びに無くても閉じない**（置き換えは、新しい ID の open シグナルが担う）。読み取りの際にハブが持つ ID を渡し（`getSessionTailState(sessionId, heldToolUseId)`。agent には `GET .../tail?held=<ID>`）、その ID の `held` が `answered` のときだけ閉じる。記録の読み取りは、**メインの会話の行だけ**（`isSidechain` のサブエージェントの行は除く。`tool_use` は assistant の行、`tool_result` は user の行）を見て、答えの行（`tool_result` の ID）は呼び出しの行が範囲の外でも使う。いずれも、読んだ記録が**その窓のいまの会話**（`WindowSessionResolver` が解決した会話）であるときだけ働く。確かめられない・違う会話なら状態を変えない。読み取りの位置（`nextOffset`）は管理用の行（`ai-title` / `mode` / `file-history-snapshot` など。ツールの実行中に 12〜32% の確率で入る）でも進むので使わない。記録の末尾 256KB に ID が見えない（まだ書かれていない、または窓より古い）ときは何もしない③同じペインのエージェントが先へ進んだ（UserPromptSubmit / Stop / SessionStart の activity フック → `releaseOnAgentProgress`。質問したペインだけが閉じ（ペイン不明の復元質問は窓のどのペインでも閉じる）、質問より前に起きた合図は閉じない（上の「合図の時刻」）。misao の SessionStart も、`AgentActivityMonitor` が保留する早期 return の経路を含め、ペインが解決できれば同じように閉じる）④`windows` 行の消滅（読み取り時に確認し、open シグナルのたびに消えた窓の状態を掃除するのでメモリが増え続けない）⑤同じ窓の、別の ID の質問の open シグナル（置き換え）⑥`cancel` シグナル（予約・呼び出し元なし）⑦エージェントのペインが素のシェルに戻った（kill・OOM・切断で Stop が来ないとき。`AgentActivityMonitor` が毎回の巡回で窓の前面コマンドを見て、`app/wiring.ts` が `InteractionMonitor.clearUnlessSignaledSince` へつなぐ。巡回が窓の一覧を取る**直前**のハブの時刻を観測の時刻として渡し、その後に開いた・念押しされた質問は新しいものとして閉じない。前面のコマンドが不明なペイン（Windows の misao）はシェルとはみなさない）⑧送る直前の確認で、一度はそのピッカーを見た質問について、画面が確かにピッカーでないと分かった（`closeIfPickerSeen`。待つ間に別の質問へ替わっていれば閉じない）⑨画面の定期の確認（上の行）で、画面が確かにピッカーでないと分かった（`applyScreenProbe`）。閉じた質問の ID は直近 64 件ぶん覚え、記録がまだ未回答と示していても拾い直さない。状態はメモリのみで永続化しない |
| 記録からの復元 | ハブが再起動した・合図を取りこぼした・ID の無い合図だけが届いた、で ID のある pending が無いとき、会話の記録の末尾（256KB。生の行を読む）の、`tool_result` の無いメインの会話の AskUserQuestion の `tool_use`（実行の順の一覧。放棄された呼び出しも含みうる）が、**打ち切られていない一覧でちょうど 1 つ**で、**窓のペインのちょうど 1 つが読めるピッカーを出している**ときだけ、その ID を画面のピッカーに結びつけて拾い上げる（`questionTranscriptSync.ts`、`WindowInputService.findPickerScreen(windowId)`）。呼び出しの入力は画面と**比べない**: ID は質問の追跡（答えの行で閉じる）にだけ使い、答えられるかは画面で決まる（入力が AskUserQuestion の形でなければ、内容なしで画面だけから作る）。未回答が 2 つ以上（放棄された呼び出し・1 つのメッセージで続けて呼ばれた質問）・一覧が打ち切られている・画面にピッカーが無い（放棄された質問）・2 つ以上のペインがピッカーを出している、のどれかなら拾わない（どれの ID か、どのペインか分からない）。**どのペインかは記録から分からない**ので、窓のペインが 1 つのときだけそのペインとして答えられる。復元で得たペイン（複数ペインなら null）を使い、ID の無い合図が名指したペインは引き継がない（それは別の質問のペインかもしれない）。複数ペインの窓は、表示と端末への誘導だけ（`pane_unknown`）。ID のある合図が後から届けばペインが入って答えられるようになる。窓あたり 10 秒に 1 回までしか試さない。古いエージェント（`unanswered` を返さず `answeredIds` だけを返す。以前の `open` 形も同じ）は、`answeredIds` を質問を閉じる判定にだけ使い（復元は、一覧が無いのでしない）、新しい形の不正な応答は使わず `console.warn` に残す。Codex では何もしない |
| 兄弟ウィンドウ行 | 同一 tmux ターゲットを指す `windows` 行は複数あり得る（プロジェクト所有行とタスク所有行）。1つのシグナルは一致した全行の pending を開き、クローズも全行を対称に閉じる |
| 内容の優先 | ID を持つ質問は、ID の無い合図（内容なしでも、内容つきでも）に上書きされない（回答可能なカードがバナーや答えられない質問へ退化しない）。ID の無い質問どうしでは、同じペインの内容なしの念押しは先の質問の内容と `openedAt` を保つ |
| 内容を運べないとき | 黙って捨てない。フックは理由を `contentDropped`（`too_large`: 262144 文字超 / `invalid_shape`: AskUserQuestion の形でない / `no_node`: POSIX フックの環境に node が無い）で送り、ハブは webhook の境界（`interactionContent.ts` の Zod スキーマ）で 4 問・各質問の選択肢 24 個・文字数の上限（`ASK_USER_QUESTION_MAX_QUESTIONS` ほか）を検証して、超過は `too_large`・形の不正は `invalid_shape` として `warn` を残す。いずれもシグナル自体は受理し、チャットは理由つきのバナーにする |
| 落とした合図の記録 | open シグナルがどの窓にも結び付かないとき（misao のペインを登録された窓が持たない、tmux の座標に一致する agent 窓が無い）、ハブは `warn`（サーバー名・窓の手がかり。トークンは出さない）を残し、応答は `{ ok: true, recorded: false, reason: 'window_not_found' }`（フックは応答を読まないので動きは変わらない）。記録できたときは `recorded: true` |
| 古いフックとの互換 | フックの更新はハーネスの入れ直しまで利用者の環境に入らない。古い `azito-question.sh`（PermissionRequest 登録・ID なし）・Notification フックの合図は、そのまま受理して従来どおり動く。**ID が無くても、画面のピッカーを読めてペインが分かれば、チャットから答えられる**（回答は ID なしで、画面の指紋で送り先が決まる）。ペインが分からない（記録から復元して複数ペイン）ときは答えない。入れ直すと PreToolUse 登録に移り、ID つきで合図が届くので、記録の答えの行で確実に閉じられる。入れ直しのあと PermissionRequest の古い登録は取り除かれる。ID なしの合図が ID つきの質問を壊すことは無い（上の「内容の優先」） |
| declined | API のアクションではない。Esc による拒否（`User rejected tool use`）や CLI の自由入力による決着をトランスクリプトから導出して表示する。ターミナル側での操作が正典 |
| 回答0件の扱い | 採用できた文字列回答が0件（`answers` が空、または値がすべて非文字列）の `tool_result` は `answered` として扱わない。UI が ✓ も declined 注記も出せないため、interaction 化せず生の tool 行として表示する |

### 関連 API

| 用途 | エンドポイント |
|---|---|
| hook → サーバーのシグナル（質問文つき） | `POST /api/webhooks/agent-interaction`（Bearer は `AZITO_WEBHOOK_TOKEN`） |
| 質問の取得（ポーリング） | `GET /api/transcripts/:agent/:id?offset=&windowId=` → `{ ..., pendingInteraction, pendingQuestion?: { questions, screen?: { header, question, options: [{ number, label, description }], fingerprint }, openedAt, toolUseId?, answerable, terminalOnlyReason? }, pendingContentIssue? }` |
| 回答の送信 | `POST /api/transcripts/window-signal` body `{ windowId, paneId, action: 'answer', key: '1'..'9', fingerprint, toolUseId? }`（`fingerprint` は必須の 64 桁の小文字 16 進。`toolUseId` は質問が ID を持つときだけ） |
| 拒否（declined） | 専用エンドポイントは無い（ターミナル側で操作し、トランスクリプト経由で反映される） |

`window-signal` の検証は 400（`Invalid windowId` / `Invalid paneId` / `Invalid action` / `Invalid key` /
`Invalid toolUseId` / `Invalid fingerprint` / `option_out_of_range`）、404（`Window not found` / `Pane not found`）、409（`question_not_current` / `question_screen_gone` / `question_screen_changed`（読み直した `pendingQuestion` を添える））、503（`question_screen_unreadable`）を返します。

## 11. サーバータイプ別の対応範囲

サーバータイプは `local` と `agent` の2種です（`ssh` はレガシー扱いで、migration 058 が
既存行を `ssh_disabled` へ書き換えます）。

| 機能 | local | agent（リモート） | 根拠 |
|---|---|---|---|
| Tier 0 supervisor | 対応 | 対応 | `shouldSupervise()` はサーバータイプを見ない（`windowType === 'agent'` のみで判定）。シグナルは supervisor プロセスから HTTP で届く |
| Tier 1 hooks | 対応 | 対応 | hook スクリプトがハブへ curl するだけで、サーバータイプのゲートは無い |
| Tier 2 ペイン分類 | 対応 | 対応 | `TmuxClient.listSessions` / `capturePane` がトランスポートを抽象化 |
| Tier 3 活動量 | 対応 | 対応 | 同上 |
| Tier 4 プローブ | 対応 | **非対応** | ローカルの `ps` と `~/.claude/projects` 等のセッション JSONL 直読みが必要。`WindowActivityStatusService` はローカルサーバーのウィンドウのみに絞り、`WindowSessionResolver.getActivityStatus()` は非ローカルで offline を返す |
| セッション解決 | 対応 | **非対応** | 非ローカルは解決ラダーごとスキップし `reason: 'unsupported_server'` を返す |
| トランスクリプト表示 | 対応 | **非対応** | トランスクリプトはローカルの `~/.claude/projects` 配下のみを走査するため、対応する tmux ペインも常にローカル |
| チャットの質問カード・回答 | 対応 | **実質非対応** | 経路自体にサーバータイプのゲートは無い（hook は任意のハブへ curl し、ペイン解決も `TmuxClient` 経由でリモートに届く）。ただしカード表示のゲートがセッション末尾状態を要求し、その読み取りがローカル限定のため、実質的にローカルサーバーでのみ成立する |

つまり**稼働検知そのものはリモート（agent 型）でも Tier 0〜3 で機能し**、Tier 4 と
チャット系（トランスクリプト表示・質問カード・チャット回答）はローカル限定です。
リモートの agent 型サーバーでは、supervisor（Tier 0）と hook（Tier 1）の配線が稼働検知の
精度をそのまま決めます。

> `WindowSessionResolver` のコメントにある「tier1 / tier2 / tier3」は*セッション解決*の優先順位
> （ウィンドウ紐付け / タスク紐付け / cwd 照合）を指し、本ドキュメントの稼働検知 Tier とは
> 別の番号体系です。

## 12. E2E カバレッジ

`npm run e2e`（完全隔離ハーネス・LLM 非依存の fake エージェント・実 UI 経由アサーション）が
以下を恒久的に固定します。

| シナリオ | 守っている性質 |
|---|---|
| Tier 0 リアルタイム | working タイトル → 3秒以内に稼働化、idle で消灯＋`completed` 完了行 |
| AskUserQuestion 待機 | 応答待ち画面は blocked として稼働し続け完了行を作らない → 解消で `completed` 完了行（blocked 精緻化） |
| 上位 idle の非上書き | 完了後にトランスクリプトを新鮮に保っても再点灯しない（ラダー保証） |
| リスポーン非点灯 | housekeeping のみのセッションでは稼働も完了も出ない |
| 中断非完了 | 中断マーカー終端では完了行が生成されない（reason=`interrupted`） |
| 削除プルーン | ウィンドウ削除で完了行が即時消える（reason=`deleted`） |
| チャット回答 | チャットの選択肢タップで AskUserQuestion に回答できる |
| スモーク | ログイン → プロジェクト作成 → ウィンドウ登録 → 一覧表示の基本導線 |

対応するスペック: `e2e/specs/activity.spec.ts`、`e2e/specs/question-answer.spec.ts`、
`e2e/specs/smoke.spec.ts`。misao 窓（§13）は `e2e/specs/misao.spec.ts`（一時ソケットの自前デーモンを使用）が
`pane.state` 由来の稼働行と、プロセス終了による完了行を検証する。

## 13. misao 窓

`mux_ref.kind` が `misao` の窓（local サーバー、および misao を持つ agent サーバー。それぞれ自分のデーモン接続と自分の `MisaoActivityBridge` を持つ）は、tmux ではなく misao デーモンが担う。
tmux のサーバーでは以下は何も生成されず、これまでの tmux の挙動は変わらない。

- **supervisor なし。** `shouldSupervise(serverType, windowType, muxKind)` は misao 窓で false になり、
  `tui-supervisor` は起動しない。`azs` も `$MISAO_PANE_ID` があって `$TMUX_PANE` が無いペインでは
  直接 exec する。Tier 0 の役はデーモンが担う。
- **Tier 0 mux。** `MisaoPaneStateEvents` がデーモンの `pane.state` イベントを購読し、
  `MisaoActivityBridge` が `AgentActivityMonitor.recordMuxSignal()` へ流す。写像は `working` → 稼働、
  `blocked` → blocked、`idle` → idle、`exited` → `done`（`completed` で停止し、以後は下位 Tier へ明け渡す）、
  それ以外 → `unknown`（下位 Tier が判定）。ペイン→窓の解決は `PaneHandleResolver`（pane id →
  `pane.info` → mux ref → `windows.mux_ref`）で、採用するのは窓の**第1ペインだけ**（横に分割した
  シェルペインがエージェントの状態を上書きしない）。窓の行が後から登録されるペインは
  `sessions:updated` で再解決する（最大60秒）。gap と再接続のたびに `pane.list`（`agentState` /
  `decidedBy`）で全ペインを再同期し、接続が切れている間は misao 由来のキーを `unknown` にする。
  `decidedBy: bytes` 由来の working は、第1ペインの前面コマンドが既知のシェルなら Tier 0 から除外する
  （コマンドが不明な場合や title / profile 由来の判定は従来どおり）。codex の空タイトルは `unknown` として後段へ進む
  （tmux では通常ホスト名が非空タイトルとして入り、idle と判定される）。
  窓が一覧にない tick（一覧の取得失敗を含む）では bytes 由来の working を除外しない。
  空タイトルから後段に進む場合、misao 窓の診断の `decidedBy`（稼働検知診断）は `tier3_heuristic` などになり、停止 reason は `unknown` になることがある（tmux では `completed`）。
- **blocked 補正。** misao 0.3.0 以降（Rust 版）のコアは、同梱の claude / codex プロファイルによる判定で `pane.state` に
  `blocked` も出す（上の写像のとおり、そのまま blocked になる）。ただし working / idle の行が応答待ちを隠していることがあり、
  更新前の 0.2.0（Node 版）のデーモンは `blocked` を出さないため、misao 窓では Tier 0 idle の精緻化（§1）と同じ画面確認を、
  tmux 座標ではなく窓の mux ref と `driver.captureScreen`（第1ペイン）で行う。**タイトルの前置確認は
  しない。** `tier0_mux` の working 行で画面が応答待ちなら blocked になり（`decidedBy` は
  `tier0_mux` のまま、`refinedBy: tier2_title`）、`tier0_mux` の idle 行も既存の idle 精緻化で同様に
  blocked となって完了を出さない。向きは一方向のみで、画面を読めないときは直前の状態を保持する
  （`heldStatusOnUnknown`）。`mux_ref` を持たない misao 窓は tmux ターゲットから推測せず、画面確認は
  `unknown` になる。
- **Stop hook による完了。** misao の `idle` 単体は完了の証拠にしない。ただし Claude の Stop hook が届いていれば
  完了とする: 窓の最新の hook が `stop` で、その時刻が直近の `working` 報告より後のとき、`tier0_mux` の
  idle 行は `completed` で停止し、`refinedBy: tier1_hook_stop` が付く（`decidedBy` は `tier0_mux` のまま）。
  hook の `start` 以降に idle になっても Stop が来ていなければ、Stop の後に再び working になっていれば、
  完了にならない通常の idle。blocked の画面補正が優先で、blocked なら完了は出ない。misao は Claude の窓ではタイトルが
  スピナーから `✳` に変わった瞬間に idle を出す一方、Stop hook は切り離した curl で届くため、idle が Stop より
  先に届くことがよくある。そこで窓の最新の hook がまだ `start`（Stop 未着）のときは、idle を受けてから短い猶予
  （`MISAO_STOP_HOOK_GRACE_MS`、4 秒）だけキーを稼働のまま保留して何も announce せず、猶予内に Stop が来れば
  （blocked 確認の後）`completed` を 1 回だけ announce、猶予切れなら通常の idle として announce する（その後の
  Stop は完了へ書き換えない）。hook が無い、または既に Stop 済みなら保留せず即時。misao の hook は窓の**第1ペインのもの
  だけ**を記録する（`misaoPaneId` 経路。分割ペインの Claude の start / Stop は無視。tmux の経路は従来どおり）。保留中も画面確認は行う。tick 実行中に届いた hook は、その tick の後に
  もう一度評価される。hook の無いエージェント（codex 等）は
  従来どおり `exited` だけが完了。
- **hook。** `$TMUX_PANE` が無く `$MISAO_PANE_ID`（`p_` + ULID 26文字）がある場合、3つの hook は
  tmux のフィールドの代わりに `misaoPaneId` を送る。ハブは `PaneHandleResolver` で窓を解決し、
  Tier 1 の hook 状態の記録・保留中質問の記録をその窓に対して行う。解決できないペイン（デーモンに
  届かない場合を含む）は 200 で何も記録せず、形式不正の ID は 400。フラグオフでは `misaoPaneId` は
  無視され、tmux のフィールドが必須のまま。
- **診断。** `GET /api/debug/activity` の行に `mux: { status, decidedBy?, at }` が載り、パネルでは
  `tier0 misao` と表示される。

## 14. サブエージェントの会話

Claude Code のチャットでは、窓の現在の親セッションに属するサブエージェントの一覧から会話を選べます。
子の会話は読み取り専用です。指示を送るには「親の会話」に戻ってください。選択は画面内だけで保持され、
画面を離れた後には復元されません。メタデータから状態を判定できない場合は「不明」と表示します。

ハーネスの `SubagentStart` / `SubagentStop` フックは、認証付き通知で一覧の再取得を促します。
状態は通知ではなく会話ファイルとメタデータに基づきます。フックが未導入でも定期的に再取得されますが、
ファイルへの反映が遅れる場合があります。エージェントサーバーでは、この機能に未対応の旧 agent は
`agent_outdated` と表示されるため、agent を更新してください。

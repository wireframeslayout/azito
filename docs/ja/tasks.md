# タスク管理ガイド

## タスクとは

タスクは、Unit（オペレーションを実行するチーム）に割り当てる作業の単位です。タスクにはタイトル・説明・優先度などの情報を持ち、Unit の UnitType（フェーズ定義）と実行ランタイム（ワーカー種別・モデル）に従って自律的に実行されます。実行に使う Sidekick（タグ付きスキルパッケージ）はフェーズごとに Unit の `phase_config` で決まります。

AZITO が新たに起動する Claude Code では、入力欄の候補表示を無効にします。外部またはこの版より前に起動した窓には候補が残ることがあり、候補と下書きを区別できない場合はタスクの送信を止めます。端末で入力欄を確認し、内容を送るか消してから再開してください。

## スレッド API

新しいスレッド画面向けに、`/api/threads` がスレッドと会話の一覧・詳細、作成、名前変更、アーカイブ・復元、サブスレッド作成、会話追加を提供します。一覧は `projectId` / `parentId`（`none` は未設定）、`archived`、`limit`、`offset` で絞り込めます。全ルートはoperator専用で、read-only端末やタスク・会話の鍵からは呼び出せません。更新は `/ws?mode=events` の `thread:updated` で通知されます。

チャットや会話用に作ったスレッドはタスクと同じ行を使いますが、実行が始まるまでは `GET /api/tasks` と `GET /api/tasks/:id` には表示されません。`GET /api/threads` には表示されます。

## タスクの作成

### ワークスペースから作成

1. ワークスペースのアクティビティバーで **Tasks** モードを選択
2. Tasks サイドバーの **+** ボタン、またはすべてのタスク画面のタスク一覧タブにある **+ 新規タスク** ボタンをクリックすると、タスク作成用の専用フォームが Workspace のタブとして開く
3. 以下の項目を入力する

| 項目 | 説明 |
|---|---|
| Title | タスクのタイトル |
| Description | タスクの詳細な説明 |
| Project | 紐づけるプロジェクト |
| Assign to Unit | 実行する Unit（ワークフロー定義＋実行ランタイム）。プロジェクトの既定 Unit が事前選択される |
| Server Environment | 実行サーバーの上書き（プロジェクトに複数サーバーが紐づく場合に選択） |
| Priority | 優先度（数値、デフォルト: 0） |
| Plan Approval | 計画承認を必須にする（チェックボックス） |
| Self-Review Max | self-review の最大試行回数（0〜3）。Unit の既定値を上書き |
| Base Branch | 作業ブランチの分岐元（省略時はリポジトリのデフォルト） |
| Target Branch | push / PR 作成時のターゲットブランチ |
| Issue Link | GitHub / GitLab のイシューをフォームから直接リンク（任意） |
| Skip PR | PR作成をスキップする（pushing時にコミット+プッシュのみ） |
| Branch | 作業ブランチ名（Skip PR 有効時に指定可能。既存ブランチがあればチェックアウト） |
| Working Directory | 作業ディレクトリ（プロジェクトのデフォルトを上書きする場合に指定） |
| tmux Window | tmux ウィンドウ名の指定（任意） |
| Subagent Override | レビュー/実装のサブエージェント設定を Unit の既定から上書き（provider/model） |

サブエージェントのモデル（Subagent Override）には、一覧にない有効なモデル ID も「その他（ID を入力）」から指定できます。実際に使えるかは CLI のバージョンやアカウントの利用権限に依存します。

4. **Create** ボタンをクリック

> タスク作成/編集はモーダルではなく専用フォーム画面（タブ）で行います。キャンセル時は元のタスク一覧／詳細へ戻ります。

### GitHub / GitLab イシューからの作成

イシューからタスクをインポートすることもできます。詳細は [GitHub/GitLab 連携ガイド](./github-integration.md) を参照してください。

## ステータス一覧

タスクは以下のステータスを持ちます。

| ステータス | 説明 |
|---|---|
| `open` | 作成済み・未着手 |
| `pending_approval` | 実行の承認待ち |
| `running` | フェーズ実行中 |
| `phase_review` | フェーズ成果物のユーザー承認待ち（例: 計画承認） |
| `waiting_input` | エージェントが質問中・ユーザー回答待ち |
| `review` | 全フェーズ完了・最終レビュー待ち |
| `in_progress` | 実行中（follow-up 実行） |
| `done` | 完了 |
| `failed` | 失敗 |
| `archived` | アーカイブ済み（終端状態。tmux ウィンドウ等のリソースは解放済み） |

## 実行フロー

### UnitType 駆動フェーズループ

フェーズの順序は Unit の UnitType（TOML）で定義されます。デフォルトの `devops` タイプでは
planning → implementing → reviewing → testing → pushing の順に実行します。

```
open
  │
  ▼
running (phase N) ─────────────────────┐
  │                                    │
  ├─ planApproval → phase_review       │
  │                   │ approve        │
  │                   ▼                │
  │               running (phase N+1)  │
  │                                    │
  ├─ questions → waiting_input         │
  │                │ answer            │
  │                └───────────────────┘
  │
  ▼ (全フェーズ完了)
review → done  (または failed — 各フェーズから遷移可能)
```

### Claude Code の確認ダイアログ（Bypass Permissions mode）

Claude のワーカーは `claude --dangerously-skip-permissions` で起動します。新しいホストで初めて起動すると「Bypass Permissions mode」の確認ダイアログが出て、タスクがそこで止まってしまいます。そのため AZITO は、Claude のワーカーを起動する前（実行・フォローアップ・復元・respawn・セッション復旧のいずれも）に、そのサーバー（ホスト）の Claude Code の設定へ自動で受け入れを書き込みます。

- 書き込み先は `~/.claude/settings.json` の `skipDangerousModePermissionPrompt: true` です（Claude Code 2.0.x 向けに、すでにある `~/.claude.json` へ `bypassPermissionsModeAccepted: true` も書きます）。ほかのキーは保ち、JSON が壊れているファイルは書き換えずに実行ログへ理由を残します。Linux / macOS / Windows で共通です。
- これはホストの Claude Code 全体の設定です。**そのホストで人が手で `claude --dangerously-skip-permissions` を起動したときも、警告が出なくなります。** local サーバーではハブを動かしている人自身の設定です。
- それでもダイアログが出た場合、タスクは待ち続けず `bypass_permissions_dialog` として失敗します。手動で追加するウィンドウ（Add Window）は、人が画面を見ながら受け入れられるため、この自動の書き込みの対象外です。

### Codex の常駐プロセスを使わない起動

Codex 0.164.0 からは、`codex` が `CODEX_HOME` ごとに 1 つの常駐プロセスを立て、どのウィンドウの会話もその中で、常駐を立てたウィンドウの環境変数で動きます。AZITO は、起動・再開する Codex（ウィンドウの追加と起動し直し、タスクの実行・続き・復元）のうち、`codex --no-daemon --help` が成功するとき（その指定を受け付けるとき）だけ `--no-daemon` を付けます。別名やラッパーが引数の前にすでに付けているときは足しません（関数で付けるときは、`"$@"` の前に書いてください）。古い版や分からないときは、引数を変えずに起動します。常駐プロセスは止めず、設定ファイルも変えません。

- Linux / macOS: ペインに打ち込む行の `$(codex --no-daemon --help …)` が、起動の直前にそのシェルで確かめます。このため、POSIX の `$(…)` を解釈できるシェル（sh、bash、zsh、fish 3.4 以降）が必要です。この確認には時間制限がありません。
- Windows: ハブまたはエージェントが、`PATH` の `codex` を確かめ、対応していればそのフルパスを起動します。パスに `% ^ & | < > " ! ( )` があると確かめず、そのまま起動します。
- 対象は、会話を始める・再開する起動だけです。`exec` や `login` などのサブコマンド、`--remote` を付けた起動、`--no-daemon` がすでにある起動には足しません。"二重引用符" や `$`、`;` などシェルが解釈する文字を含む行（語に分けられない行）にも足しません。
- 対象は、先頭の語が `codex` の起動だけです。`CODEX_HOME=x codex` のように前に代入を書いた行、手で打った `codex` には付けません。

## 実行（run）

タスクを実行するたびに、実行の記録が 1 つできます。状態・工程・worktree・計画・PR・承認などは実行が持ち、タスクの画面と `GET /api/tasks` は、いちばん新しい実行の内容を出します。

- 新しい実行になるのは、もう一度「実行」したときです。追記・回答・計画の承認・復旧・ウィンドウの起こし直し・アーカイブからの復帰は、今の実行の続きです。
- 新しい実行は、前の実行の計画・要約・PR などを引き継いで始まります（質問と工程は空になります）。動作中のまま置き換わった実行は、`failed`（`superseded`）で終わります。
- 起動の前に承認待ちになり、始まらないまま前の実行の続きに移った実行は、承認や記録が残っていれば `withdrawn` として閉じて残します（タスクの表示と一覧には出ません）。
- 前の実行からあとで届いた状態の書き込みは、反映しません。
- 実行ごとに、起動に使った内容（指示・設定・場所）の写しを残します。承認はその写しに対して行い、承認待ちの間に元が変わると、承認し直しになります。
- `GET /api/tasks/:id/runs` で、始まった実行の一覧を読めます（タスクの鍵は自分のタスクだけ）。画面はまだありません。
- v0.13 以前のタスクは、実行の跡があれば 1 つの実行（`migrated`）になります。過去の記録は、どの回のものか分からないため、すべてその実行に付きます。

## Worktree ベース実行

タスクの実行時に Git worktree を自動的に作成し、独立したブランチで作業を行います。

### 仕組み

1. タスク実行開始時に、プロジェクトのリポジトリに対して `git worktree add` を実行
2. ブランチ名: ユーザー指定がある場合はそのブランチ名、なければ `task/{id}-{slug}`（例: `task/42-add-login-page`）
3. worktree パスは `<workingDir>/.worktrees/task-<id>` に作成され、タスクの `worktree_path` フィールドに記録（`TaskCleanupService` の正規表現ガードで保護されている）
4. ワーカーはこの worktree ディレクトリ内で作業を行う

### メリット

- **正確な差分表示** -- メインブランチとの差分を正確に表示可能
- **分離実行** -- 他のタスクやメインブランチの作業に影響しない
- **並列実行との相性** -- 各タスクが独立した worktree で動作するため、並列実行時の競合を回避

### Worktree 作成失敗時の動作

worktree の作成に失敗した場合、タスクは `failed` ステータスに設定され、作成済みの tmux ウィンドウはクリーンアップされます。元のディレクトリで作業を続行するフォールバックは行いません（fail-fast）。

### 関連フィールド

| フィールド | 説明 |
|---|---|
| `worktree_path` | worktree のファイルシステムパス |
| `worktree_branch` | worktree のブランチ名 |
| `base_branch` | 分岐元のブランチ名（タスク作成時に指定可能） |
| `target_branch` | push / PR 作成時のターゲットブランチ（タスク作成時に指定可能） |
| `summary` | タスク完了時の実行サマリ（JSON形式） |
| `agent_session_id` | エージェントのセッションID（セッション復帰用） |
| `skip_pr` | PR作成スキップフラグ |
| `branch` | ユーザー指定の作業ブランチ名 |
| `working_directory` | タスク固有の作業ディレクトリ（プロジェクトサーバーのデフォルトを上書き） |

## プラン承認

`planApproval: true` が設定されたフェーズ（devops UnitType では planning）が完了すると、タスクは `phase_review` ステータスに遷移します。

### 承認フロー

1. ワーカーが実行計画を策定し、ログに出力
2. タスクが `phase_review` に遷移
3. タスク詳細画面に「却下」「再計画」「承認」の3つのボタンが表示
4. **承認**（Approve） -- 計画を承認し、次のフェーズに進む
5. **再計画**（Re-Plan） -- コメントを添えて同フェーズを再実行する
6. **却下**（Reject） -- 計画を却下してタスクを差し戻す

## 構造化質問 (QUESTIONS_JSON)

エージェントが実行中に確認が必要な事項がある場合、`QUESTIONS_JSON` マーカーで構造化された質問を出力します。

### 質問の形式

```json
AZITO_QUESTIONS_<taskId>_<nonce>: [
  {"text": "カンバンの列構成は？", "type": "select", "options": ["5列", "全個別"]},
  {"text": "追加の要望があれば", "type": "text"}
]
```

- `select`: 選択肢から1つを選ぶ形式
- `text`: 自由入力形式

### 回答フロー

1. エージェントが `QUESTIONS_JSON` を出力すると、タスクが `waiting_input` ステータスに遷移
2. タスク詳細画面に質問UIが表示される（セレクトボックス/テキスト入力）
3. ユーザーが回答を入力し「Submit Answers」をクリック
4. 回答がエージェントに送信され、タスク実行が再開
5. エージェントが追加の質問を出した場合、再度 `waiting_input` に遷移（ループ）

### 一意マーカー

フェーズごとに動的に生成されるマーカー（`AZITO_DONE_<taskId>_<nonce>`, `AZITO_QUESTIONS_<taskId>_<nonce>`）を使用し、プロンプトテンプレート内のマーカーとエージェントの実際の出力を確実に区別します。

## フォローアップ指示

実行中または一時停止中のタスクに対して、追加の指示（フォローアップ）を送信できます。

### 操作方法

1. タスク詳細画面の下部にあるコメント入力エリアにメッセージを入力
2. 必要に応じて**フェーズプロンプトチップ**を選択（Phase Prompt を添付）
3. 「Send」ボタンをクリック

フェーズプロンプトチップを使用すると、定義済みのフェーズプロンプト（例: 「テストを実行してください」「レビューしてください」等）をワンクリックで添付できます。フェーズのプロンプトは Sidekick パッケージ（`/api/sidekicks`）として管理されます。

## セッション再開と自動復旧

タスクの実行中にサーバーの再起動やエラーが発生した場合、以下の方法でタスクを再開できます。

### ワーカーの `--resume` による再開

ワーカー（Claude Code）のセッションID（`agent_session_id`）を使い、`claude --resume <session-id>` でセッションを再開します。これにより、LLM の会話コンテキストを保持したまま中断箇所から実行を継続できます。

### 起動時の自動復旧（RecoverStuckTasksUseCase）

サーバー起動時に `RecoverStuckTasksUseCase` が非終端タスク（`running` / `in_progress`）を自動検出し、復旧を試みます。

1. ペイン生存確認 — tmux ペインがまだ存在するかを確認
2. done-marker 検査 — シグナルファイル（`/tmp/azito-pipe-<taskId>-sig-*.log`）で完了済みかを判定
3. 完了済みなら次のフェーズへ前進、未完了なら現フェーズを再実行（resume）

同時 resume は最大3件に制限され、サーバー起動をブロックしません（fire-and-forget）。

## 停滞検知とリトライ

タスクの実行中にワーカーの出力が変化しない場合、3段階で停滞を検知します。

### 検知条件（3段階）

1. **30秒アクティビティ監視** — ワーカー出力の変化を30秒間隔で監視（`ACTIVITY_THRESHOLD_SEC = 30`）
2. **2分アイドル → LLM分類** — 出力が2分間変化しない場合、LLM（PaneClassifier）でフォールバック判定を実施（`IDLE_TIMEOUT = 120_000`）
3. **最大5分（延長あり）** — 5分間完全に無応答の場合に停滞と判定（`MAX_IDLE = 300_000`）。フェーズ全体の最大実行時間は30分（延長で60分）

### ランタイム定期検知

5分間隔で、`running` / `in_progress` のタスクが実行ランに登録されているかを確認します。
登録がなく、かつ `updatedAt` から5分を超えて経過した孤立タスクは、自動的に `failed` に遷移します。
復旧は `POST /api/units/:id/follow-up` で人が行います。

### Request timed out 復旧手順

Claude Code ワーカーが API エラー（`Request timed out` 等）で停止した場合の流れです。

1. 稼働検知が API エラー停止を検出し、「API エラーで停止しました」通知を出す（[稼働検知](activity-detection.md) の `api_error`）
2. タスク実行中（WorkerWaiter 管理下）であれば、`MAX_IDLE`（5分）以内に `stopped` → `failed` へ自動遷移する
3. 実行ランが孤立した場合は、ランタイム定期検知が5分間隔で `failed` に遷移させる
4. `follow-up` で再開できる。API 障害が継続している場合は、時間を置いてから再開する

### UI 表示

タスクログ画面（TaskLogView）にて、タスクログ接続が stale（長時間更新なし）になると警告バーが表示されます。経過時間の表示とともに **Retry** ボタンが表示され、クリックすると接続を再確立します。

### リトライ

Retry ボタンをクリックすると、タスクログの WebSocket 接続を再確立し、最新の実行状態を取得します。

## タスクのアーカイブと復帰

使い終わったタスクを削除せずにアーカイブし、必要になったら作業環境ごと復帰できます。

### アーカイブ

タスク詳細のメニューから **Archive** を選択すると、実行中であれば停止したうえで tmux ウィンドウ・window レコードなどのリソースをクリーンアップし、ステータスが `archived` になります。実行ログやタスク情報は保持されます。

### 復帰（Restore）

アーカイブ済みタスクのメニューから **Restore** を選択すると、worktree と tmux ウィンドウを再作成してステータスを `open` に戻します（既存の作業ブランチがあればそのままチェックアウト。失敗時はロールバック）。

- グローバルタスク一覧にはアーカイブ済みタスクのフィルターがあります
- アーカイブ済みタスクではステータスドロップダウンによる手動変更は無効化されます

## タスク詳細のタブ構成

タスク詳細画面には以下のタブが表示されます。

| タブ | 内容 |
|---|---|
| Description | タスクの説明・詳細情報 |
| Unit | 割り当てられた Unit の設定情報 |
| Git | Git 情報（ブランチ・worktree 状態） |
| Summary | タスク完了時の実行サマリ |
| Commits | worktree のコミット履歴（base branch からの差分） |
| Diff | base branch との差分表示 |

### コミット履歴

**Commits** タブでは worktree のコミット履歴を確認できます。

- base branch からの差分コミット一覧（`base..HEAD`）を表示
- コミットを選択すると、そのコミット単体の diff を表示

## タスク削除とリソースクリーンアップ

タスクを削除すると、関連するリソースが自動的にクリーンアップされます。

- **tmux ウィンドウ** -- タスクに紐づく tmux ウィンドウを終了
- **Git worktree** -- タスク用に作成された worktree を削除
- **一時ファイル** -- pipe-pane の出力ファイルやシグナルファイルを削除（**Local サーバーのみ**）

## セッション復帰

タスク実行中にエージェントのペイン（tmux ウィンドウ）が消失した場合、セッション復帰機能で作業を再開できます。

### 仕組み

- TaskPanel が30秒間隔でペインの生存を確認（`paneAlive` フラグ）
- ペインが消失すると、ステータス表示が「lost」に変わり、復帰ボタンが表示される
- 復帰ボタンをクリックすると、保存されたセッションID（`agent_session_id`）を使用してエージェントを再起動（`claude --resume <session-id>`）

### Claude Code の daemon（background）が会話を保持しているとき（#639）

Claude Code（2.1.31x 以降）は、更新の再起動などで会話を daemon の下に移すことがあります。daemon の下の会話は窓を閉じても止まらず、`claude --resume <id>` は「That session is running in the background」と断られて窓がシェルに戻ります。そこでスリープからの復帰（respawn / legacy 復帰）や follow-up の worker 再起動では、起動の前に `claude agents --json` で daemon がその会話を保持しているかを確かめます。

- 保持している場合（`kind: "background"` のエントリがその session id で見つかる）は `claude attach <id>` で daemon の client として開きます（`--resume` は打ちません）。attach は session id を変えないため、記録された id はそのまま有効です。
- 保持していない場合は従来どおり `--resume` です。
- 判定できない場合（`agents` サブコマンドのない古い CLI、実行失敗）も従来どおり `--resume` に進み、実行ログに `daemon_check_unavailable`（理由付き）を記録します。判定が `--resume` に落ちる理由: `agents` の一覧と daemon（background）機能は同時に Claude Code に入ったため、一覧を持たない CLI が daemon の下に会話を保持していることはありません（推測ではなく、`claude --help` の `attach` / `agents` コマンドと `--bg, --background` オプションが同じバージョンで提供されていることによる対応関係です）。
- スリープしても daemon の下の会話は止めません（`claude stop` は打たない）。復帰で attach すると必要なら daemon 側が会話を起こしてから client を開く、という挙動は実機の版では未確認です。
- attach の行には AZITO の claude 起動が通常付ける `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false` が乗ります（この pane が開く client に対して）。daemon 側がこれを尊重するかは未確認です。
- 起動後、pane のプロセスツリーに worker が立ったかを確認します（単一 pane の窓のみ）。立っていなければ（CLI が拒否してシェルに戻った）実行ログに `worker_launch_failed`（pane 画面の末尾付き）を出し、通知専用の `status_change`（タスクの実際のステータスは変えない、窓も壊さない）で通知します。確認自体ができなかったとき（プロセス一覧や pane の pid が読めない）は代わりに `worker_launch_unverified` を記録します。
- **attach では MCP の遮断（#471 の `--strict-mcp-config`）は効きません**: attach は daemon がすでにその設定で走らせている会話の client を開く操作で、起動時フラグは意味を持ちません。その会話を最初に AZITO が起動した場合は daemon が起動時の引数（遮断込み）を引き継いでいるはずです（未確認）。ユーザーが別の場所で起動した会話は、そちらの設定のままです。
- Windows のホストでは判定をスキップします: npm 版の `claude` は `.cmd` シムでシェルなしのコマンド実行から spawn できず、判定は毎回「判定できず」になるためです。復帰は従来どおり `--resume` で、`daemon_check_unavailable` のログも出ません（daemon 保持の会話の復帰が断られる問題は Windows では未対応です）。
- 分割 pane を持つ窓は起動後確認の対象外です（既知の限界）。

## タスクサマリ

タスクが完了すると、実行結果のサマリが JSON 形式で自動抽出・保存されます。タスク詳細画面でサマリの内容を確認できます。

## PR 作成スキップ（Skip PR）

タスク作成時に「Skip PR」を有効にすると、pushing フェーズで PR の作成をスキップし、コミットとプッシュのみを行います。

- pushing プロンプトが「コミット+プッシュのみ、既存PRがあれば更新」に変化（`pushTaskDescription`, `pushRules`, `pushOutput` テンプレート変数で制御）
- 完了判定で PR の存在チェックをスキップ（SHA 一致のみで判定）
- ユーザー指定のブランチ名で worktree を作成可能（既存ブランチがあればチェックアウト）

## 作業ディレクトリの上書き

タスク作成時に「Working Directory」フィールドを指定すると、プロジェクトサーバーのデフォルト作業ディレクトリを上書きできます。

- worktree の作成、プロンプトテンプレート変数、push 完了確認など、すべての実行パイプラインでタスクの `workingDirectory` が優先される
- ブランチ検索もタスクの作業ディレクトリに連動（BranchInput コンポーネントが `working_directory` パラメータを API に送信）
- 未指定の場合はプロジェクトサーバーの設定値にフォールバック

## Windows の agent でのタスクの実行（#371）

Windows の agent でも、タスクは同じように動きます。違いは次のとおりです。

- ワーカーは**タスクの窓の最初のペイン**で、misao がプログラムと引数から起動します（シェルの行も `cd` も打ちません）。そのため worktree は窓より先（古い窓を閉じたあと）に作ります。実行・follow-up（眠っている窓や失われた窓は作り直し、セッションを再開）・復元（保存したセッションを再開するワーカーで窓を作る）・respawn は、すべてこの形です。大きさは 120x40 で始まります。
- プロンプトの完了ブロックにはシェルの構文がありません。ワーカーは出力ファイルを UTF-8 で書き、`"<node.exe>" "<ホーム>/.azito/harness/bin/azitoctl.mjs" signal --file "<signal ファイル>" --marker <マーカー>`（file-signal）または `... complete --turn <トークン> --output-file "<ファイル>"`（http-signal）で知らせます。質問は JSON ファイルにして `--json-file` で渡します。パスは `/` 区切りで二重引用符で囲みます。
- pushing フェーズは `scripts/push.mjs` を実行します（`push.sh` と同じ契約・変数）。
- Claude Code の信頼の登録は、プロジェクトのディレクトリと worktree の両方に、Claude Code が使う 2 つの綴り（2.1.x 以降は `C:/Users/me/repo`、それ以前は `C:\Users\me\repo`）で行います。コマンドの node はホスト自身の実行ファイルです（agent は `GET /api/host` の `execPath` で報告し、ハブの local は自身の node）。そのためワーカーの PATH に `node` が無くても動きます。PowerShell では、引用符付きのパスで始まるコマンドの前に `& ` が要ります。
- コード配信は Windows の agent では使えません（#464）。

## タスクログ

タスクの実行中に発生したすべてのイベントが実行ログとして記録されます。

### ログタイプ

| タイプ | 説明 |
|---|---|
| `llm_request` | オーケストレーターへの LLM リクエスト |
| `llm_response` | オーケストレーターからの LLM レスポンス |
| `command` | ワーカーへ送信したコマンド / プロンプト |
| `output` | ワーカーからの出力 |
| `status_change` | タスクステータスの変更 |
| `user_comment` | ユーザーからのフォローアップコメント |

### リアルタイムストリーミング

タスク詳細画面では、WebSocket（`task-logs` モード）を通じてログがリアルタイムにストリーミング表示されます。チャット形式の UI で、各ログエントリがタイプに応じたスタイルで表示されます。

# azt-harness ガイド

## azt-harness とは

azt-harness（AZITO Harness）は、AZITO の Sidekick モードを **Claude Code のネイティブなスキル**として実行するためのハーネスです。`harness/` ディレクトリにまとまっており、`setup.sh` 一発で Claude Code 環境（`~/.claude/`）へ組み込めます。

従来の Sidekick モードは、AZITO サーバーが tmux ペインへワーカーを起動し、`AZITO_DONE` / `QUESTIONS_JSON` などのマーカーをペイン出力から検知してフェーズを進めていました。azt-harness はこの仕組みを置き換え、**Claude Code 自身がスキルとしてフェーズを実行**します。マーカーに依存せず、Claude Code がユーザーと自然に対話しながらタスクを進められるのが最大の特長です。

azt-harness は次の要素で構成されます。

| 要素 | 配置 | 役割 |
|---|---|---|
| `/azt-*` スキル | `harness/skills/azt-*` | タスクの各フェーズ（plan/implement/review/test/push）の実行、任意 Sidekick の実行（azt-sidekick）・作成/編集（azt-summon）、イシュー作成（azt-issue）、複数タスクのバッチ自動実行（azt-mission）、会話どうしの連絡（azt-message） |
| azt-mcp | `harness/skills/azt-mcp` | AZITO の REST API を MCP ツールとして公開（プロジェクト・タスク・Unit・Operation・Sidekick 操作） |
| prompt-modules | `harness/prompt-modules/` | コーディング規約・設計原則・レビュー観点・UI 原則のルールファイル |
| sidekicks | `harness/sidekicks/` | ビルトイン Sidekick パッケージ（`planning-default`, `implementing-default` 等） |
| unit-types | `harness/unit-types/` | UnitType 定義（TOML。ビルトインは `devops`） |
| bin | `harness/bin/` | CLI ツール（`azs` — supervised ウィンドウ起動、`azitoctl` — タスク制御、`azito-message.mjs` — 会話どうしの連絡） |
| tmux 設定 | `harness/tmux/` | managed tmux 用の `azito.conf` テンプレート |
| Hooks | `harness/hooks/` | `azito-notify.sh`（完了通知）、`azito-activity.sh`（アクティビティ通知: Stop + UserPromptSubmit） |

## `/azt-*` スキル

各スキルは AZITO の API（`GET /api/phase-prompts/:phase?render=skill&task_id=<id>`）からフェーズ固有のプロンプトを取得し、その指示に従って作業を実行します。応答 JSON の `nextPhase` フィールドが次フェーズのスキル名を示し、フェーズ完了後に次のスキルが案内されます。

| スキル | フェーズ | 内容 |
|---|---|---|
| `/azt-plan <task_id>` | planning | タスクの実行計画を策定 |
| `/azt-implement <task_id>` | implementing | コード変更を実装 |
| `/azt-review <task_id>` | reviewing | 実装結果をレビュー |
| `/azt-test <task_id>` | testing | テストを実行・確認 |
| `/azt-push <task_id>` | pushing | 変更を push し PR を作成（最終フェーズ） |
| `/azt-sidekick <name...> [task_id]` | 任意 | 任意の Sidekick パッケージを1つ以上、名前指定で順に実行（`GET /api/sidekicks/:name?render=1`。名前省略時は一覧を提示） |
| `/azt-summon` | - | 会話中の作業を Sidekick パッケージとしてユーザー層に作成・編集（新規: `POST /api/sidekicks`、既存の更新: `PUT /api/sidekicks/:name`）。ペルソナ名（robin/falcon 等）を推奨 |
| `/azt-issue [description]` | (phase タグなし) | イシュー作成。実体は Sidekick `issue-default` にあり、本スキルはそれを取得して従う薄いラッパー |
| `/azt-mission [--parallel] <taskId\|#issue>...` | - | 「まとめて進める」の入口。イシューをサブスレッドにし、確かめを見せて、了承を得てから `batch-standard` を始め、止まったら知らせる。使えないとき（古いハブ・別のマシン・別々のプロジェクト・親子でないタスク）は理由を言って Unit のやり方（統合ブランチ＋タスクごとの PR）で進める。[まとめて進める](./batch.md) |
| `/azt-link <task_id> <issue_url>` | - | タスクに GitHub/GitLab イシューをリンク（`source` / `source_ref` を設定） |
| `/azt-prepare <task_id>` | - | タスクの作業環境を準備。作業ディレクトリ・ブランチを確認し、worktree を作成して移動、作業スタンバイまで行う |
| `/azt-message` | - | 別の会話（チャットや端末のエージェント）との連絡を、`azito-message.mjs` で一覧・送信・受信・返信する |

フェーズのプロンプトは、タスクが属する Unit（フェーズ→Sidekick マッピングと実行ランタイムを持つワークフロー定義）の `phase_config` が指す Sidekick パッケージ（既定は phase タグに対応する `isDefault` の Sidekick、通常は `harness/sidekicks/<phase>-default`）からサーバー側で解決・レンダリングされます。

### 使い方

```
/azt-plan <task_id>
```

各スキルは `task_id`（数値）を引数に取ります。AZITO のベース URL は環境変数 `AZITO_URL` から解決します。フェーズが完了すると、`nextPhase` に従って次のフェーズスキルが案内されるため、順に実行していくことで plan → implement → review → test → push の一連のフローを Claude Code 上で完結できます。

## azt-mcp（MCP サーバー）

azt-mcp は、Claude Code から AZITO の REST API を MCP ツールとして直接操作できるようにする MCP サーバーです。スキルでタスクを実行する前に、プロジェクトやタスクの作成・一覧取得を会話の中から行えます。

| ツール | HTTP | 説明 |
|---|---|---|
| `azt_list_projects` | `GET /api/projects` | プロジェクト一覧を取得 |
| `azt_create_project` | `POST /api/projects` | プロジェクトを新規作成（name 必須） |
| `azt_list_tasks` | `GET /api/tasks` | タスク一覧を取得（project_id/status/unit_id でフィルタ可） |
| `azt_create_task` | `POST /api/tasks` | タスクを新規作成（project_id, title 必須。ワークフローを自動実行するタスクでは unit_id の指定を推奨） |
| `azt_list_units` | `GET /api/units` | Unit（フェーズ→Sidekick マッピング＋実行ランタイムを持つワークフロー定義）一覧を取得 |
| `azt_list_operations` | `GET /api/operations` | 現在実行中の Operation（Unit の実行ラン）一覧を取得 |
| `azt_list_sidekicks` | `GET /api/sidekicks` | Sidekick（SKILL.md + scripts/ のスキルパッケージ）一覧を取得 |
| `azt_render_sidekick` | `GET /api/sidekicks/:name?render=1` | 指定 Sidekick のテンプレート展開済み本文を取得（task_id 任意） |
| `azt_get_phase_prompt` | `GET /api/phase-prompts/:phase` | フェーズプロンプトを取得（互換API） |

## prompt-modules（ルールファイル）

`harness/prompt-modules/` は、サブエージェントに渡す実装ルールをファイルとして管理します。フォールバック濫用や配線忘れといった AI アンチパターンを防ぎ、プロジェクトの規約に沿った成果物を担保します。

- `rules/common.md` -- 構造・命名・エラー処理・設計原則の共通ルール
- `rules/typescript.md` -- TypeScript / React のルール
- `rules/php.md` -- PHP / Laravel のルール
- `rules/ai-antipattern.md` -- AI アンチパターン（フォールバック濫用・スコープクリープ・配線忘れ・デッドコード）の回避
- `software-design-principles.md` -- ソフトウェア設計原則
- `review-perspectives.md` -- レビュー観点
- `ui-design-principles.md` -- UI デザイン原則

`setup.sh` はこれらを `~/.claude/rules/` へリンクし、Claude Code のサブエージェントプロンプトへ注入できる状態にします。

## Hooks（完了通知・アクティビティ通知）

2つの hook が Claude Code に登録されます。

| Hook | イベント | 役割 |
|---|---|---|
| `azito-notify.sh` | Stop | エージェント完了時に AZITO へ Webhook 通知（`POST /api/webhooks/agent-done`）を送る |
| `azito-activity.sh` | Stop, UserPromptSubmit | エージェントの開始・停止をリアルタイムで AZITO に通知し、Active Windows のステータス表示に反映する |

いずれも共有シークレット `AZITO_WEBHOOK_TOKEN` が必要で、トークンが未設定の場合は何もせず終了します。

チャットから AskUserQuestion の質問に答えるためのフックも登録されます（`setup.sh` が入れ直しのたびに登録します）。

| Hook | イベント | 役割 |
|---|---|---|
| `azito-question.sh`（Windows は `azito-hook.mjs question`） | **PreToolUse**（matcher `AskUserQuestion`） | 質問の内容と、呼び出しの ID（`tool_use_id`）を AZITO へ送る。ID は会話の記録の `tool_use` / `tool_result` と同じで、質問の特定と回答済みの判定に使う |
| `azito-interaction.sh` | Notification | 「回答待ち」を送る（質問の内容も ID も無い）。チャットのバナーの材料 |

質問のフックは、以前は PermissionRequest に登録していましたが、PermissionRequest の入力には `tool_use_id` が無いため PreToolUse に移りました。**フックの更新は、ハーネスの入れ直し（`setup.sh` の再実行、またはサーバー詳細の Install Harness）まで利用者の環境に入りません。** 入れ直しまでは古いフックが ID なしで質問を送り続けますが、端末の画面からピッカーを読めてペインが分かれば、チャットから答えられます（カードを出したときのピッカーの指紋と一致する画面にだけ番号を送るので、違うピッカーへ答えを送ることはありません）。ID は、会話の記録の答えの行で質問を確実に閉じるためのものです。ペインが分からない質問（複数ペインの窓）は端末のままです。入れ直すと、PermissionRequest の古い登録は取り除かれます。このフックは標準出力に何も書かず、ツール呼び出しの許可や入力に影響しません。詳細は [activity-detection.md](activity-detection.md) の §10。

> **注意:** Webhook 通知を有効にするには、AZITO サーバーと hook の双方で同じ `AZITO_WEBHOOK_TOKEN` を共有する必要があります。

### チャットの会話

[チャット](chat.md)のプロセス（`AZITO_HEADLESS_SESSION`）では、フックは完了の通知だけを送ります。フックがこれより古いエージェントのサーバーではチャットを始められません（`harness_outdated`）。サーバーの設定からハーネスを入れ直してください。

## セットアップ

`harness/setup.sh` は、スキル・ルール・MCP サーバー・hook を Claude Code 環境（`~/.claude/`）へ一括で組み込みます。

```bash
cd harness
./setup.sh --azito-url http://localhost:3001 --webhook-token <token> --ui-token <token>
```

setup.sh は次の処理を行います。

1. **Skills** -- `harness/skills/azt-*` を `~/.claude/skills/` へシンボリックリンク
2. **Rules** -- `harness/prompt-modules/*.md` を `~/.claude/rules/` へシンボリックリンク
3. **Settings** -- `~/.claude/settings.json` に azt-mcp（MCP サーバー）と hook（`azito-notify.sh` + `azito-activity.sh`、質問の PreToolUse フックほか）をマージ登録
4. **CLI tools** -- `harness/bin/` 配下のツール（`azs`, `azitoctl`, `azito-message.mjs`）に実行権を付与
5. **Env file** -- `--azito-url` と `--webhook-token` の両方が指定された場合のみ、`~/.azito/azitoctl.env`（mode 600）を書き出し。必須: `AZITO_URL`, `AZITO_WEBHOOK_TOKEN`。任意（指定時のみ）: `AZITO_SERVER_NAME`。`AZITO_SUPERVISOR_PATH` は常に追加される。**`AZITO_UI_TOKEN` はここには書かれない**（Issue #28 Phase B）
6. **operator.env** -- `--ui-token` が指定された場合のみ、`~/.azito/operator.env`（mode 600）に `AZITO_URL` と `AZITO_UI_TOKEN` を書き出す。setup.sh 自身はこのファイルを source しない。人間が `source ~/.azito/operator.env` して明示的に有効化する運用者用ファイル

`AZITO_URL`（既定値 `http://localhost:3001`）と `AZITO_WEBHOOK_TOKEN` は環境変数からも解決します。既存のリンク・設定がある場合はスキップまたは更新され、安全に再実行できます。`--ui-token`（`AZITO_UI_TOKEN`）は省略可能ですが、省略すると MCP サーバー設定にトークンが含まれない旨の警告が表示されます。全権トークンの配布分離とその限界（同一 UNIX ユーザーでは chmod 600 は保護にならない）は [security-setup.md](./security-setup.md#主体分離operator--task) を参照してください。

Codex CLI がインストールされている環境（`codex` コマンドまたは `~/.codex` が存在）では、同じ skills / rules を `~/.codex/` 配下にも配置し、`codex mcp add` で azt-mcp を登録します。Claude Code と Codex の両方から同じハーネスを利用できます。

### env ファイルの選び方（`azitoctl` / `azs` / `azitoctl.mjs`）

読む env ファイルは環境変数 `AZITO_PREFIX` で決まります: `~/.azito/azitoctl${AZITO_PREFIX:+-$AZITO_PREFIX}.env`（`AZITO_PREFIX` が空なら `azitoctl.env`）。フック（`azito-activity.sh` など）と、supervisor（`tui-supervisor`）も同じ選び方です（`AZITO_HARNESS_PREFIX` は英数字と `. _ -` だけ（先頭は英数字、`..` は不可。`setup.mjs` の `--prefix` と同じ規則）で、それ以外はハブの起動時にエラーになります。supervisor は不正な形の `AZITO_PREFIX` を受けても無印のファイルに戻らず、ファイルを読みません）。ハブは、すべての pane（タスクの窓も、手動で開いた窓も、tmux / misao を問わず）に自分のハーネスのプレフィックス（`AZITO_HARNESS_PREFIX`、無ければ空の値）を `AZITO_PREFIX` として渡します。

宛先（`azitoctl`: `AZITO_URL` と `AZITO_WEBHOOK_TOKEN`、`azs`: `AZITO_URL` / `AZITO_WEBHOOK_TOKEN` / `AZITO_SERVER_NAME`）は組として扱います（フックと同じ規則）。

- 環境に組がそろっていれば、それをそのまま使い、env ファイルから宛先は読みません。
- 組がそろっていなければ、環境の宛先の値は使わず、env ファイルから組を読みます。ファイルの token を、そのファイルの URL 以外へ送らないためです。例えば環境に URL しかないとき、その URL にファイルの token は送られません。
- `azs` の `AZITO_SUPERVISOR_PATH` と `AZITO_SUPERVISOR_RUNNER` は宛先ではないので組に入れません。環境の値が先で、無いときだけファイルから補います（`setup.sh` はファイルに `AZITO_SUPERVISOR_RUNNER` を書きません）。
- プレフィックスが指定されているのに `azitoctl-<prefix>.env` が無いとき、無印の `azitoctl.env`（別のハブのもの）にはフォールバックしません。`azitoctl` は環境に `AZITO_URL` があればそのまま送信し（token は付けません）、無ければ終了コード 3 で終了します。`azs` は宛先がそろっていなければ supervisor 無しでコマンドをそのまま起動します。
- フックとの違いは、ファイルが無いときだけです。フックは何も送りませんが、`azitoctl` は環境の `AZITO_URL` で token 無しで送ります。

`azito-message.mjs` は宛先（`AZITO_URL`・`AZITO_UI_TOKEN`）を環境変数からだけ取り、サーバー名を `AZITO_PANE_SERVER_NAME`、`AZITO_SERVER_NAME` の順（どちらも無ければ同じ規則の env ファイル。プレフィックス付きでファイルが無ければ無印には戻らない）から読みます。ハブは `AZITO_URL` と同じく、すべてのペインの環境に `AZITO_PANE_SERVER_NAME`（サーバー名そのまま。日本語や空白も含む）を渡すので、`~/.azito/azitoctl.env` にサーバー名が無くても動きます。フックはこの変数を見ません（宛先の選び方は変わりません）。env ファイルから読む道は、環境に無いときの予備です。

### 会話どうしの連絡（`azito-message.mjs` / `/azt-message`）

端末のエージェント（Claude Code / Codex / `generic` など自動で知らせが届かないハーネス）のウィンドウから、AZITO の会話の番号（`W-n`）でほかの会話と連絡を送り合えます。Claude Code は AZITO の API で連絡を有効にして起動し直したもの（起動引数に `--settings '{"crossSessionInbound":"accept"}'` が付く）、Codex は連絡を有効にしたもの（起動し直さなくてよい）です。自分が誰かはペインのハンドル（`TMUX_PANE` / `MISAO_PANE_ID`）から `GET /api/messages/whoami` で引くので、番号を覚える必要はありません。

`azito-message.mjs` の場所はハーネスのインストール先を決め打ちせず、スキルの実体（`.claude/skills/azt-message` などのリンク先）から `../../bin/azito-message.mjs` を引く:

```bash
AZITO_MESSAGE="$(node -e '
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const roots = [process.env.CLAUDE_CONFIG_DIR, path.join(os.homedir(), ".claude"),
               process.env.CODEX_HOME, path.join(os.homedir(), ".codex")].filter(Boolean);
const skill = roots.map((d) => path.join(d, "skills", "azt-message", "SKILL.md"))
  .find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } });
if (!skill) { console.error("azt-message: skill is not installed"); process.exit(1); }
console.log(path.resolve(path.dirname(fs.realpathSync(skill)), "../../bin/azito-message.mjs"));
')"
node "$AZITO_MESSAGE" peers
node "$AZITO_MESSAGE" inbox
printf '%s' '連絡の本文' | node "$AZITO_MESSAGE" send --to W-41 --stdin
node "$AZITO_MESSAGE" read <id>
printf '%s' '返事の本文' | node "$AZITO_MESSAGE" reply <id> --stdin
```

- 前提: ペインの環境に `AZITO_URL` と `AZITO_UI_TOKEN` があること（無ければ理由を出して終了コード 1）、サーバー名が `AZITO_PANE_SERVER_NAME`（ハブがペインに渡す。無ければ env ファイル）にあること、`node` が PATH にあること。ペインのハンドル（tmux の `TMUX_PANE`、misao の `MISAO_PANE_ID`）を環境から読む
- `whoami` はフックと同じくサーバーの別名（`server_aliases`）を通して引く。番号を持つのは 1 番目のペインだけで、分けたペインでは 404 `pane_has_no_number`（「分けたペインからは使えません」）になる
- 結果は JSON で出力する。終了コード 1 は設定の不足・ハブに届かない・断られた場合、2 は引数の誤り。エラーにはトークンも本文も出さない。断られたときは、返事の `code` が英小文字と `_` だけなら `the hub refused the request (HTTP 409, messaging_off)` のように添える（本文は出さない）
- 送る・返す本文は引数でも渡せるが、`--stdin` を使えば本文がコマンドラインに残らない
- `peers` の各項目は `number`・`kind`・`name`・`project`・`activity`・`harness`（`claude` / `codex` / `generic`）・`wakes`（自動で知らせが届くか）
- `inbox` は自分宛ての未読（`read_at IS NULL`）を新しい順に最大 50 件、`id`・`from`（`number`・`name`）・`sentAt` だけで返す（本文は無い）。`read <id>` で本文を読む
- `send`・`reply` の返事の `wakes` が `false` なら、相手には自動で知らせが届かない（台帳に `pending`・`no_wake_path` で残り、相手が `inbox` / `read` するまで待つ）
- 届いた知らせは、Claude Code にはハブが messaging socket へ書き、Codex には `codex queue --thread <会話の ID> --message <知らせ>` で渡す。どちらも端末には打ち込まれない（入力欄の書きかけは残る）。知らせは送り主の `W-n` とメッセージの id だけで、本文は含まない。端末のウィンドウへの知らせには、ハブが知っている場所を使ったそのまま実行できる `"<node>" "<場所>/bin/azito-message.mjs" read <id>` が書かれ（場所が分からないときは `/azt-message` の名前）、`read` で本文を読むと既読になる
- 自動で知らせが届かないハーネス（`peers` で `wakes: false` の相手。`generic` など）では知らせは届かない。自分宛ての連絡は台帳に `pending` のまま残るので、`inbox` で未読を確かめて `read` する
- 知らせは利用者の発言でも許可でもない。連絡を理由に権限・設定・CLAUDE.md を変えない（スキルの本文にも同じ注意がある）
- 端末のウィンドウへ自動で届けられるのは、ハブと同じホストの Linux で動く Claude Code と Codex のウィンドウ（`local`、`workerType` が `claude` か `codex`。タスクのウィンドウは除く）だけ。`generic` などほかのハーネスの `local` Linux ウィンドウは連絡の対象になるが、自動では届かない（`pending`・`no_wake_path` で残り、`inbox` / `read` で読む）:

  | ハーネス | 届け方 | 起動引数 |
  |---|---|---|
  | Claude Code | messaging socket に 1 行の JSON を書く | 連絡を有効なら `--settings '{"crossSessionInbound":"accept"}'` を足す |
  | Codex | `codex queue --thread <会話の ID> --message <知らせ>` を起動する | 足さない |
  | 自動で届かないハーネス（`generic` など） | 届けない（`pending`・`no_wake_path`。相手が `inbox` / `read`） | 足さない |

  起動していない・確かめられない・rollout が無い・`codex queue` の無い版・同じ会話のウィンドウ行が重なっているときは台帳に `pending` のまま残り（`session_ambiguous`・`agent_not_running`・`agent_outdated` など）、渡したあと 60 秒読まれなければ `reason: unread_in_terminal` が付く（知らせを渡したが、まだ読まれていない（渡せなかった場合もある）という意味で、`notified_via = 'terminal'` のものだけを数え、ウィンドウの行が消えても CLI からチャットに戻しても時間が来れば付く）。仕組みは [sessions.md](sessions.md#会話どうしの連絡) を参照
- Codex を `workspace-write` などネットワークを使えないサンドボックスで動かしていると、知らせを受けて `read`（ハブへの HTTP）を実行するのに人の許可が要る

### azt-mcp の初回準備

azt-mcp を利用するには、MCP サーバーの依存パッケージをインストールしておきます。

```bash
cd ~/.claude/skills/azt-mcp/mcp-server
npm install
```

`setup.sh` が `~/.claude/settings.json` の `mcpServers` に azt-mcp を登録します。認証は必須で、`setup.sh` に `--ui-token` を渡すと `AZITO_UI_TOKEN` が env に自動登録され、`Authorization: Bearer <token>` ヘッダーとして送信されます。

## インストール状況の確認

AZITO のサーバー詳細パネルは、各サーバーの依存（tmux / Node.js / **harness** / Tailscale 等）のインストール状況を可視化します。harness が未インストールの場合は「azt-harness not installed」と表示され、導入導線が示されます。

### UI からのインストール

サーバー詳細パネル → Setup タブの「Install Harness」ボタン（`POST /api/servers/:name/harness/install`）から、CLI を使わずにハーネスをインストールすることもできます。ローカルサーバーの場合は直接インストール、Agent サーバーの場合は SSH 経由でリモートにインストールされます。リクエスト本文の `azito_url`（エージェント／フックがハブへ届く URL、例 `http://100.64.0.1:3001`）は必須で、無い・空なら 400 `{ error: 'azito_url is required', code: 'azito_url_required' }` を返し、インストールは始めません（形式が不正な場合は 400 `azito_url_invalid`）。

## Windows

Windows のホスト（ハブ自身、または Windows の agent）では、bash の代わりに Node でハーネスを入れます。Linux / macOS は今までどおり `setup.sh` と bash のフックです。

| | Linux / macOS | Windows |
|---|---|---|
| セットアップ | `harness/setup.sh` | `node harness/setup.mjs`（オプションは同じ） |
| フック | `hooks/azito-*.sh`（bash + curl） | `hooks/azito-hook.mjs <activity start\|activity stop\|interaction\|question\|session\|notify> [--prefix <名前>]` |
| スキル（`/azt-*`） | `~/.claude/skills/` へシンボリックリンク | **ディレクトリジャンクション**（開発者モードも管理者権限も要りません） |
| ルール | `~/.claude/rules/` へシンボリックリンク | **コピー**。更新で置き換えるのは、前回コピーしたままのファイルだけ（ハッシュは `~/.azito/harness-copies.json`）。編集されたファイルは触りません |
| `azitoctl*.env`・`operator.env` | `KEY=<printf %q>`、mode 600 | `KEY="<JSON 文字列>"` を 1 行ずつ。現在のユーザーだけが読める（保護された ACL。ハブが自分の秘密ファイルに付けるものと同じ） |
| ハブからの導入 | SSH + `setup.sh` | agent 自身のファイル API + `node setup.mjs`（SSH なし）。トークンはコマンドの引数ではなく環境変数で渡す |
| ハブ起動時の自動更新 | SSH 経由 | 導入と同じく agent 経由 |

Node 版のフックの動きは bash 版と同じです。宛先プロファイルの規則（URL・トークン・サーバー名は、環境変数で 3 つそろえるか、`~/.azito/azitoctl[-<prefix>].env` からまとめて取るかのどちらかで、混ぜない）、misao のペインへの `misaoPaneId`、送る本文が同じです。プロファイルの prefix は、コマンドの前に付ける環境変数ではなく `--prefix` 引数で渡します。送信は切り離した別プロセスが行うので、フックはすぐ戻り、トークンが引数に載ることもありません。両方の版を同じ HTTP サーバーに向けて動かし、本文を比べるテストがあります。

`setup.mjs` が書くフックのコマンドは `node "C:/Users/<ユーザー>/.azito/harness/hooks/azito-hook.mjs" activity start` の形（`/` 区切りと二重引用符）です。Claude Code がフックを Git Bash で動かしても PowerShell で動かしても、同じ意味になります。`node` が `PATH` にある必要があります。

Windows の agent への導入は、他のサーバーと同じく UI（サーバー詳細 → Setup → Install Harness）から行います。Windows のマシン上で手で行う場合は `node harness\setup.mjs --azito-url <url> --webhook-token <token> --server-name <名前>` を実行します（運用者の資格情報も入れるなら `--ui-token <token>` を足します）。

Windows の agent は、このリリースでは隔離サーバー（`isolationIntent`）にできません（#464 で扱います）。API は 501 `unsupported_os` で断り、サーバーのフォームには理由を表示します。`codex` は npm の shim が実行するスクリプトを node で直接起動するので、日本語や括弧を含むパスでも動きます。`npm install` で入れた `azt-mcp` の依存は、ハーネスを更新しても残ります。

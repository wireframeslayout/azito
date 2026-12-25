# ヘッドレスの会話

使い方は [チャット](chat.md) を参照してください。ここは仕組みと API の説明です。

端末を使わずに、Claude Code と会話する仕組み。会話ごとの別プロセス（ランナー）が `claude -p --input-format stream-json --output-format stream-json` を持つ。ハブを再起動しても、更新しても、作業は続く。ハブのマシンと、Linux・macOS の agent サーバーで使える。画面は、ワークスペースのサイドバー（ウィンドウ）の「チャット」から開くタブ。エージェントは MCP で Wiki を使える（[wiki.md](wiki.md)）。agent サーバーの会話は、いまは MCP を渡さずに始める。

## 画面

画面の使い方は [チャット](chat.md) を参照してください。ワークスペースのサイドバーの「チャット」から開きます。

## 使える条件

- 始められる場所は、プロジェクトに登録したフォルダーと、git の各 worktree の中の同じフォルダーだけ（リポジトリの一部を登録した場合、親や隣では始められない）。追加の worktree の先頭を指定すると、その中の同じフォルダーで始まる。相手のマシンで解決した実際のパスで判定する。登録が無ければ断る
- フォルダーは、最初に 1 回だけ信頼する（`trust_required` の答えに出るパスを `POST /api/sessions/trust` に送る）
- 隔離した環境のサーバーでは使えない
- agent サーバー: ランナーは agent の機械で動き、ハブは agent を通して起こし、つなぐ。ファイルはその機械の `~/.azito/agent-sessions/<ハブの ID>/`（ハブの ID はデータの場所の `hub-id`）。agent を再起動しても、版を上げても、会話は終わらない。agent が古いと `agent_outdated`。Linux で agent が利用者の systemd で動くときは linger が要る（`loginctl enable-linger`。無いと理由を付けて起動を断る）。Windows の agent ではまだ使えない。利用者のシェルだけで設定した `ANTHROPIC_*` は渡らない
- agent サーバーの条件と後始末:
  - ハーネスのフックが会話より古いサーバーでは始めない（`harness_outdated`。サーバーの設定からハーネスを更新する）
  - つながらなくなってもランナーは作業を続け、戻りしだいハブからつなぎ直す。10 分つながらないと、ランナーは今の発言を終えてから終わる
  - サーバーの削除と agent 以外への変更は、そこの会話に作業がある間は断る。止まっている会話のプロセスとファイルは先に片付ける。届かないサーバーは、ハブの記録に作業が無ければ外せる（残ったランナーは自分で終わる）。隔離の宣言も、会話のプロセスがある間は断る。サーバーのアドレスやトークンを変えると、会話はつなぎ直す
  - ハブに無くなった会話のファイルは、次の起動で agent から消す
  - `azito rollback` は agent の会話も確かめる。届かないサーバーがあれば断る（確かめたうえで `--accept-unreachable <サーバー名>`）
  - データの場所を別の機械へ移すと、ハブの ID は新しくなる。前のランナーが生きている間は起動を断り、終わったら同じ会話を続ける。移した時点で終わっていなかった発言は、自動で送らず「途切れ」になる（続けるか終わりにするかを選ぶ）
  - macOS の agent は実機で確かめていない（arm64 の agent はまだ無いため）
- 許可の既定は確認なし（`bypassPermissions`）。`default`（確認する）にすると、変更とコマンドの前に許可の問い合わせが来る。質問（AskUserQuestion）は、どちらの方式でも来る
- 同時に動くのは、マシン（ハブのマシンと、各 agent サーバー）ごとに 8 つまで（起動中と、つながらないがプロセスの残っているものも数える。ハブの起動直後は、数え終わるまで起動しない）。空きが無いときは、止まっている（裏の作業も無い）会話のうち、いちばん長く使われていないもののプロセスを終える（次の発言で再開する）。終えられるものが無いときだけ断る。
- 版を上げた直後の確認が済むまで（`azito db confirm`）と、前の版に戻す途中は、起動も送信もしない。起動の前にリソースの確認をする

## API

すべて操作者だけ（互換モードでも、タスクの鍵は断る）。形は `packages/contract/openapi.json`。

| ルート | 中身 |
|---|---|
| `GET /api/sessions` / `GET /api/sessions/:id` | 一覧（`projectId`・`archived`）と、発言の付いた詳細 |
| `GET /api/sessions/start-folders?projectId=&serverName=` | 会話を始められるフォルダー（登録と、各 worktree の同じ場所） |
| `GET /api/sessions/:id/files?q=` | 会話のフォルダーのファイル名の検索（毎回、起動と同じ確認を通す） |
| `POST /api/sessions/:id/attachments` | 添付（ウィンドウの添付と同じ上限。`~/.azito/attachments/g<世代>-s<id>/` に置く） |
| `POST /api/sessions` | 作成。プロセスは最初の発言で起動する |
| `POST /api/sessions/:id/turns` | 発言。`id` は送る側が作る UUID で、同じ ID は 1 回だけ受け付ける |
| `POST /api/sessions/:id/interrupt` | いまの回を止める（自分で始めた回も）。裏の作業も一緒に止まることがある |
| `POST /api/sessions/:id/confirm-stopped` | `unconfirmed_processes` で断られたあと、人が確かめた起動（`launches`。断りの返りのもの）を指定して続ける（何も終わらせない） |
| `POST /api/sessions/:id/background/stop` | 裏の作業を 1 つ止める（`taskId`） |
| `PATCH /api/sessions/:id` | 名前、モデル、考える深さ、許可の方式（次の起動から効く） |
| `POST /api/sessions/:id/archive` | 止まっている会話をアーカイブする |
| `POST /api/sessions/:id/turns/:turnId/resolve` | 途切れた発言を続ける（`continue`）か終える（`end`） |
| `/ws?mode=session&sessionId=` | 書いている途中の文（保存しない） |

`activity` は `waiting`（質問か許可の答え待ち）、`running`（回の途中。エージェントが自分で始めた回を含む）、`background`（裏の作業だけが動いている）、`needs_resolution`、`unreachable`（agent サーバーに届かず、ランナーが作業中かもしれない。戻ればハブからつなぎ直す）、`idle`。

`/clear` などで会話の ID が変わると、台帳の `harnessSessionId` が追従する。前の ID は詳細の `conversations` に残り、切り替わった発言には `conversation_reset` の印が付く。

会話の本文は DB に写さない。`GET /api/transcripts/claude/<harnessSessionId>` で読む。

## 前の版に戻す（`azito rollback`）

会話が回の途中か、裏の作業を持つ間は断る。止まっているランナーは、ハブを止めたあと、版を切り替える前に終わらせる。終わらなければ何も変えずにハブを起こし直す。

## ターミナルのウィンドウとの関係

同じフォルダーで開いたターミナルの `claude` のウィンドウに、ヘッドレスの会話を取り違えないように、フォルダーから会話を推定する仕組み（ウィンドウの会話の解決と、起動後の走査）は、ヘッドレスの会話の ID を対象にしない。

## 質問と許可

問い合わせは `pending_requests` に記録してから見せ、プッシュ通知を送る。一覧は `GET /api/sessions/:id` の `requests` と、`/ws?mode=session` の `requests`。

| 状態 | 意味 |
|---|---|
| `open` | 答え待ち。この間は、無活動でもプロセスを終えない |
| `answered` | 答えを記録した。`claude` に届くまで送り直す |
| `delivered` | `claude` に届いた |
| `expired` | 届けられなくなった。`reason`: `cancelled`（途中で止めた）・`claude_exited`・`runner_lost`・`delivery_unknown`・`no_hub`（ハブが 10 分つながらなかった） |

答えは `POST /api/sessions/:id/requests/:requestId/answer`。受け付けるのは 1 回だけで、後からの答えは 409 `already_answered`。

- 質問: `{"action":"answer","answers":[{"selected":["..."],"text":"..."}]}`（質問の順に 1 つずつ。単一選択は、選択か自由記述のどちらか 1 つ）
- 許可: `{"action":"allow","scope":"once"}` か `"session"`（この会話の間は許可。`canAllowForSession` が true のとき）
- 拒否: `{"action":"deny","message":"..."}`

「この会話の間は許可」は、Claude Code が提案する許可の規則とフォルダーだけを足す。ファイルの変更のように提案がモードだけのときは、編集の自動許可（`acceptEdits`。`touch`・`mkdir` などの基本的なファイル操作も問い合わせなしになる）を足す。設定ファイルには書かず、DB に覚えて、プロセスが替わっても同じ内容の問い合わせには自動で答える。

質問と入力の中身は会話の本文なので、問い合わせが閉じたら DB から消す。

## 裏の作業

`run_in_background` のコマンドなどは、発言が完了したあとも動き、終わると `claude` が自分で次の回を始める。動いている間は、無活動でも終わらせない。終わりの無いもの（開発サーバーなど）は勝手に終わらせず、`background` に出して、止める操作を用意する（使う人が頼んだ作業を黙って消さないため）。裏の作業がある間はアーカイブできない。設定を変えたあとの発言も、止めるまで断る。例外は、ハブが 10 分つながらないときで、いまの回を終えたら裏の作業ごと終わり、次につながったときに発言へ `background_ended` の印を付ける。

## 送達

1. 発言は、`session_commands` に記録してから送る
2. ランナーは ID を書いてから `claude` に渡し、受領を返す。同じ ID は 2 度渡さない
3. 受領の無い発言は、`claude` に渡っていないと分かる場合だけ送り直す
4. 発言と中断は受け付けた順に送る。前のものの扱いが決まるまで、新しい発言は送らない。中断は対象の発言とランナーに結び付け、届くか失効する（あとで別の発言を止めない）
5. 渡せたか分からないときは送り直さず、`broken`（途切れ）にして、利用者が選ぶまで次の発言を受けない

## ランナー

- 1 つの会話に 1 つ: ランナーは起動から終わりまで `conversation.lock` を排他で持つ（落ちれば OS が外す）。ハブは、この鍵、起動中のランナー、記録したプロセス、会話の ID を開いた claude のどれかがある間は、次を起動せず、ファイルを消さない。

プロセスの扱いの決まり:

1. **終わらせてよいもの**は、pid と開始時刻がランナーの記録と一致するプロセスと、その生きている子孫（開始が親より後）だけ。死んだ親の番号からは広げない。死んだ親にぶら下がって見つかるものは、知らせるだけ（`processes_maybe_left` の印かハブのログ）で、終わらせず、起動も版の戻しも止めない
2. **起動を断る**のは、この利用者のプロセスで、引数に claude の実行体か `@anthropic-ai/claude-code` の台本があり、`--resume`・`--session-id` に会話の ID があるとき（利用者の端末で同じ会話を開いている場合も。終わらせない）
3. **コマンド行が読めないプロセス**（claude・node）で断るのは、この会話に、結果が記録されていない起動があるときだけ。pid を出して `unconfirmed_processes` を返す。人が確かめたら `POST /api/sessions/:id/confirm-stopped` に、返りの `launches`（世代と起動の番号）を渡して続ける。解除するのはその起動だけで、起動中・実行中・生きているプロセスがあるときは 409。記録した PID が一覧に居るのに開始時刻が分からないときも、同じ扱い（終わらせず、空けず、この口で解除できる）
4. ランナーが終わりの確認に失敗したら「確認できていない」と記録する。ハブが次にプロセスの一覧を取れて、記録したものが残っていないと確かめるまで、会話も枠も空けない

Windows の限界: claude の子孫は 5 秒ごとに記録する。2 回の走査の間に生まれて親が終わったプロセスは追えない（Job Object は使っていない）。
- 会話の ID が、ほかの会話と重なるものに変わったら、その会話は止めて `problem: conversation_conflict` を返す。ランナーだけが落ちて残った `claude` は、停止で終わらせられる
- ファイル: `<データの場所>/sessions/g2-<会話>/<持ち主の世代>/`（出力 `output.jsonl`、受け付けた ID `commands.log`、鍵、`runner.log`）。アーカイブと、消えた会話は起動時に削除する
- 口: Unix は `/tmp/azito-run-<uid>/`、Windows は名前付きパイプ。鍵を互いに確かめ、DB の世代が違うハブは受けない
- 終わり方: 5 分の無活動（回の途中、答え待ち、裏の作業がある間は除く）。ハブが 10 分つながらなければ、いまの発言を終えて終わる
- 起動: Linux と macOS は切り離した子プロセス。systemd の `KillMode` が `process` / `none` でないサービスでは `systemd-run --scope`。ハブの再起動で会話が終わらないことを優先し、`KillMode=process` を確かめられず scope も作れないとき（root でないシステムサービスなど）は、起動せず、直し方を理由として返す。ユーザーの bus は、`XDG_RUNTIME_DIR` が無ければ `/run/user/<uid>` で探す。Windows は 1 回きりのタスク（`AzitoRunner-…`、終わると自分で消す）
- `claude` に渡す環境は、利用者の基本の変数と `ANTHROPIC_*` だけ。`AZITO_*`・`CLAUDECODE`・`CLAUDE_CODE_*` は渡さない。`AZITO_HEADLESS_SESSION` を付けるので、ハーネスのフックは稼働と質問の知らせを送らない（完了の通知だけ送る）

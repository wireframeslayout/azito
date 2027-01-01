# ヘッドレスの会話

> **実験的な版の機能です。** v0.14 から v0.19 のプレリリースで使えます。一般向けの版（v0.13）にはなく、v0.20.0 での公開までに変わることがあります。

使い方は [チャット](chat.md) を参照してください。ここは仕組みと API の説明です。

端末を使わずに、Claude Code と会話する仕組み。会話ごとの別プロセス（ランナー）が `claude -p --input-format stream-json --output-format stream-json` を持つ。ハブを再起動しても、更新しても、作業は続く。ハブのマシンと、agent サーバー（Linux・macOS・Windows）で使える。画面は、ワークスペースのサイドバー（ウィンドウ）の「チャット」から開くタブ。エージェントは MCP で Wiki を使える（[wiki.md](wiki.md)）。agent サーバーの会話は、起動の前に agent がハブ（`AZITO_PUBLIC_URL`。localhost は使わない）に届くことを確かめて MCP を渡す。鍵は環境変数にも引数にも入れず、本人だけが読める `--mcp-config` のファイルに書き、ハブがそのランナーにつながっている間（と起動の間）だけ効く。届かなければ MCP なしで始め、発言の通知（`tools_unavailable`）に理由を出す。

## 画面

画面の使い方は [チャット](chat.md) を参照してください。ワークスペースのサイドバーの「チャット」から開きます。

## 使える条件

- 始められる場所は、プロジェクトに登録したフォルダーと、git の各 worktree の中の同じフォルダーだけ（リポジトリの一部を登録した場合、親や隣では始められない）。追加の worktree の先頭を指定すると、その中の同じフォルダーで始まる。相手のマシンで解決した実際のパスで判定する。登録が無ければ断る
- フォルダーは、最初に 1 回だけ信頼する（`trust_required` の答えに出るパスを `POST /api/sessions/trust` に送る）
- 隔離した環境のサーバーでは使えない
- agent サーバー: ランナーは agent の機械で動き、ハブは agent を通して起こし、つなぐ。ファイルはその機械の `~/.azito/agent-sessions/<ハブの ID>/`（ハブの ID はデータの場所の `hub-id`）。agent を再起動しても、版を上げても、会話は終わらない。agent が古いと `agent_outdated`。Linux で agent が利用者の systemd で動くときは linger が要る（`loginctl enable-linger`。無いと理由を付けて起動を断る）。Windows の agent では、ランナーは agent の機械のタスクスケジューラの 1 回きりのタスク（`AzitoRunner-…`）で起こすので、agent のタスクを終わらせても（再起動・更新）残る。利用者がログオンしている間だけ。agent の削除は、このハブの会話に作業がある間は断り、止まっている会話のプロセス・ファイル・タスクを先に片付ける（ほかのハブのものには触れない）。「CLI で開く」は Windows の agent ではまだ使えない。利用者のシェルだけで設定した `ANTHROPIC_*` は渡らない
- agent サーバーの条件と後始末:
  - ハーネスのフックが会話より古いサーバーでは始めない（`harness_outdated`。サーバーの設定からハーネスを更新する）
  - ハブは、プロセスを見分ける頼みと起動の頼みに、会話のハーネスの名前を付ける。名前の無い頼み（前の版のハブ）を agent は Claude Code とみなす。Claude Code の会話は、前の版の agent でもそのまま動く。ほかのハーネスは、始める前に `harness-home` で agent が扱えるかを確かめる（前の版の agent は `agent_outdated`、扱えない agent は `harness_unsupported` で、何も起こさない）。起動の返事の名前が違えば、起こしたものを止めて失敗にする。agent が知らない名前は、起動する・終わらせる頼みと `harness-home` では断り、調べるだけの頼みでは「会話の ID をコマンド行に持つプロセスなら、どのプログラムでも開いている」とみなす（版を戻したあとも、ランナーが終わった会話はしまえる）。CLI を持たないハーネスの会話は「CLI で開く」が `terminal_unsupported` になり、チャットのまま。
  - 起動を確かめたあとで agent が前の版に戻り、起動の返事も失われることがあるので、Claude Code 以外の会話では、ランナーにつなぐたびに、ランナーが `welcome` で言うハーネスの名前を確かめる。名前が無い・違うランナーには何も渡さず、止める（`agent_outdated` / `harness_unsupported`）。止めきれないときは、残っているプロセスの番号を伝え（`harness_processes_left`）、そのランナーには二度とつながない
  - 版を戻した agent は、知らないハーネスのプロセスを終わらせない。中断は、残っているプロセスの番号を伝えて断る（`harness_processes_left`）。手で終わらせれば、会話はしまえる。ランナーが生きているときに伝える番号は、記録した開始時刻と利用者がいまも合うものだけで、確かめられなければ番号を出さずにそう言う
  - 版を戻したハブが扱えないハーネスの会話が CLI で開いたままのときは、「チャットに戻る」で、ウィンドウが無いと mux が答え、会話の ID（CLI が移った先も）を持つプロセスも無いと確かめられたら、記録を読まずに戻す。予約は「分からない」になる。CLI が別の会話に移っていたときは、移った先を「前の会話」の一覧に残す（ほかのチャットが持つ会話は、そのチャットのもののまま）。ウィンドウがある・確かめられないときは `cli_window_open` で断る。サーバーの削除も、ほかに止めるものが無ければ、同じ判定で戻して進める。画面は、会話の `hasTerminal` が `false` なら「CLI で開く」を出さない
  - つながらなくなってもランナーは作業を続け、戻りしだいハブからつなぎ直す。10 分つながらないと、ランナーは新しい質問と許可の求めを断り、裏の作業も予約も無ければ今の発言を終えてから終わる（あれば 24 時間まで続ける）
  - サーバーの削除と agent 以外への変更は、そこの会話に作業がある間は断る。止まっている会話のプロセスとファイルは先に片付ける。届かないサーバーは、ハブの記録に作業が無ければ外せる（残ったランナーは自分で終わる）。隔離の宣言も、会話のプロセスがある間は断る。サーバーのアドレスやトークンを変えると、会話はつなぎ直す
  - ハブに無くなった会話のファイルは、次の起動で agent から消す
  - `azito rollback` は agent の会話も確かめる。このハブが会話を始めたことのあるサーバーに届かなければ断る（確かめたうえで `--accept-unreachable <サーバー名>`）
  - データの場所を別の機械へ移すと、ハブの ID は新しくなる。前のランナーが生きている間は起動を断り、終わったら同じ会話を続ける。移した時点で終わっていなかった発言は、自動で送らず「途切れ」になる（続けるか終わりにするかを選ぶ）
  - macOS の agent は実機で確かめていない（arm64 の agent はまだ無いため）
- 許可の既定は確認なし（`bypassPermissions`）。`default`（確認する）にすると、変更とコマンドの前に許可の問い合わせが来る。質問（AskUserQuestion）は、どちらの方式でも来る
- 同時に動くのは、サーバーごとに設定した上限まで（既定は 8 つ、無制限も選べる。`servers.max_chats`、ハブを再起動せずに次の起動から効く。起動中と、つながらないがプロセスの残っているものも数える。ハブの起動直後は、数え終わるまで起動しない）。上限を下げても、動いている会話は終わらない。空きが無いときは、止まっている（裏の作業も予約も無い）会話のうち、いちばん長く使われていないもののプロセスを終える（次の発言で再開する）。終えられるものが無いときだけ断る。断りの答え（`too_many_conversations`）には、予約があるために残した会話（`scheduled`）を入れる。
- **版を上げた直後は、前の版（`schedules_unknown` を持たない rc）から動いたままのチャットが枠を空けないことがある。** 予約の有無が分からないので、空きを作るための終了の対象にせず、上限に達していると `too_many_conversations` で断る。空け方: そのチャットをアーカイブする（予約が止まる確認が出る）か、そのランナーが自分で終わるのを待つ（裏の作業が無ければ、最後の動きから約 5 分）。モデルなどを変えて発言すると今の版のランナーに入れ替わるが、「確認できません」は引き継がれ、枠も使ったままになる。そのチャットで予約の一覧を出すよう頼み、`claude` が一覧を出せば、分かるようになって終了の対象に戻る
- 版を上げた直後の確認が済むまで（`azito db confirm`）と、前の版に戻す途中は、起動も送信もしない。起動の前にリソースの確認をする

## API

すべて操作者だけ（互換モードでも、タスクの鍵は断る）。形は `packages/contract/openapi.json`。

| ルート | 中身 |
|---|---|
| `GET /api/sessions` / `GET /api/sessions/:id` | 一覧（`projectId`・`archived`）と、発言の付いた詳細 |
| `GET /api/sessions/start-folders?projectId=&serverName=` | 会話を始められるフォルダー（登録と、各 worktree の同じ場所） |
| `GET /api/sessions/:id/files?q=` | 会話のフォルダーのファイル名の検索（毎回、起動と同じ確認を通す） |
| `POST /api/sessions/:id/attachments` | 添付（ウィンドウの添付と同じ上限。`~/.azito/attachments/g<世代>-s<id>/` に置く） |
| `POST /api/sessions` | 作成。プロセスは最初の発言で起動する。省ける `requestId`（送る側が作る UUID）を付けると、同じ番号を送り直しても会話は 1 本（`POST /api/threads/:id/conversations` も同じ）。同じ番号でプロジェクト・サーバー・フォルダー・スレッドのどれかが違えば 409 `id_reused`、作った会話がアーカイブ済みなら 409 `request_archived`。まだ発言の無い会話は、今回の許可・モデル・考える深さに合わせてから返す |
| `POST /api/sessions/:id/turns` | 発言。`id` は送る側が作る UUID で、同じ ID は 1 回だけ受け付ける |
| `POST /api/sessions/:id/interrupt` | いまの回を止める（自分で始めた回も）。裏の作業も一緒に止まることがある |
| `POST /api/sessions/:id/terminal` | CLI で開く（新しいウィンドウで `claude --resume`）。もう開いていれば同じ `windowId` |
| `POST /api/sessions/:id/chat` | チャットに戻る。CLI のウィンドウを閉じる。`end`（この会話の claude を終わらせる）と `endSeen`（`terminal_running` の断りの `running`）、`conversation`（`terminal`・`chat`）、`seen` |
| `POST /api/sessions/:id/confirm-stopped` | `unconfirmed_processes` で断られたあと、人が確かめた起動（`launches`。断りの返りのもの）を指定して続ける（何も終わらせない） |
| `POST /api/sessions/:id/background/stop` | 裏の作業を 1 つ止める（`taskId`） |
| `PATCH /api/sessions/:id` | 名前、モデル、考える深さ（次の起動から効く）、許可の方式（その場で効く。効かないときは次の起動から） |
| `POST /api/sessions/:id/archive` | 止まっている会話をアーカイブする |
| `POST /api/sessions/:id/turns/:turnId/resolve` | 途切れた発言を続ける（`continue`）か終える（`end`） |
| `/ws?mode=session&sessionId=` | 書いている途中の文（保存しない） |

`activity` は `waiting`（質問か許可の答え待ち）、`running`（回の途中。エージェントが自分で始めた回を含む）、`background`（裏の作業だけが動いている）、`needs_resolution`、`unreachable`（agent サーバーに届かず、ランナーが作業中かもしれない。戻ればハブからつなぎ直す）、`idle`。

`number` はウィンドウと共通の続き番号（`W-番号`）。ウィンドウの AUTOINCREMENT と同じ `sqlite_sequence` の `windows` 行から取る。作成のときに決まり、変わらない。アーカイブや削除をしても使い回さない。既存の会話には移行（100）で `id` 順に付く。

`/clear` などで会話の ID が変わると、台帳の `harnessSessionId` が追従する。前の ID は詳細の `conversations` に残り、切り替わった発言には `conversation_reset` の印が付く。

会話の本文は DB に写さない。`GET /api/sessions/:id/transcript`（`offset` は続き、`before` は遡り、`conversation` は前の ID）が、会話のサーバー（`local` はハブ、agent サーバーは agent 経由）の、会話の設定フォルダーにある記録を読む。設定フォルダーは台帳から決め、画面からは受け取らない。一度もファイルを確かめていない会話は、記録が無ければ空の応答。確かめたことがあるのに無ければ 404 `conversation_missing`。読めないときは 503 `agent_unreachable`、501 `agent_outdated` / `unsupported_server`、502 `agent_bad_response` / `transcript_unreadable`。

記録を読めた会話は、ファイルがあったと台帳に残す。CLI だけで発言した会話や、最初の回が途中で落ちた会話でも、あとで記録が無くなれば `conversation_missing` になる。画面は `conversation_missing` のあいだ 15 秒ごとに読み直し、出ている本文は消さない。

agent サーバーで設定フォルダーを指定した会話は、agent の `entries-in` / `exists-in` で読み、CLI が知らせずに別の会話へ移っていないかは `meta-in` / `sessions-in` で確かめる（読めるのは `<設定フォルダー>/projects/<フォルダー>/<ID>.jsonl` だけ）。再開や「チャットに戻る」の前の存在確認も同じ口を使う。この口を持たない古い agent では、「無い」とは扱わず `agent_outdated` で止まる。

## スレッドとの関係

どの会話も 1 つのスレッドに入る（`taskId`。スレッドはタスクと同じ行）。

- `taskId` を指定せずに作ると、スレッドも一緒にできる。フォークは元の会話と同じスレッドに入る。ハブの起動時には、スレッドの無い会話（前の版で作ったもの、タスクを消して残ったもの）に 1 本ずつスレッドを作る（アーカイブ済みの会話のスレッドはアーカイブ済み）。ワークフローのステップの会話は、この対象にしない
- プロジェクトのあるスレッドには同じプロジェクトの会話だけ（`task_of_another_project`）。プロジェクトの無いスレッドには、どのプロジェクトの会話も入る。しまってあるスレッドには作れない（409 `thread_archived`）
- スレッドに最初に入った会話が、最初に開く会話になる。ステップの会話はならない
- まとめて進めるが抱えている間、サブスレッドは新しい実行・アーカイブ・削除を 409 `owned_by_batch`（`parentThreadId`）で断る。親のアーカイブと削除は、先にまとめを止めてから進む
- スレッドをアーカイブすると、中の会話は止めてアーカイブする（`sessions.archived_with_thread`）。スレッドの印が外れると、その会話だけが戻る（DB のトリガー。移行 117）。届いていなかった発言は送らず、`broken`（`archived`。送ったが受け取りが分からないものは `delivery_unknown`）にする
- チャットのために作ったスレッドは、最後の会話を `POST /api/sessions/:id/archive` すると一緒にアーカイブする（実行かアクティブなサブスレッドがあれば残す）。最初に開く会話をアーカイブすると、最後に動いた会話に替わる
- 会話のためにできたスレッドの題名は、最初に開く会話の題名に合わせて変わる。利用者がスレッドの題名を変えたあとは変わらない

## フォーク

`POST /api/sessions/:id/forks { requestId, entryUuid, title?, cwd? }` は会話の行を作るだけで、何も起動しない（201、`requestId` が同じなら同じ 1 つ）。`entryUuid` は、現在の会話の記録で回が終わった返事の行（`turnEnd`: `stop_reason` が `end_turn` / `stop_sequence`）であること。`cwd` は同じサーバーの、始められるフォルダーだけ。`GET /api/sessions/:id/fork-preview` は元のフォルダーのコミットしていない変更の件数（数えられなければ `null`）。応答の `forkedFrom`（フォーク先）と `GET /api/sessions/:id` の `forks`（元）で行き来する。

最初の起動は `--resume <元> --resume-session-at <uuid> --fork-session --session-id <新>`。新しい ID のファイルがあれば必ず `--resume` にするので、二度は分かれない。元のファイルが無ければ `fork_source_missing`。最初の回が終わったあと、新しいファイルに `entryUuid` があり、そのあと、この会話の最初の発言か `command` より前に、元の会話の分かれ目より後ろの行（同じ `uuid` の `user`・`assistant`・`tool`・`command`）が写っていないことを確かめる（分かれ目までの行の書き直しは数えない）。元の会話の記録は、この会話の発言か操作の前に別の行があるときだけ、末尾から分かれ目まで読む（見つからず、さらに前があれば全部）。どちらの会話のものとも言えない行（裏の作業の知らせへの返事など）は飛ばす。元の記録を読めない（ファイルが無い・読めない・分かれ目の行が無い）ときは止めず、未確認のままにする（CLI で開くと `fork_unchecked`）。元の行が写っていれば `problem: fork_point_missing` で止め、その回を失敗にする。新しいファイルに `entryUuid` が無いときも止める（回が 1 つも完了していなければ `fork_incomplete`、あれば `fork_point_missing`）。`/compact` のようなコマンドだけの回は、そのコマンドの記録で確かめる。ただし、新しいファイルに `entryUuid` が無く、最初の発言の行がこの会話自身の発言か `command` なら、何も写されていない（フォークを知らない前の版が、空の会話として始めた）とみなして止めない。`forkedFrom.carried` が `false` になり、画面は区切り線に「元の会話は引き継がれていません」と出す。それより前に別の行があれば、今までどおり止める。前の版の CLI のウィンドウで入力した場合は、ハブの記録に発言が無いので、この扱いにならない。確かめる前のフォークは CLI で開けない（`fork_not_started`）。`--resume-session-at` は `claude --help` に出ない引数で、版によって無くなることがある。

スレッドがアーカイブ済みの会話（アーカイブ済みのタスクに付いた会話など）はフォークできない（409 `thread_archived`）。スレッドを戻してからフォークする。

## 前の版に戻す（`azito rollback`）

会話が回の途中か、裏の作業を持つ間は断る。止まっているランナーは、ハブを止めたあと、版を切り替える前に終わらせる。終わらなければ何も変えずにハブを起こし直す。確認はデータベースを読むだけで、上げ直したハブを一度も起動していなくても（前の版が作った会話に番号が無くても）できる。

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

### 預けた答え（5 秒後に送る）

答えをハブに 5 秒預け、その間は取り消せる。対象は、会話の質問と許可の求め（`session_request`）、スレッドの確認と ToDo（`action`）、Wiki の提案（`wiki_proposal`）、タスクの実行の承認（`execution_approval`）、ワークフローの確認と質問（`run_step`）、まとめて進めるの 1 件の確認（`run_item`）。`POST /api/sessions/:id/requests/:requestId/answer` は別の口で、いままでどおりすぐ届く。operator だけが使える（タスクの鍵・会話の鍵・読むだけの端末は使えない）。

| API | 内容 |
|---|---|
| `POST /api/held-answers` `{ id, source, itemId, rev, answer, openedDetail? }` | 預ける。201。同じ `id` の 2 回目は 200（中身が違えば 409 `id_reused`） |
| `GET /api/held-answers` | `held`・`sending`・`returned` の一覧。残りの時間は `remainingMs` |
| `POST /api/held-answers/:id/cancel` | 取り消す。渡し始めたあとは 409 `already_sending` |
| `POST /api/held-answers/:id/dismiss` | 戻ってきたもの（`returned`）を片付ける |

- `id` は送る側が作る UUID。`itemId` は、`session_request` なら `GET /api/sessions/:id` の `requests[].id`、`action` なら確認・ToDo の `id`、`wiki_proposal` なら提案の `id`。
- `run_step` の答えは、確認なら `{ action: 'approve', choice? }` か `{ action: 'reject', comment }`（指示は必須）、質問なら `{ action: 'answer', text }`。`comment` と `text` は空白だけにできず、4000 文字まで。`itemId` と `rev` は `GET /api/waiting-items` が返す。
- `run_item`（まとめて進めるで止まったサブスレッド）の答えは `{ action }`。`remerge`（取り込みで止まった件だけ。もう一度取り込む）、`retry`（新しい試行）、`skip`（とばす）、頼っている件があるときは `skip` の代わりに `skip_dependents`（頼っているものも一緒にとばす）か `skip_unlink`（頼りを外して始める）、`stop`（まとめ全体を止める）。詳細に、頼っている件の名前と、作業フォルダーの続きになるか・コミットしていないファイルの数が出る。とばす・もう一度を選んでも、そのサブスレッドの実行が止まったと確かめられるまでは離さず、新しい試行も始めない（親の進み具合に「サブスレッドが止まるのを待っています」と出る）。
- `wiki_proposal` の答えは `{ action: 'apply', acknowledgeSecrets?, confirmUnseen? }` か `{ action: 'reject' }`。`rev` は提案の `revision`。
- `execution_approval` は、外から来た文を使うタスクの、承認待ちの実行。`itemId` は実行の番号。答えは `{ action: 'approve', fingerprint }`（`fingerprint` は読んだ詳細のもの）か `{ action: 'deny' }`。承認待ちの回ごとに番号を持ち、渡すときに、答えがその回のもので、人が見た依頼と同じかを確かめる。違えば動かさずに `returned`（`changed`）。承認も拒否も、タスクの画面と同じ扱いになる。監査の記録には、預けた端末が残る。
- `rev` は読んだときの中身を表す文字で、預けるときと渡すときの両方で比べる。`action` は `GET /api/actions` の `rev` を文字にしたもの。`session_request` の `rev` は `GET /api/waiting-items` が返す。
- 開いてから答えるもの（一覧の `openFirst`: 許可の求め、`irreversible` の確認と ToDo、秘密らしい文字がある・食い違いが「なし」でない・誰も見ていない自動の更新に重なる Wiki の提案）は、`openedDetail: true` が無ければ 409 `open_detail_first`。
- 1 つのものに預けられる答えは 1 つ（409 `already_held`）。形や選択肢が合わない答えは、預けるときに 400。
- 渡せなかった答えは `returned` になり、理由（`reasonCode`）と答えを持ったまま残る。自動では送り直さない。`dismiss` するか、同じものに答え直すと消える。
- 預けている間に直接答えると、直接の答えが届き、預けた方は `returned`（`already_answered`）。確認と ToDo は、先に答えられていれば `already_answered`、取り下げられていれば `withdrawn`。
- ハブが止まっても預けた答えは残り、起動し直すと（会話の復旧のあとに）渡る。同じ `id` の答えは 1 回しか入らない。更新の確認待ちと、前の版に戻す処理の間は渡さない。
- 渡した・取り消した・片付けたあとは、答えと題を DB から消す。
- 知らせは `held-answer:updated`（`id`・`source`・`itemId`・`state`）。

### 確認と ToDo の答えを会話に渡す

会話が出した確認・ToDo（`actions.session_id` があるもの）は、答えると `answered` になり、ハブが会話に渡して `done`（`delivered_at`）にする（`modules/actions/ActionDelivery.ts`）。文は `answerText.ts`、発言の種類は `kind: 'answer'`、発言の ID は預けた答えの ID（`actions.answer_id`）。画面と会話の名前の扱いは [chat.md](chat.md)。

- **1 回だけ**: その ID の発言がもう記録されていれば送らず、その回の結果を読む。届いたか分からない発言（`delivery_unknown`）は送り直さない。受け取り済みの発言への返事が失敗した（使用量の上限など）ときは、渡ったとする
- **`deliveredAt` は、実行役が発言を受け取った時刻**（道具で読んだときは、読んだ時刻）。受け取ったあと、答えの回が始まる前に切れたときは、`done` のまま `deliveryReason` に理由が付く。会話の画面で「続ける」を選ぶと、答えの文を先頭にして（途切れたことの説明は後ろ）渡し直し、届いたら理由が消える
- **順番**: 会話ごとに、答えた順（`answered_at`、同じ秒は `answer_seq`）に 1 件ずつ。ある会話が待っていても、ほかの会話は進む。文にできない答えや、発言を記録できないまま説明のつかない失敗が 5 回以上・5 分以上続いた答えは、理由を残して `done` にして、後ろへ進む（記録できたかが分からない間は、あきらめない）
- **いつ**: 答えた直後、会話に変化があったとき（すぐ）、30 秒ごと。待ちになった会話は 5 秒後に再び試し、同じ理由が続くと間を倍にする（最長 5 分。会話の数の上限 `too_many_conversations` と `open_elsewhere` は最長 30 秒）。更新のあとの確認が済むまでと巻き戻しの途中は何もしない
- **道具で読んだとき**: `ask_confirm` / `add_todo` が `answered` のものを返すとき、発言がまだ記録されていなければ `done` にして送らない。答えの発言の回がまだ始まっていない（終わってもいない）間は、台帳が `done` でも返事に答えを入れず、「次の発言として送っている途中」と返す。回が始まったあと・切れたあとは読める。なお、道具の返事が届く前に会話が止められると、`done` になった答えが会話に残らないことがある（`ask_confirm` で読み直せる）

`GET /api/actions?state=closed` は、答えた（取り下げた）時刻の新しい順に 100 件まで返す。`threadId` を付けると、そのサブスレッドの分も含む。

`GET /api/actions` の `deliveryReason` は、決まった言葉だけ（題・答え・エラーの本文は入らない）。

| 状態 | 主な `deliveryReason` |
|---|---|
| `answered`（待っている） | `waiting_input`（許可・質問の返事待ち）、`needs_resolution`、`server_unreachable`、`in_terminal`、`archived`、`not_delivered_yet`、`earlier_pending`、`settings_pending` |
| `done` で `deliveredAt` が無い（渡せなかった） | `conversation_gone`、`delivery_unknown`、`archived` や `not_sent_after_break`（記録のあと、`claude` に届く前に切られた。自動では送り直さない。`ask_confirm` で読める）、`harness_unsupported`、`unwritable_answer`、`send_failed` |
| `done` で `deliveredAt` がある（受け取ったあと、回が始まる前に切れた） | `claude_exited`、`runner_lost` |

### 決めてもらうことの一覧

置いてある所（台帳・会話・Wiki の提案・タスクの実行）に関係なく、答えを待っているものを 1 つの一覧で読む。写しは持たず、読むたびに元から集める。operator だけが使える。答えは上の `POST /api/held-answers` で送る。

| API | 内容 |
|---|---|
| `GET /api/waiting-items` | `{ items, held, unavailable, total }`。`items` は古い順に 500 件まで（`total` は全部の数）。`held` は預かり中・送信中・戻ってきた答え。読めなかった元は `unavailable` に名前が入り、ほかは返る。しまってあるスレッド・会話のものは出ない |
| `GET /api/waiting-items/:source/:itemId` | `{ item, detail }`。答えるのに要る中身が全部付く。閉じたものは `open: false`、無ければ 404 |

- 項目には、スレッド（親も）とプロジェクトの名前、`kind`（`confirm` / `todo`）、`openFirst`、`choices` が付く。`choices[].answer` はそのまま送れる（おすすめが先頭）。空なら、開いて答える。決まった選択肢には `labelKey`（`apply` / `reject` / `done`）が付き、画面はそれを画面の言語の文にする。鍵が無いか知らないときは `label` を出す。
- 実行の承認は、いつも `irreversible` で `openFirst`、`choices` は空。詳細は `GET /api/tasks/:id/execution-approval` と同じ内容に、続きの指示の全文（`pendingFollowUpBody`）が付く。秘密は名前だけ。中身を組み立てられないときや閉じたものは `{ error, code }`（承認はできない。拒否はできる）。`code` は `pending_operation_window_missing`（作り直すウィンドウが無い）・`server_unreachable`（サーバーに聞けない）・`manifest_unavailable`（ほかの理由）・`not_pending`。接続の誤りの原文はハブのログにだけ出す。復元を断ったあとの片付けが終わらないときは、戻ってきた答えの理由が `cleanup_pending`（断りは書かれている。もう一度しまうと終わる）。一覧では中身を組み立てない。
- Wiki の提案の「反映」の答えには、いま必要な確かめ（`acknowledgeSecrets` / `confirmUnseen`）が入る。画面は、詳細の `secretFindings` と `unseenChanges` を見せてから反映を選ばせる。
- 一覧（元・番号・`rev` の並び）が変わったときだけ、`waiting-items:updated` を出す。中身は空。

### ワークフローの確認と質問（`run_step`）

**確認**は、定義に `confirm = true` と書いたステップの終わりや、失敗などで人の判断が要る所。**質問**は、エージェントが `step_report` で聞いたこと。どちらも `steps` の実行のもので、しまったスレッドと、止めた・置き換わった実行の分は出ない。

- 並べて頼んだステップの確認は、全員が終わってから 1 件で出る。詳細の `partners` に全員の結果が入る。`reasons`（失敗を越えて進める理由など）が先頭。
- 確認の項目は `titleKey: 'step'` で、`title` はステップの名前。`openFirst: true` なので、詳細を開いてから答える。
- 評価（`kind = "evaluate"`）の確認は、行に答えが無ければ `choice` が要る。詳細の `choices` から選ぶ。
- 質問は `choices` が空で、文で答える。ステップの会話の**許可の求め**は、ここには出ず、`session_request` として 1 回だけ出る。
- 見せた内容と、渡すときの内容が違えば `returned`（`changed`）。もう待っていなければ `already_answered`。
- 預けた側は、答えを書き終えたら「送った」になる。次のステップの準備は待たない。始められなければ、理由つきの新しい確認が出る。
- 実行の写しが信用できないときは、理由（`snapshot_mismatch`）つきの 1 件が出て、答えは断る。実行を止めて始め直す。

#### 「書かない」ステップがファイルを変えたとき

`writes = false` のステップ（評価を含む）の前後で、作業ツリーの HEAD・ブランチ・追跡しているファイルの変更・新しいファイルを比べる。違っていれば、そのステップは確認で止まる。理由の先頭に「書かないステップがファイルを変えた」と、ファイル名（10 件まで）が出る。

**書き込みを防ぐのではなく、気づいて止める仕組み。** このステップの Claude Code にはファイルを書く道具（`Edit`・`Write`・`NotebookEdit`）を渡さないが、試験やビルドに要る `Bash` は残るので、`Bash` からは書ける。ふつうの作業で起きる変更を見つけるためのもので、わざと隠したものまでは見つけない（下の「見つけられないもの」）。作業ツリーの外への書き込みと通信は、見ていない。

##### 何と比べるか

- **承認**すると、変わったまま次へ進み、次の書かないステップは始めるときの状態を取り直す（確認で止まったのが失敗した `on_fail` のあるステップ自身なら、戻らずに次へ進む）。
- ほかの書かないステップが動いている間に変更を承認すると、その時点の状態が基準になる（それまでに動いているステップがした変更も、含まれる）。同じ変更を見つけた行がほかに承認を待っていれば、基準は残す。
- **差し戻す**と、そのステップをやり直す。比べる相手は、変更の前の状態のまま。変更が残っていれば、もう一度止まる。戻せば進む。変更は自動では戻さない。
- 人の確認をはさまずに次へ進む所は、同じ状態を次の書かないステップに引き継ぐ。前のステップが残したプロセスがあとで書いた分も、次の比較に出る。書くステップが始まったら取り直す。
- 人の確認をはさむ所（`confirm = true`、失敗など）は、見ている人が直すこともあるので、取り直す。
- 並んで動く書かないステップは、全部が終わった時点でまとめて 1 回比べる。どのステップが変えたかは分からない。確認は最後に終わったステップに出る。
- 人が同じ作業ツリーを触った分も、ここに出る。

##### 何を見るか

- `.gitignore` などで無視される所は数えない。無視されていない出力（試験の成果物など）を作るリポジトリでは、毎回止まる。
- 新しいファイルは、中身と、実行できるかどうか。symlink は、リンクの文字列そのもの。64 MB を超えるファイルは、中身ではなく大きさ・更新時刻・ctime。
- submodule と、追跡していない入れ子のリポジトリの中は、親と同じ決まりで見る（HEAD・ブランチ・`status`。無視されるものは数えない）。記録されたコミットのまま、ブランチに乗らず、中もきれいな submodule は、取り出していないものと同じに扱う（`git submodule update --init` では止めない）。
- `assume-unchanged`・`skip-worktree` を付けたファイルは、作業ツリーにあるものの中身と、印の一覧を比べる（印があるだけでは止めない）。
- 比べるときに、リポジトリの設定のプログラム（filter・fsmonitor・hook）は起動しない。
- 読めなかったとき（git の失敗、全体で 60 秒を超えた、変わったか新しいファイルが 10,000 を超える、中のリポジトリが 50 を超えるか読めない）は「比べられなかった」として確認で止まる。始める前に読めなければ、ステップを始めない。比べている間に実行を止めると、比較は打ち切る。
- 始める前の状態はハブの DB に持つ（名前と中身の指紋だけ）。ハブを起動し直しても残る。
- `conversation = "run"` で次が書くステップなら、同じ会話に書く道具が戻る（`claude` を起動し直す）。書かないステップの会話に、あとで人がチャットで話しかけても、書く道具は無いまま（「CLI で開く」で端末に移すと、この制限は付かない）。

##### 見つけられないもの

- `.git/info/exclude`・`core.excludesFile`・新しく置いた `.gitignore`（`*`）で隠したもの。
- `core.fileMode`・`core.trustctime`・`core.worktree` などの設定を変えて見えなくしたもの。
- `git replace` で置き換えたもの。
- submodule の `.git` を消したあとの中身（`.git` を消したこと自体は、そのときブランチに乗っていたか、中に変更があれば出る）。
- 人の確認を待つ間の変更。
- `.git` の中（hooks・config など）の変更。hooks と config の指紋は比べない。依存の導入や `git push -u` でふつうに変わり、同じリポジトリのほかのタスクとも共有しているため。
- 名前が UTF-8 でないフォルダーを持つ入れ子のリポジトリの中。

#### ステップの会話からは答えられない

ステップの会話で動く `claude` には、ハブの操作用の鍵（`AZITO_UI_TOKEN`）を渡さない（空にする）。ステップの中から操作用の API は使えず、`AZITO_UI_TOKEN` で API を呼ぶスキルの手順（`issue-default` のタスク登録など）は 401 になる。組み込みのワークフローが使うスキル（planning・implementing・reviewing・testing・pushing）は、鍵を使わない。結果と質問は、会話の鍵で使う `step_report` で返す。

- 人がステップの会話を W 番号で開き、チャットで話すときも、同じ会話なので鍵は空のまま。
- 「CLI で開く」で端末のウィンドウに移しても、鍵は入らない（ウィンドウの環境と、そこで始める `claude` の両方を空にする。ウィンドウの作り直しや、同じウィンドウでの起動し直しでも同じ）。会話の鍵で使うハブの道具（MCP）は、そのまま使える。
- 鍵を渡していた版のハブが起動したステップの会話は、更新のあと、手の空いたところで `claude` を終わらせ、鍵なしで起動し直す。動いている途中の番は切らない。ふつうのチャットは起動し直さない。
- ただし、更新の前に開いて、そのまま動いている CLI のウィンドウは、閉じるか作り直すまで、前の環境（鍵あり）のまま。
- ステップの会話を分けた（フォークした）新しい会話は、ふつうの会話なので鍵が入る。
- これは完全な境界ではない。同じ OS の利用者のプロセスは、ハブの鍵のファイル（`data/ui-token`、`~/.azito/operator.env`、Claude Code の設定の MCP の鍵）を読める。そこまで守るには、実行の隔離が要る。

## ワークフローを始める・止める

ステップが使う実行設定は、設定の「実行設定」で追加・編集・削除します（操作できる端末だけ）。追加の引数の値には秘密が入ることがあるので、一覧には個数だけを出し、値は編集の画面でだけ見せます。

スレッドで `steps` の実行を作る API。operator だけが使える（会話の鍵・ステップの鍵・タスクの鍵・読むだけの端末は使えない）。ただし、通常のチャットの `claude` は UI トークンを持つので（いまの仕様）、この API も呼べる。

| 道 | 中身 |
|---|---|
| `POST /api/threads/:id/workflow-runs/preview` | 何が動くか（ステップ・実行設定・場所・枝）と、始められない理由を返す。始められるときだけ `fingerprint` が付く |
| `POST /api/threads/:id/workflow-runs` | 見せた `fingerprint` と `requestId`（UUID）を付けて始める。中身が変わっていたら 409 `workflow_changed` と新しい preview。同じ `requestId` の送り直しは、始まっている実行を返す |
| `POST /api/threads/:id/workflow-runs/withdraw` | 返事の無かった開始を取り下げる（`{ requestId }`）。始まっていれば `{ run }`、まだなら `{ run: null }` で、あとから届いた開始は 409 `start_withdrawn`。開始の途中なら終わるのを待つ。覚えるのはメモリの中で 1 時間（ハブが止まれば、届いていない要求も切れる） |
| `GET /api/threads/:id/workflow-runs/:runId` | 実行の各ステップの状態（待ち・動いている・確認待ち・済み・失敗・とばした・止めた・動かなかった）、何回目か、頼んだ相手と会話、確認の項目。追加の引数やリポジトリの情報は入らない |
| `POST /api/threads/:id/workflow-runs/:runId/stop` | 実行と、そのステップの会話を止める。作業ツリーと枝は残る。終わっている実行は `ok` |

- 人が、見せられた中身を選んで始めるので、これが実行の承認になる（承認待ちは無い）。依頼文は本文の `request` だけで、スレッドの題や参照先の本文を依頼文にはしない。
- スレッドが外の人の書いた文から出来たもの（`untrusted`）のときは、preview の `externalText` にその題と説明の全部が入り、指紋にも含まれる。サーバーの入力の決まりが `deny` のときは始められない。
- preview は `request` と `workspace` を省ける（依頼文を書く前に、ステップと前の実行の作業ツリー `previousWorktree` を出すため）。`fingerprint` は、両方がそろい、問題が 0 の時だけ付く。始める時はどちらも必須。
- `workspace` は必ず指定する。`new` は実行が自分の作業ツリーを作る。`continue` は、前の実行（Unit の実行も含む）の作業ツリーと枝をそのまま使う。コミットしていないファイルの数が preview に出る。どちらも、何も消さず作り直さない。
- 動くのは、ハブ自身のサーバーだけ（隔離したサーバーとエージェントのサーバーは断る）。ハーネスが `claude` でない実行設定、追加の引数を持つ実行設定、スキルの知らない変数も、始める前に断る。
- 同じスレッドに、動いているか待っている実行（新旧どちらも）、または停止の後片付け中の実行があるときは断る。
- 書いた直後にハブが止まっても、起動のあとに続きから始まる。
- スレッドをしまうと、会話を閉じる前に実行を止める。
- 枝の名前は `git check-ref-format --branch` の決まりで確かめる（`invalid_branch`）。
- `verify = "push"` のステップは、担当が「済み」と報告しても、ハブが確かめるまで済みにしない（下の「push の確かめ」）。実行が終わったとき（`review` か `failed`）にも、そのステップが済んでいて `skipPr` でなければ、作業の枝を頭にした開いている PR を問い合わせ、その枝の先頭が作業ツリーの先頭と同じ時だけ `runs.pr_url` に記録する（「このまま済みにする」を選んだ実行のため）
- **PR の向き先**（写しの `branches.target`）は、スレッドに指定（`target_branch`）があればそれ、無ければ元に選んだ枝（`origin` にあるとき）。`origin` に無い枝・タグ・コミットのときは空で、リポジトリの既定の枝になる。ふつうのワークフロー・まとめ・オートメーションで同じ。Unit の実行は変わらない
- 定義に push するステップ（`verify = "push"`）があるとき、preview の `notices` に、始める前に知っておくことを返す（始めるのは断らない。指紋に入れない。ネットワークに出ない）。`push_no_remote`（`origin` が無いので、そのステップは確認待ちになる）、`pr_not_possible`（`origin` がこのマシンのフォルダー）、`pr_uncertain`（`origin` が、PR を作る道具の相手と確かめられない）、`pr_by_hub` / `pr_by_agent`（PR を作るのがハブか AI か。登録されたリポジトリの鍵がハブにあればハブ）。`skipPr` のときは PR の 4 つは出さない。`origin` が読めないときは何も出さない。リモートの URL は鍵を含むことがあるので、応答にもログにも出さない。
- 人が止めた実行は `status` が `failed` のまま（スレッドをしまうと `archived`）、`stoppedByPerson: true` になる（実行の進み具合・スレッドの `run`・履歴の `run_ended`。判定は、止めたときにステップの行に残る理由）。画面は「止めました」と出し、失敗の印にしない。

始められない理由の主なもの: `thread_archived`・`project_required`・`run_active`・`trust_required`・`outside_project`・`no_base_branch`・`worktree_exists`（`new` で場所がふさがっている）・`branch_exists` / `branch_in_use`・`no_previous_worktree` / `worktree_missing` / `worktree_other_server` / `branch_changed`（`continue`）・`server_unsupported`・`isolated_server`・`harness_unsupported`・`extra_args_unsupported`・`unknown_variables`・`input_policy_deny`。

#### push の確かめ

`verify = "push"` のステップが「済み」と報告すると、行は動いているまま（進み具合の `pushCheck: "checking"`、画面は「push を確かめています」）、ハブが作業ツリーを調べる。`origin` には読むだけ（`ls-remote`）で触る。

1. 作業ツリーが、実行の場所と枝のままか
2. コミットしていないファイルが無いか（数を出す。サブモジュールの中の未追跡のファイルは数えない）
3. 元の枝より先のコミットがあるか。コミットも変更も無ければ「変更が無い」として人に聞く（まとめて進めるサブスレッドは、そのまま済みにして、まとめの行に「変更なし」と出る）
4. `origin` の作業の枝の先頭が、手元の先頭と同じか
5. `skipPr` でなければ PR。**先に、登録したリポジトリの側でその枝の先頭が手元の先頭と同じかを、サービスの API で確かめる**（`origin` の URL の書き方では見分けない）。push の反映の遅れに備え、合わなければ 2 秒・5 秒あけて読み直す。最後まで違う・枝が無いなら、PR を探しも作りもせず人に確認する（枝が無く、リポジトリ自体も読めない時は「鍵と権限」の理由にする）。登録の URL・サービス・持ち主・名前のどれかが始めた時と違う場合も同じ。同じリポジトリの開いている PR があればそれを使う（フォークの同名の枝と、閉じた PR は数えない）。無ければ、登録されたリポジトリの鍵がある時は**ハブが作る**（Unit の push のあとの自動作成と同じ決まり。題はスレッドの題、本文は説明の先頭 500 字、base は取り込み先の指定、無ければ既定の枝）

結果:

- 通れば済み（`confirm = true` のステップは、そのあと確認待ち）。PR の URL を記録する
- 登録の無いリポジトリでは 1〜4 だけで済みにし、「PR は確かめていません」（`pr_not_checked`）を出す。鍵の無いリポジトリで PR が見えない時は、会話に 1 回だけ PR を作るよう伝え、次の報告のあとは同じく「PR は確かめていません」で済みにする
- コミットや push が足りない時は、同じ会話に何が足りないかを 1 回だけ伝える。それでも足りなければ人への確認
- 鍵の無い公開のリポジトリで見つけた PR も同じ先頭の確かめを通し、枝を読めなければ「PR は確かめていません」にする
- 確かめられない時（`origin` を読めない、PR の問い合わせや作成を断られた・届かない、PR の返事に `http(s)` の URL が無い、登録が始めた時と変わった）は人への確認。問い合わせは、通信の失敗・5xx・429 なら 3 回まで試し、1 回は 15 秒で打ち切る。**PR の作成は 1 回の確かめで 1 回だけ**送り、時間切れや失敗のあとは探し直して、無ければ人に確認する。理由には符号だけを残し、git やサービスのエラー文とリモートの URL は、行・ログ・画面・API に出さない

人への確認で選べること（`run_step` の答え）: もう一度やらせる（`reject`、指示を書く）・自分でやったので確かめ直す（`recheck`。会話には伝えない）・このまま済みにする（`approve`。進み具合とアクティビティに「確かめずに済みにしました」が残る）・止める（`stop`）。

確かめは実行の鍵の外で行うので、その間も同じ実行のほかの答えは受け付ける。止めると確かめは打ち切られ（`ls-remote` の git と、サービスへの通信も終わらせる。まだ送っていない PR の作成は送らない）、結果は書かない。ハブが再起動した時は、確かめ中の行を会話に聞き直さず、ハブが確かめ直す。

#### まとめて進める

複数のサブスレッドを順に進めて 1 つの枝にまとめるステップ（`kind = "threads"`）です。画面の「ワークフローを始める」か、API から始めます。

前提:

- 取り込みは、ハブのあるマシンの手元の git で行う。動くのはハブ自身のサーバーだけ
- `writes = true` のステップは、前に `confirm = true` のステップが要る。`threads` のステップは、サブスレッドを進めるワークフローの**どの分かれ道にも** `confirm = true` のステップがあるときだけ、確認に数える。無い・壊れている・一部の道にしか無いワークフローは数えない（定義の読み込みと、写しの読み戻しの両方で確かめる）
- 全件をとばして取り込みが無いときは、まとめのステップの後ろは、ほかの依存先が済んでいても動かさない
- サブスレッドごとの PR は作らない（サブの実行は常に `skipPr`）。PR は、親のワークフローの最後の「PR 作成」で 1 つ
- サブのコミットと取り込みには、リポジトリかハブの git の利用者名が要る（無ければ `merge_check: identity_missing`）

決まり:

- 定義: `workflow`（サブスレッドを 1 件ずつ進めるワークフローの名前）が必須。`target.many = true` のワークフローに 1 つだけ書く。そのワークフローは `input.kind = "request"` で、`threads` を含まないこと。`on_fail` で `threads` のステップやその前へは戻れない
- preview と開始の本文: `items`（`threadId`・`request`・先に終わるもの `after`・`previous`）と `maxParallel`（1〜3）。preview は `batch` に、1 件ごとの依頼文と外の人の文、1 件ずつに使うワークフローと直しのワークフロー（どの層のものか）、下の `resume` と `previous` を返す。問題には、どのサブスレッドのものか `threadId` が付く
- 始められないもの: ハブと別のマシン（`server_unsupported`）・隔離したサーバー・対象が 0 件（`items_required`）・親と違うプロジェクト・別のまとめが持つサブ・しまわれたサブ・実行が動いているサブ・輪になる順番・まとめの中のまとめ。オートメーションからは始められない
- 取り込み（`merge --no-ff`）は 1 件ずつ。サブの作業フォルダーに未コミットの変更がある・枝が違う、親の追跡中のファイルに変更がある・先頭がまとめの知らないコミットにある・git の操作の途中、取り込むと git が黙って失いうるファイル（追跡していないもの・無視したもの）がある、`assume-unchanged` / `skip-worktree` を付けたファイルに編集がある、のどれかなら何もせず人に確認する（`merge_check: …`）。リポジトリのフック・署名・エディター・autostash・rerere は使わない。フォルダーの改名は追わず、改名されたフォルダーに足されたファイルは元の名前の下に残る。取り込みの git が終わったと分からない間は、その件を離さず、60 秒ごとに見直す
- ぶつかったら `merge --abort` して、1 件につき 1 回だけ組み込みの `merge-fix`（`standalone = false`: 単独では始められない）を動かし、2 回目は `merge_conflict`。確認では `remerge`（もう一度取り込む。新しい実行は作らない）を選べる。親の先頭が動いていた時は、表示されたコミットを受け入れたことになる。`merge --abort` が失敗して途中で残ったら `merge_left_in_progress`
- 進み具合（`GET …/workflow-runs/:runId`）の `threads` のステップは、`items` に 1 件ずつの状態（`waiting`・`running`・`merging`・`confirm`・`done`・`skipped`・`carried`・`deleted`）、頼り先、いまの試行、サブの実行、取り込んだコミット、待っている確認（まとめの確認か、サブの実行の確認・質問）、サブの実行のいまのステップ（`current`）、しまわれているか（`archived`）、止まったと分かっていないか（`unstopped`）を返す。親のスレッドのアクティビティには、取り込み・とばし・ぶつかりが残る（`batch_item`）

画面での使い方は [まとめて進める](./batch.md)。イシューからのサブスレッドは `POST /api/threads/:id/subthreads/from-issue { url, title, body }` で、同じイシュー（ホスト・リポジトリ・番号）**から作った**子があればそれを返す（しまわれていれば `archived: true`。短い形 `owner/repo#12` を持つ子も同じイシューとして使い、参照しているだけの子は使わない）。作る子は本文を説明に持つ `untrusted` のスレッドで、実行がまだ無い間は閲覧だけの端末には返さない。候補の一覧は `GET /api/threads/:id/batch-candidates`（git は読まないので、始められるかは preview が決める）。まとめが持つサブスレッドの印は `GET /api/threads` の `batch`。

##### 前の続きから

親を `workspace: "continue"` で始めると、同じ作業ツリーで動いた前のまとめを見て、1 件ずつの扱いを決めます。preview の `batch.previous` は前のまとめの件（状態・依頼文・頼り先）、`batch.items[].resume` は扱い（`verdict`）と、指定すると扱いが変わる `previous`（`choices`）です。`batch.pushes` は、親のワークフローに push するステップがあるかです（まとめの PR はそのステップが作る）。**外す**ときは `items` に入れません。

| 前の様子 | `verdict` | `previous` に指定できるもの |
|---|---|---|
| 済みで、依頼文・ワークフロー・設定が同じ。取り込んだコミットが親の枝にある | `carry`（動かさない） | 省略・`redo` |
| 済みだが、依頼文などが変わった | `carry`（`changed: ["fingerprint"]`） | 省略・`redo` |
| 済みだが、そのあとサブで別の実行がある（`ran_since`）、または取り込んでいないコミットがサブの枝にある（`committed_since`） | `choose` | `carry`・`redo`（必須） |
| 済みだが、取り込んだコミットが親の枝に無い | 取り込みだけで済めば `merge`、そうでなければ `continue` | 省略・`redo` |
| とばした・確認待ち・失敗・止めた・待っていた | `continue`（作業フォルダーが無ければ `new`） | 省略・`continue` |
| 前のまとめに無く、単独で動かした作業フォルダーが残る | `choose` | `continue`（必須） |
| 前のまとめに無く、何も無い | `new` | 省略 |

- `resume.worktree` は、そのサブの枝・元の枝・親に入ることになるコミットの数と、元の枝が親と違う印（`otherBase`）。違っていても断らない
- `resume.laterCommits` は、引き継ぐ件を取り込んだあとに親の枝へ積まれたコミットの数（マージは数えない）。**`git revert` で打ち消してあっても引き継ぐ**ので、数があれば中身を確かめること
- 扱いと、サブ・親の先頭は、写しと指紋に入る。見せたあとで変われば 409 `workflow_changed`
- まとめのステップが始まるとき、引き継ぐ 1 件ごとに、取り込んだコミットが親の先頭からたどれるかを見る。たどれなければ（`merge_check: carried_missing`）、読めなければ（`merge_check: carried_unreadable`）人に確認する。`remerge`（もう一度取り込む）・`retry`（やり直す）・`skip` を選べる
- 前に実行するステップが親の枝に積んだコミットは、受け入れる。ステップの始まりと終わりの先頭を記録してつなぐので、確認を待つ間に人が足した・戻したコミットは受け入れず、取り込みの前に `parent_moved` で確認する。ステップが動いている間に人が足したコミットは、そのステップのものと区別できない
- 順番を待つ間にサブの作業フォルダー（場所・枝・先頭・コミットしていないファイルの数）が変わったら、何もせず人に確認する。取り込みだけの件は `merge_check: sub_changed`（`remerge` はいまの先頭を取り込む）、続きで進める件は `resume_changed`。`retry` はいまの状態のまま進める
- 前のまとめに、終わったと分からないサブや git があれば `previous_batch_unsettled`
- 続きからで作った実行は、前の版に戻すと進み具合が読めない（一覧とスレッドは開ける）

#### ワークフローが残したものの扱い

- `steps` の実行が作った（続けて使った）作業ツリーは、**コミットしていない変更（未追跡のファイルを含む）があるか、確かめられない間は、消さない・作り直さない**。ブランチに乗っていない（detached）ときも残す。枝は、どの場合も自動では消さない。
  - 無視されている（`.gitignore` の）ファイルが個別にある（`.env` など）ときと、`assume-unchanged`・`skip-worktree` の付いたファイルがある（sparse checkout を含む）ときも残す。まるごと無視されているフォルダー（`node_modules/`・`dist/` など）だけなら、作り直せるものとして片付ける。ただし、中に別の作業ツリー（どの深さでも）や、別の git リポジトリ（無視されているフォルダーそのものか、そのすぐ下）があれば残す。それより深いリポジトリは調べない。タスクを削除する時は、何もしていないステップの会話のプロセスを先に終わらせる（会話は残る）。Windows では、どれかのプロセスが開いているフォルダーは、数秒待ってから、消さずに理由を返す。作業ツリーを作り終えた記録の前にハブが止まった場合は、書いておいた予定の枝と git の一覧が合えば、このスレッドの作業ツリーとして扱う。
  - 前の実行の枝が残っていて、そこにコミットが無ければ、消さずに、基準の枝の今の位置まで進めて使う（作業枝の名前を指定したときは、その枝をそのまま使う）。コミットがあれば、始める前に理由を出す（別の作業枝の名前を選べば始められる）。
  - サーバーの登録が無くて作業ツリーの場所を確かめられないタスクは、409 `worktree_unverifiable` のあと、確認して消せる（`?forgetWorktree=true`。場所にあるものは触らない）。
  - `steps` の実行が動いているサーバーは、登録を削除できない。プロジェクトを消している間は、そのプロジェクトでは何も始められない（409 `project_closing`）。
  - スレッドをしまう（サブスレッドを含む）: 変更が無ければ作業ツリーだけを片付ける。残したものは、返事の `keptWorktrees` に理由つきで入る。戻したあと `continue` で続けられる。
  - タスクを消す: 変更があれば 409 `worktree_has_changes` で、タスクも消さない。
  - Unit の実行（実行・承認・続きの指示・やり直し・復元）: 作業ツリーがある間は 409 `steps_worktree_kept`。作業ツリーを片付けたあとも、Unit の実行は前の実行の場所と枝を引き継がず、ワークフローが使った枝を作り直さない。
- 止まったと確かめられない会話がある間は「動いている」とみなす。`stop` は 409 `steps_still_running` と残っているものを返し、もう一度の `stop` で止め直す。その間は、新しい実行（新旧どちらも）・タスクやプロジェクトの削除・しまう操作を断る。ハブを再起動しても同じ。
- ステップを会話に渡す前に、作業ツリーの場所・リポジトリ・枝が始めた時のままかを毎回確かめる。違えば渡さず、確認として理由を出す。**同じ実行のステップが枝を替えた場合も同じ**で、次のステップは人の確認で止まる。
- 同じ枝を 2 つの実行に使わせない（`git worktree add --force` は使わない）。後から来た方は、最初のステップの確認に `branch_in_use` が出る。

## 裏の作業

`run_in_background` のコマンドなどは、発言が完了したあとも動き、終わると `claude` が自分で次の回を始める。動いている間は、無活動でも終わらせない。終わりの無いもの（開発サーバーなど）は勝手に終わらせず、`background` に出して、止める操作を用意する（使う人が頼んだ作業を黙って消さないため）。裏の作業がある間はアーカイブできない。設定を変えたあとの発言も、止めるまで断る。例外は、ハブが 24 時間つながらないときで、いまの回を終えたら裏の作業ごと終わり、次につながったときに発言へ `background_ended` の印を付ける。

## 予約

`claude` の予約（`CronCreate`・`ScheduleWakeup`）は、ランナーが出力の `tool_use_result` から写して持つ（正は `claude`。`CronList` の結果が来たら全件を置き換える。Wakeup も別の ID・同じ時刻の 1 回きりとして出るので、二重に数えない）。`background` には混ぜず、会話の `schedules` に出す。

| 予約 | 起動し直し（`--resume`） | 数えなくなるとき |
|---|---|---|
| 繰り返しの `CronCreate` | 残る | 削除、作成から `maxAgeMs` |
| 1 回きりの `CronCreate` | 残る | 発火、時刻の 10 分後 |
| `ScheduleWakeup` | 消える | 発火、時刻の 10 分後、`stop` |
| `/clear` より前の予約 | 消える（`/clear` した会話を再開したとき） | 上と同じ |

- 発火は、予約で始まる回の `command_lifecycle`（`state: started`、`wakeup_source`）で知る。`loop_wakeup` は Wakeup を外し、`schedule_wakeup` は 1 行につき、時刻が来た（2 分前以内を含む）1 回きりのうち、いちばん早い 1 つを外す（時刻の来た繰り返しがあるときは、まだ時刻の来ていないものは外さない）。この行を出さない古い `claude` では、自分で始まった回の `init` から推し量る
- 予約があるランナーは、無活動でも、場所を空けるためでも終えない。`shutdown` の `ifIdle` は予約では断らない（設定の変更とロールバックで終えられる）
- 一覧は会話のフォルダーの `schedules.json` に書き、同じ会話 ID を再開するランナーが読む。起動し直しで失う分は `schedules_lost` の印にする。読めないときは `schedules_unreadable` の印を付け、「予約なし」とみなさず、最後の動きから 24 時間は終わらない
- 一覧には書いたランナーの番号（`instance`）も控える。そのあとに別のランナーが動いていたら（`schedules.json` を知らない前の版に戻して使ったあと）、一覧が空でも「分からない」で始め、載っている予約は出したまま、次の `CronList` まではランナーを残す理由にしない（`instance` の無い一覧は下の別の扱い）。何も起こせなかった起動は数えない。`instance` の無い一覧（v0.15.0-rc.1 が書いたもの）は、ファイルの更新時刻より後に始まったランナーがあるかで見分ける（どのランナーも起動のときに一覧を書くので、無ければ最後のランナーが書いたもの）。こちらは時計が戻っただけでも同じ形になるので、「分からない」と出すだけで、載っている予約はランナーを残し続ける（消された予約が場所を使うことがある。`claude` が一覧を出せば直る）
- 消える予約がある間は、設定を変えても起動し直さず、発言をいまの設定で届ける（許可を厳しくする場合を除く）
- 許可の変更は、ランナー（`welcome.features` の `permission_mode`）を通して `claude` に `set_permission_mode` を送り、すぐ適用する。できないとき（古いランナー、`error`、10 秒で返らない）は、確認なしへの変更なら上の決まりのまま待ち、それ以外は手が空きしだい起動し直す
- 起動し直す前に、起動できるかを確かめる。終えたあとの起動に失敗したら `schedules_stopped` の印を付ける
- サブエージェントの `CronCreate` / `CronDelete` / `ScheduleWakeup`（出力に `tool_use_result` が無い）と、結果が 2 つ以上の行は、本体の `CronList` が来るまで「分からない」にする
- 持ち主の世代が変わった（CLI との受け渡し）あとの最初の起動は、一覧が空でなければ「分からない」で始める。そのときの項目は表示には残すが、`CronList` まで、終了の判断には「分からない」の 24 時間だけを使う
- フォークの最初の起動は、同じマシンのほかの会話の `schedules.json` から元の会話のものを探す（本物の `claude` は元の予約を同じ ID で写す）。予約があれば「分からない」で始めて `schedules_copied` の印を付ける。元の一覧が「分からない」・読めない・見つからない（そのあとアーカイブや `/clear` をした、など）ときは、印を付けずに「分からない」で始める。予約が無いと分かっているときだけ、無しで始める
- `schedules.json` を書けないときは、会話を止めずに書き直し続け、`schedules_unsaved` の印を 1 回付ける（古いファイルは消す）
- アーカイブと「CLI で開く」は、予約（分からないを含む）があると `schedules_active` で断り、`endSchedules: true` で通す。裏の作業の断り（`background_running`）が先
- CLI のウィンドウを作れないのが mux のためのときは、`app_control_blocked`（Windows のアプリの制御が misao を止めている。ハブのローカルサーバーは、失敗した時点で Windows に聞いて確かめる）か `mux_unavailable`（それ以外。確かめられないときも）を返す
- CLI に渡すとき、ハブは会話の記録の終端（`sessions.cli_record_offset`）を控える。チャットに戻すとき、そこより後（別の会話に替わったときは全体）に `CronCreate` があるか、記録を読めなければ、`sessions.schedules_unknown` を立てる（`scheduledInRecord.ts`）。次に起動するランナーに渡し、ランナーは一覧を「分からない」で始める。予約があるまま CLI に渡したときも、同じ印を立てる（戻してから次の起動までの間も「分からない」を出す）。窓を開き直せずにチャットへ戻るときも、記録を調べる。会話の ID か設定フォルダーを書き換えるときは、同じ書き込みで `cli_record_offset` を 0 にする。前の版はこの列を知らずに会話を書き換えるので、どの会話の位置かを `cli_record_conversation` に控え、いまの会話と違えば 0 とみなす。v0.15.0-rc.1 から CLI で開いたまま上げた会話は、予約を消しただけでも「確認できません」と出ることがある（予約は消えず、`claude` が一覧を出せば直る）
- 印は、それを受け取れるランナー（`welcome.features` の `schedules_unknown`）につながったら下ろす。持たないランナー（更新前の agent）では残し、`schedules_uncounted` の印で知らせる
- `schedules_unknown` を持たないランナー（前の版から動いたままのもの）の予約は、一覧に何が載っていても 0 件とは扱わず「確認できません」にする（載っている予約は出したまま）。表示だけでなく、空きを作るための終了の対象から外し、CLI で開く・アーカイブの前には確認を出し、フォークにも引き継ぐ。前の版に戻すときの停止は、今までどおりランナーの返事をそのまま見る
- ハブが終了を頼んでいないのに、予約（分からないを含む）を持ったランナーか `claude` が終わったら、同じ印を立てる。CLI の窓を開けずにチャットへ戻ったときは `schedules_stopped` の印も付ける
- ハブが切れて 10 分後からは、予約で始まった回の質問と許可の求めを断り、次につながったときに `request_refused` の印を付ける

## 送達

1. 発言は、`session_commands` に記録してから送る
2. ランナーは ID を書いてから `claude` に渡し、受領を返す。同じ ID は 2 度渡さない
3. 受領の無い発言は、`claude` に渡っていないと分かる場合だけ送り直す
4. 発言と中断は受け付けた順に送る。前のものの扱いが決まるまで、新しい発言は送らない。中断は対象の発言とランナーに結び付け、届くか失効する（あとで別の発言を止めない）
5. 渡せたか分からないときは送り直さず、`broken`（途切れ）にして、利用者が選ぶまで次の発言を受けない

## 会話どうしの連絡

ヘッドレスの会話の agent 同士、および端末のエージェント（Claude Code / Codex / 自動で知らせが届かない `generic` などのハーネス）のウィンドウが、会話の番号（`W-n`）で連絡を送り合う。連絡は別の会話の agent が書いたもので、利用者の発言でも許可でもない。`message_read` と端末のコマンドの `read` は固定の `notice` を返し、知らせの本文にもそう書く。端末のエージェントには本文を知らせに入れず、端末に打ち込まずに渡す（入力欄の書きかけは消えない）。

台帳は `conversation_messages`。1 件は `id`・`threadId`（交換の最初のメッセージ）・`replyTo`・送り主と届け先の正規の番号（`fromNumber` / `toNumber`）・送った時点の送り主の名前（`fromName`。名前が無ければ `W-n`）・本文・知らせの command ID（`noticeId`）・状態（`state`）・理由（`reason`）・時刻、そしてどの経路で届けたか（`notifiedVia`: `chat` か `terminal`。それより前の行は `null`）を持つ。連絡の設定は会話（`sessions.messaging_enabled`）と端末のウィンドウ（`windows.messaging_enabled`）に別々に持ち、既定は無効。両方が有効なときだけ送れる。

端末のエージェントは MCP の代わりに、ハーネスの `azito-message.mjs`（スキル `/azt-message`。`docs/{ja,en}/harness.md`）で相手の一覧・未読の確認（`inbox`）・送信・受信・返信を行う。

### 番号

- 番号は `W-<1 以上の整数>`（`^W-[1-9][0-9]*$`）。`sessions.number` を先に引き、無ければ `windows.id` を見る（番号は `windows` の AUTOINCREMENT を `sessions` と共有する）
- `sessions.window_id = windows.id` のウィンドウ（CLI で開いた会話）は、その会話の正規の番号（`sessions.number`）に寄せる。ほかのウィンドウは端末ターゲット
- アーカイブ済みの会話は `conversation_not_found`
- 端末の会話をチャットに移すと（`session_windows`）、前のウィンドウの番号はそのチャットを指す。台帳の `fromNumber` / `toNumber` は移すときに新しい番号へ付け替え（`requestedToNumber` は書かれたまま）、移すのをやめたら戻す。連絡の設定も引き継ぐ。1 つのウィンドウから 2 回移した場合は、移している間も含めて最初のチャットを指す（台帳と連絡の設定を受け継ぐのも最初のチャット）。ウィンドウの `messaging_enabled` は移すときに 0 にする。そのウィンドウの番号の `overview` は `available: false` で相手なし、`PUT /api/messages/enabled` は 404 `conversation_moved`。残ったウィンドウでの `whoami` は 404 `conversation_moved`。移している途中の知らせは `conversation_moving` で待つ
- `message_peers`・`GET /api/messages/peers`・`azito-message.mjs peers` が返す `number` は `W-n` で、そのまま送り先に渡せる。`message_send` などは `^W-[1-9][0-9]*$` の形だけを受け付ける

### 相手の一覧

連絡を受け付けられるほかの会話を、番号・`kind`・名前・プロジェクト・活動・`harness`・`wakes` で返す。`kind` は `chat`（ヘッドレス。CLI で開いた会話も chat として 1 回だけ）か `terminal`（端末のエージェントのウィンドウ）。`harness` は `claude` / `codex` / `generic`（chat は `claude`）。`wakes` はハブが自動で知らせを届けられるか（ヘッドレスの chat は `true`、CLI で開いた会話と端末のウィンドウは `wakePathOf` が非 `null` のとき `true`）。端末のウィンドウは `canMessage`（後述）を満たすものだけを返し、`activity` は `null`。`generic` など `wakePath` の無いウィンドウも一覧に含まれ、`wakes: false` になる。自分の番号は含めず、連絡の設定が無効な自分には空を返す。MCP の `message_peers` と API の `peers` は同じ一覧を返す。

### MCP の 4 つの道具

送り主と読み手は鍵の会話（`access.sessionId`）で決まり、引数では受け取らない。チャットと CLI のウィンドウの `claude` に、ほかのハブの道具（`wiki_*`）と同じ MCP の鍵で渡す。端末のエージェントはこれらではなく `azito-message.mjs` を使う。

| 道具 | 引数 | すること |
|---|---|---|
| `message_peers` | なし | 連絡を受け付けるほかの会話（両方有効。`canMessage` を満たす端末のウィンドウを含む）を `number`・`kind`・`name`・`project`・`activity`・`harness`・`wakes` で返す |
| `message_send` | `to`・`text`・任意の `id`（UUID） | 台帳に `pending` で書く。本文は 1〜64,000 文字。自分自身へは `to_self`。`{ id, state, wakes }` を返す |
| `message_read` | `id` | この会話に届いた連絡を読む。`from`・`sentAt`・`replyTo`・固定の `notice`・`text` を返す |
| `message_reply` | `id`・`text`・任意の `newId`（UUID） | 届いた連絡へ、同じ交換（`threadId`）のまま送り主に返す。`{ id, state, wakes }` を返す |

- 送る・返すの `id` は冪等。同じ `id`・同じ内容なら既存の `{ id, state, wakes }` を返し（`wakes` は現在の届け先が自動で知らせを受け取れるか）、別の内容なら 409 `id_reused`
- `wakes` が `false` の相手には自動で知らせが届かない。連絡は台帳に `pending`（`no_wake_path`）のまま残り、相手が `inbox` で見て `read` するまで待つ（`wakes` は端末のハーネス・届け先が変わると変わる）
- 引数の形が違えば（`to` が `W-n` でない、本文が 1〜64,000 文字の外、`id` が UUID でないなど）`invalid_input`
- 相手がアーカイブ済み・無いときは `conversation_not_found`、どちらかの会話が無効なら 409 `messaging_off`、別の内容に同じ `id` を使えば 409 `id_reused`。届いた連絡を読めるのは受け取った会話だけで、ほかは `message_not_found`
- `message_read` は、読み手が連絡を初めて読んだときに `pending`・`notified`・`failed` のいずれでも `read` にする

### 端末のエージェントの起動と有効化

連絡の対象になる端末のウィンドウは `canMessage` で決める: ハブと同じホストの Linux の server（`local`）で、タスクのウィンドウ（`owner_type = 'task'`）でなく、エージェントのいるハーネス（`harnessOf(workerType)`: `claude`・`codex`・`generic`）のもの。シェルだけのウィンドウ（`worker_type` が無い）や未知のハーネス、Windows・macOS、エージェント / SSH サーバーのウィンドウ、タスクのウィンドウは対象外（`terminal_not_supported`）。

自動で知らせを届ける経路（`wakePathOf`）は `canMessage` のうちハーネスが `claude`（`claude_socket`）か `codex`（`codex_queue`）のときだけ。`generic` は `wakePath` が `null` だが `canMessage` は `true` で、`no_wake_path` として台帳に残る。`peers` は `canMessage` を、配達（`TerminalCarrier`）と起動引数の判定は `wakePathOf` を使う。

端末のウィンドウの Claude Code は、連絡を有効にして起動すると、起動引数に `--settings '{"crossSessionInbound":"accept"}'` を 1 つ受け取る（この設定が既にある起動には重ねない）。付けるのは `wakePathOf` が `claude_socket` のときだけで、Windows・macOS・エージェントのサーバーでは付けない（Windows で CLI から開く・復元することが壊れないようにするため）。判定は `cliLaunch`・`buildRespawnLaunch`・`launch-agent` で同じものを使う。`--settings` が既にあるかは、引数の配列なら各要素を直接見て、文字列なら `splitCommandLine` と同じ分け方で語に分けて見る。引用符付きの `'--settings'` も見つけ、語に分けられない文字列のときは重ねて付けない。無効なウィンドウの起動引数は変わらない。動いている Claude Code は起動時にしか設定を受け取らないため、`PUT /api/messages/enabled` の `restartNeeded` は、`wakePath === 'claude_socket'` の端末のウィンドウまたは CLI で開いているチャットで、無効から有効に変わったときだけ `true` になる（ヘッドレスの会話・Codex のウィンドウ・すでに有効なものへの操作では `false`）。無効にすると `restartNeeded: false`（その場で配達を止める）。

ハブは知らせを書く前に、相手の `claude` のプロセスの引数（`/proc/<pid>/cmdline`）にこの設定（`--settings` の JSON の `crossSessionInbound: "accept"`）があるかを確かめる。無ければ何も書かず、`later`（`restart_needed`）にする。連絡を有効にする前から開いている端末に、承認のダイアログを出さないためで、開き直すと届く。**自分の `settings.json` だけで `crossSessionInbound` を許可している端末や、`--settings <ファイル>` で起動した端末には、自動では届かない。** 届かない間も連絡は台帳に残り、`inbox` と `read` で今までどおり読める。引数が読めないときは `claude_not_verified`。自分の `--settings` があって受け取りの設定が無い端末は `own_settings` にする（開き直しても AZITO は設定を足さないので、「相手の会話で『連絡を読んで』と頼んでください」と出す）。

Codex のウィンドウには起動引数を足さない（`codex queue` で動いている会話に外から渡せる）。有効にすると `restartNeeded: false` で、配達待ちがあればすぐに配達を試みる。

**注意**: この設定を付けた Claude Code は、同じ OS ユーザーのほかの Claude Code セッションから、確認を取らずに inbound の連絡を受け取る。連絡を有効にするウィンドウは、同じユーザーの端末で動く Claude Code を信頼できるものだけにする。

### 配達

1. `message_send` / `message_reply` は台帳に `pending` で書くだけで、配達は dispatcher が行う。`NoticeRouter` が、端末のウィンドウと CLI で開いた会話を端末向けの配達（`TerminalCarrier`。`wakePath` で `ClaudeSocketWaker` / `CodexQueueWaker` を選ぶ）へ、それ以外のヘッドレスの会話をチャット向けの配達（`ChatNoticeCarrier`）へ振り分ける
2. ヘッドレスの会話: dispatcher は受け取る会話ごとに古い順に連絡を取り出し、知らせの固定文（送り主の `W-n` とメッセージの `id` だけで、本文は入れない）を、その会話の `SessionService.send` へ `kind: 'notice'`、command ID に `noticeId` で渡す。利用者の発言と同じ記録・受領の経路なので、ハブが途中で落ちても同じ知らせを 2 度渡さない
3. 起動のきっかけは、会話が変わった知らせ（`SessionEvents`。ただしその会話宛ての `pending` があるときだけ）と、30 秒ごとの確認。`later` を返した相手には少なくとも 5 秒空けてから次を試し、その間の変化はまとめて次の 1 回で見る（落とさない）。`terminal_not_supported` と `no_wake_path` は再試行のタイマーに載せない。`reason === 'no_wake_path'` の `pending` は、いまのターゲットに `wakePath` が付いたとき（ウィンドウのハーネスが替わったとき）だけ次の `kick()` / `drainTarget()` で再び配達を試す。ハーネスが替わった直後の即時の再試行はせず、次の `kick`（最大 30 秒）で見直す。`no_wake_path` の `pending` が 60 秒の見張り・件数の上限・30 秒ごとの確認で `failed` や `read` に変わることはなく、ほかの会話への配達も遅らせない
4. ヘッドレスの相手が回の途中でも、発言と同じ経路で受け付ける。今は受け付けない事情（`earlier_pending`・`open_elsewhere`・`trust_required` など）は `later`、もう届かない事情は `failed`

#### 端末のエージェントへの配達

ハーネスごとの届け方:

| ハーネス | `wakePath` | 届け方 | 起動引数 |
|---|---|---|---|
| Claude Code | `claude_socket` | Claude Code の messaging socket に 1 行の JSON を書く | 連絡を有効なら `--settings '{"crossSessionInbound":"accept"}'` を足す |
| Codex | `codex_queue` | `codex queue --thread <会話の ID> --message <知らせ>` を起動する（シェルなしの引数配列） | 足さない |
| 自動で届かないハーネス（`generic` など） | `null` | 届けない。台帳に `pending`（`no_wake_path`）で残り、相手が `inbox` で見て `read` する | 足さない |

共通の確認（`TerminalCarrier`）:

- 対象は `canMessage` を満たすウィンドウ。そのうち `wakePath === null` のウィンドウ（`generic` など）は `later`（`no_wake_path`）のまま台帳に残り、再試行のタイマーに載せない（`wakePath` が付けば再び試す）。`canMessage` を満たさない端末のウィンドウ（シェルだけの窓、agent / SSH サーバー、Windows、macOS、タスクのウィンドウ、未知のハーネス）は `later`（`terminal_not_supported`）のまま台帳に残る
- 同じ `agent_session_id` を持つウィンドウの行がほかにもあるときは、渡さずに `later`（`session_ambiguous`）にする（CLI で開いた会話では、そのウィンドウの `harness_session_id` と、使う会話の ID のどちらかを持つ別の行を見る）
- 会話の ID が無いウィンドウは、`claude_socket` なら `later`（`claude_not_running`）。`codex_queue` は下の「Codex への配達」のとおり `codex queue --help` のあとに相手を決め、動いている会話が無く記録も無ければ `later`（`agent_not_running`）
- 書く・起動する前に、チャットに渡し済みか（`commandState(noticeId)` が `received`。ハブが `claude` に渡したあと台帳を書く前に止まった場合）を見る。渡し済みならソケットには書かず、`notified`・`notified_via = 'chat'` にする（台帳に書けなければ `later` の `ledger_error`）
- CLI で開いた会話は、その会話の CLI 側の ID（`cli_session_id`、無ければ `harness_session_id`）と設定フォルダー（`cli_config_dir`、無ければ `config_dir`、無ければ `~/.claude`）を使う。知らせの文は MCP の `message_read` を案内する（CLI の Claude Code には MCP がある）。端末の Claude Code のウィンドウは `agent_session_id` と `claude_config_dir`（無ければ `~/.claude`）を使う。端末のウィンドウへの知らせには、ハブが知っている `azito-message.mjs` の場所（`local` は配布物・チェックアウトの `harness/bin/azito-message.mjs`）を採った、そのまま実行できる `node "<その場所>" read <id>` を書く。場所が分からないときや引用符で安全に書けないときは `/azt-message` スキルの名前を書く
- 届けられないときの警告は、相手ごとに理由が変わったときだけ出す（同じ相手・同じ理由を再試行のたびに出さない）。届いたら解除する

##### Claude Code への配達（messaging socket）

- Claude Code が `<設定フォルダー>/sessions/<pid>.json` に書くセッションの記録を読み、`sessionId` が会話の ID と一致する候補だけを見る。読めない・途中の JSON、64 KiB を超えるファイル、シンボリックリンクは読まずに飛ばす。フォルダーの一覧から名前で推測はしない
- 候補は、プロセスが生きていること（`/proc/<pid>/stat` の状態が `T` や `Z` でない）、その記録の `procStart` が `/proc/<pid>/stat` の 22 番目（開始時刻）と一致することを確かめる。確かめられない候補（`procStart` や `/proc` が読めない）は使わず、ほかに有効な候補が無ければ `later`（`claude_not_verified`）。Linux 以外のハブも `claude_not_verified` で後回しにする
- ソケットの親フォルダーがシンボリックリンクでないディレクトリで、このハブの利用者（同じ uid）のものであること、ソケットがシンボリックリンクでないソケットで、同じ uid のものであることを `lstat` で確かめる。ソケットは Claude Code の記録にある絶対パスだけを使う
- 有効な候補がちょうど 1 つなら、つないでから、書く前に台帳を `notified`・`notified_via = 'terminal'` に確定する。確定できなければ（例外や 0 件更新）ソケットには何も書かずに `later`（`ledger_error`）にする。確定できたら、そこへ 1 行の JSON（`{"type":"user","msg_id":<noticeId>,"uuid":<noticeId>,"priority":"next","message":{"role":"user","content":<知らせの文>}}`）を書く。本文は含めない。`CLAUDE_CODE_MESSAGING_TOKEN` は使わない。接続から書き終わりまで 5 秒で打ち切る
- 候補が 0 なら `later`（`claude_not_running`）、2 つ以上なら `later`（`session_ambiguous`）。接続や書き込みが始まる前の失敗は `later`（OS のエラーコード、または `socket_error` / `socket_closed` / `timeout`）にして、あとで試す。確定したあとの失敗・タイムアウト・切断は、書き始めたかどうかにかかわらず届いたものとして扱い、`pending` には戻さない（読まれなければ 60 秒で `unread_in_terminal` が付く）。同じ知らせを 2 度書かない
- 検証してから接続するまでの間にソケットが差し替えられる隙間は残る（Node に `connectat` が無い）。持ち主の確認で狭め、知らせに本文を入れないことで、差し替えられても本文は渡らない。別の会話のソケットへは書かない

##### Codex への配達（`codex queue`）

- 相手を決めるのは最後、つまり `codex` を探し、`codex queue --help` を確かめたあと。ウィンドウの行・連絡の設定・ほかのウィンドウとの重複もそのとき読み直してから台帳を確定し、`codex` を起動する。`--help` を待つ間に会話が替わっても、前の会話へは渡さない
- 動いている Codex の会話は、Linux のハブ自身のウィンドウだけ、1 番目のペインのプロセスから子孫を幅優先でたどり、**最初に見つかる `codex`** を窓の Codex とする（`/proc` を読める Linux のローカルサーバーのみ）。見分けは、プロセスに渡された引数（`/proc/<pid>/cmdline`）の、プログラムの位置だけで行う: `codex` そのもの、または `node …/bin/codex`（npm で入れたもの）。シェル・エディター・AZITO の supervisor の引数に `codex` とあっても数えず、その下を探す。`exec`・`app-server` など、端末の会話でないサブコマンドは窓の Codex と数えず、それしか無ければ `later`（`agent_not_verified`）にする。その下はたどらないので、窓の Codex がシェルから起動した `codex exec` や、`codex app-server` は調べない。npm で入れたものは、`node …/bin/codex` と、その直下の本体を 1 つとみなす。そのプロセスが開いている rollout ファイルを見て決める。Codex は起動中いまの会話の rollout を開いており、`/new` のあとに発言すると新しい rollout も開く。開いている rollout を `CodexTranscriptSource.classifyCodexRolloutFile` で「本体 / サブエージェント / 分からない」に分け、サブエージェント（`thread_source: 'subagent'`・`source` の `subagent`・`parent_thread_id`）を除き、**最後に書かれた本体**をいまの会話とする
  - `codex` は動いているが、開いている rollout が無い（サブエージェントのものを除いて無い）→ `later`（`agent_not_running`）
  - 候補に「分からない」rollout が 1 つでもある（先頭の行が読めない・途中まで・大きすぎる、JSON や `session_meta` でない、開いていた rollout が `(deleted)` になった、一覧のあとの `stat` で消えていた）→ `later`（`agent_not_verified`）にして台帳を確定しない。前の会話（記録の `agent_session_id`）は選ばない
  - `codex` が動いていない（ペインやウィンドウが閉じている）→ 記録の `agent_session_id` を使う（開き直したときに届く）。その ID が UUID でないとき、または rollout ファイルが見つからないときは `later`（`agent_not_running`）にして台帳を確定しない。rollout はトランスクリプトと同じ `CodexTranscriptSource.findSessionFile` で `<CODEX_HOME か ~/.codex>/sessions` から探す。ハブの環境の `CODEX_HOME`（無ければ `~/.codex`）を正とし、ウィンドウの Codex が見る場所とそろえる。ずれると `agent_not_running` のまま残るので、シェルのプロファイルだけで設定している場合はハブの環境にも渡す
  - プロセスや開いているファイルを調べられない（Linux 以外のハブ、ウィンドウ・サーバー・ペイン・プロセス一覧・`/proc` が読めない）→ `later`（`agent_not_verified`）。推測では渡さない
  - 見つけた会話が記録と違えば、その会話へ渡し、`agent_session_id` も直す（`windowRepo.update` で保存したペイン配置の 1 番目もそろえるので、開き直すと新しい会話が再開される）。別のウィンドウがその会話を持っていれば渡さず `later`（`session_ambiguous`）にし、記録も変えない
  - `/new` のあと最初に発言するまでは開いている rollout が前の会話のままなので、知らせは前の会話に届く。その知らせが 60 秒読まれなければ `unread_in_terminal`（「端末で未読」）が付く
  - Codex 0.164.0 以降の既定の起動は常駐プロセス（`codex app-server`）を使うため、その窓には配達しない（窓の Codex 本体だけを見るため届く対象がない）。`codex --no-daemon` で起動した窓には届く。AZITO が開く窓は #944 で扱う
- `codex` の実行ファイルは、ウィンドウの起動と同じ最小環境（`CodexExecClient` と共有する `buildCodexEnv` の許可キーだけ。`CODEX_HOME` はハブのローカル設定から決め、`AZITO_*` やハブの鍵は渡さない）の `PATH` から探す。ハブの `PATH` の `codex` を使うので、ウィンドウで動いている Codex と違う版になりうる。版をそろえるには、ウィンドウを起動するシェルとハブの `PATH` をそろえる。起動には `PATH` で見つけたパス（`candidate`）を使い、シンボリックリンクの先（`realpath`）と更新時刻は結果を覚えるための鍵にだけ使う（mise・Volta のように起動した名前で振り分けるものがあるため）。リンクの先だけが替わったとき（nvm やパッケージの更新）も鍵が変わるので確かめ直す。見つからなければ `later`（OS のエラーコード。例: `ENOENT`）
- `codex queue --help` を 5 秒・出力 64 KiB の上限で 1 回だけ確かめ、結果（使える / 使えない）を実行ファイルの `realpath` と更新時刻の組で覚える。同じ組の確認が重なったときは 1 回の確認にまとめる。結果を覚えるのは終了コード 0 のときだけ。標準出力に `--thread` があれば使える（`available`）として覚え続ける。終了コード 0 で `--thread` が無ければ `queue` を知らない版（`queue` をプロンプトとして受け取り、一般の使い方を出して 0 で終わる）なので `later`（`agent_outdated`）にし、5 分だけ覚えて 5 分たったら確かめ直す（mise・Volta では中の Codex が替わっても振り分け役のファイルが変わらないため）。非ゼロ終了やシグナル終了は覚えずに `later`（`codex_error`）にし、起動できない・時間切れなどの一時的な失敗も覚えずに `later`（OS のエラーコードや `timeout`）にする。覚えなかったときは次の配達で確かめ直す。`--help` の確認は配達ごとに独立しているので、長引いてもほかの相手への配達は待たない（1 つのウィンドウへの配達は従来どおり 1 件ずつ順番）
- 台帳を `notified`・`notified_via = 'terminal'` に確定できなければ（例外や 0 件更新）、`codex` を起動せずに `later`（`ledger_error`）にする。確定できたら、決めた相手へ `codex queue --thread <会話の ID> --message <知らせ>` を、`PATH` で見つけたパス（`candidate`）で、シェルを通さない引数配列・最小環境で、15 秒・出力 64 KiB の上限で起動する
- 終了コード 0 なら `delivered`（`terminal: true`）。確定したあとの非ゼロ終了・起動の失敗・時間切れ・シグナル終了は、いずれも `delivered`（`terminal: true`）として扱い、`pending` には戻さず送り直さない（読まれなければ 60 秒で `unread_in_terminal` が付く）。ハブのログにはメッセージの id と終了コード（またはシグナル）だけを残し、stderr・知らせ・本文は出さない
- 知らせの文は端末のウィンドウと同じ（送り主の `W-n`・メッセージの id・そのまま実行できる `azito-message.mjs read <id>` の案内・利用者の発言ではないこと）。本文は含まない。知らせの文は `codex` のプロセスの引数に現れる（同じユーザーはプロセス一覧で見られる。本文とハブの秘密は渡さない）
- Codex を `workspace-write` などネットワークを使えないサンドボックスで動かしていると、知らせを受けて `read`（ハブへの HTTP）を実行するのに人の許可が要る

#### 読まれないとき（60 秒）

`notified_via = 'terminal'` の連絡が `notified` のまま 60 秒読まれないと、`reason` に `unread_in_terminal` を付ける。`pending`（`no_wake_path` を含む）はこの見張りの対象にしない（`state` は `pending` のまま）。`unread_in_terminal` は、知らせを渡したが、まだ読まれていない（渡せなかった場合もある）という意味の印で、台帳を確定したあとのソケットや `codex queue` の失敗・時間切れも含む。見張るのは台帳の `notified_via` と `notified_at` だけで、いまの `windowId` も、ウィンドウの行がまだあるかどうかも見ない。そのため CLI からチャットに戻したあとも、ウィンドウの行を消したあとも、時間が来れば理由が付く。`state` は `notified` のままで、知らせをもう一度送ることはない。チャットに渡したもの（`notified_via = 'chat'`）は数えない。時刻は台帳の `notified_at`（DB の時刻）から計算するので、ハブを再起動しても続きから数え直す。誰かが `read` すると `reason` は消える。タイマーは unref し、dispatcher の停止時に片付ける。 画面向けの API（一覧と概要）は、相手がその端末を離れてチャットになっていれば、これを `unread_moved`（「まだ読まれていません」だけ）にして返す。台帳の理由は変えない。

| 状態 | 意味 |
|---|---|
| `pending` | 台帳に書いたが、まだ受け側に渡していない。`reason` に最後の `later` の理由を持つ（自動で届かないハーネスのウィンドウへは `no_wake_path` のまま残り、`read` されるか、ハーネスが替わって `wakePath` が付くまで待つ） |
| `notified` | 受け側に知らせを渡した（ヘッドレスの会話は知らせの回として記録し、端末は渡す前に台帳を確定してからソケットへ書くか `codex queue` を起動した）。`notifiedVia` に `chat` か `terminal` が入る。端末で 60 秒読まれなければ `reason` が `unread_in_terminal`（知らせを渡したが、まだ読まれていない（渡せなかった場合もある）） |
| `read` | 受け側が `message_read` または `azito-message.mjs read` で読んだ |
| `failed` | 再試行しても届かない。`reason`: `archived`・`messaging_off`・`conversation_not_found`・発言の失敗の理由 |

### 画面と記録

- 知らせの回は `GET /api/sessions/:id` の `turns` で `kind: 'notice'`（利用者の発言は `typed`）。会話の名前は `typed` の発言でだけ決める（知らせは名前を付けず、知らせのあとの最初の `typed` の発言が付ける）。端末への配達は `turns` を使わない
- 画面では、ユーザーの発言の吹き出しにしない。チャットの未配送・待ちの一覧（`pendingMessages` / `waitingTurns`）にも利用者の発言として数えない
- トランスクリプトでは、ハブが `type: 'user'` かつ `uuid` のあるエントリだけを見て、`uuid` が連絡の `noticeId` なら system の `peer_message` に変える。画面では開いた状態の「別のセッションからの連絡」の行（`InsertedRow`）になる
- ハブのログに本文と会話の名前は書かない。ID と番号だけを書く
- API で送る・返すと、新しい連絡を書いたときだけ監査ログに `message.sent` を残す。記録するのは正規の送り主・届け先の番号と本文の長さだけで、本文は残さない

### API

すべて operator だけ（`messages.manage`。task token では呼べない）。`from` と `as` は呼び出し元が名乗る番号で、証明ではない（operator のトークンを持つ者が別の番号を名乗れる）。端末のエージェントは、ペインの環境にある `AZITO_URL` と `AZITO_UI_TOKEN` で自分のペインから `whoami` を引いて自分の番号を知り、残りを呼ぶ。

- `GET /api/messages?number=W-41[&with=W-52][&ids=<UUID>,<UUID>]`: その番号の会話が送った・受け取った連絡を新しい順に最大 100 件。`with` は 1 つの相手（CLI で開いたウィンドウの番号はチャットの番号に読み替える）、`ids` は指定した連絡（100 個まで。この会話が送っても受け取ってもいない ID は返さない）に絞る。1 件は `{ id, threadId, replyTo, from: { number, name }, to: { number, name }, direction, text, state, reason, createdAt, notifiedAt, readAt }`。`from.name` は送ったときの名前、`to.name` はいまの名前、`direction` は `in` / `out`。時刻は UTC の `YYYY-MM-DD HH:MM:SS`
- `GET /api/messages/overview?number=W-41&since=<ISO 8601>`: 連絡の一覧。`since`（必須。時差つきも可）は見ている人の今日の始まり。`{ number, available, enabled, wakes, harness, asksPermission, countSince, peers }` を返す。`available` はオンにできるか、`asksPermission` は端末のウィンドウでは `null`、`countSince` は `since` 以降（ちょうどを含む）に送った数と届いた数の合計。`peers` は最後の連絡が新しい順で、`{ number, name, harness, exists, count, last: { id, direction, excerpt, state, reason, createdAt } }`。`excerpt` は本文の先頭 120 文字（改行は空白）。相手の会話が無くなっても件数と最後の 1 件は残り、`exists: false`（しまった会話も `false`）
- `list` と `overview` はアーカイブした会話でも読める。どちらも連絡を読んだことにしない
- `PUT /api/messages/enabled` に `{ number, enabled }`: 連絡の設定を変える。`{ number, enabled, restartNeeded }` を返す（`restartNeeded: true` は、`wakePath === 'claude_socket'` の端末のウィンドウまたは CLI で開いているチャットで、無効から有効に変わったときだけ。無効にしたときやヘッドレスの会話・Codex のウィンドウでは `false`）。有効にすると届け待ちの配達を促す
- `GET /api/messages/whoami?server=<名前>&pane=<ペインの番号>`: そのペインのウィンドウの会話を `{ number, kind, name, project, enabled }` で返す。`server` はフックと同じく別名（`server_aliases`）を通してから引く。ペインは tmux の `%N`（`TMUX_PANE`）か misao の `p_<ULID>`（`MISAO_PANE_ID`）。無ければ 404。番号を持つのは 1 番目のペインだけなので、分けたペインは 404 `pane_has_no_number`（「分けたペインからは使えません」）にする
- `GET /api/messages/peers?as=W-41`: その番号から連絡できる相手の一覧（`message_peers` と同じ形。`harness`・`wakes` を含む）
- `GET /api/messages/inbox?as=W-41`: その番号の会話宛ての未読（`read_at IS NULL`。`failed` の未読も含む）を新しい順に最大 50 件、`{ id, from: { number, name }, sentAt }` で返す。本文・`state`・`reason` は含まない。存在しない・アーカイブ済みの番号は 404
- `POST /api/messages` に `{ from, to, text, id? }`: 連絡を送る。`{ id, state, wakes }` を返す。`id` は冪等
- `POST /api/messages/:id/read` に `{ as }`: 自分宛ての連絡を読む（初めて読むと `read`）。`message_read` と同じ形を返す
- `POST /api/messages/:id/reply` に `{ from, text, id? }`: 受け取った連絡へ返す。`{ id, state, wakes }` を返す

### 端末への配達の手動確認

自動試験は一時フォルダーに作った偽のソケットと偽の `codex` で行い、本物の Claude Code / Codex の設定フォルダーやソケットには触れない。本物のエージェントで確かめる手順は次のとおりで、実施は W-977 が、専用のテスト用ハブ（常用のハブ・`~/.azito`・既定の tmux ソケットに触れない）と同じ Linux ホストで行う。

1. 端末の Claude Code のウィンドウを 2 つ用意する（片方は `bypassPermissions`（承認を聞かない）、もう片方は既定の `default` 権限モード）。それぞれ `PUT /api/messages/enabled` で `{ number, enabled: true }` にして、`restartNeeded: true` を確かめてから Claude Code を起動し直す（起動し直す前に有効にすれば、起動引数に `--settings '{"crossSessionInbound":"accept"}'` が付く）。Codex のウィンドウも用意し、`{ number, enabled: true }` にすると `restartNeeded: false` で、起動し直さずに配達できることを確かめる（ハブの `CODEX_HOME` と rollout の場所をそろえる）
2. 各ウィンドウの入力欄に、送信しない書きかけの文を入れておく
3. スキルの実体（インストール先のリンクをたどった先）の `../../bin/azito-message.mjs` を使う。たとえば `AZITO_MESSAGE="$(dirname "$(realpath ~/.claude/skills/azt-message/SKILL.md)")/../../bin/azito-message.mjs"`（`.codex/skills` や `CODEX_HOME` を使うときはその下）。片方で `node "$AZITO_MESSAGE" send --to W-<もう片方> --stdin` を実行する。待機中・作業中・書きかけの文がある状態のそれぞれで、Claude Code ↔ Claude Code、Codex ↔ Claude Code、Claude Code ↔ Codex、Codex ↔ Codex の組を確かめる。もう片方に打ち込まずに知らせが届き、知らせに本文が含まれないこと、知らせにそのまま実行できる `node "<場所>/bin/azito-message.mjs" read <id>` が書かれていること、入力欄の書きかけが残っていることを確かめる
4. 知らせの id で `node "$AZITO_MESSAGE" read <id>` を実行し、本文が読めて `GET /api/messages?number=...` の状態が `read` になることを確かめる。`reply` で返すと、相手にも知らせが届く。Codex を `workspace-write` などネットワークを使えない設定で動かしているときは、`read` に人の許可が要ることを確かめる
5. 会話を閉じた状態で送ったときは、Claude Code は台帳に `pending` のまま残り、理由（`claude_not_running` など）が付くことを確かめる。Codex は渡しておき（`notified`・`notified_via = 'terminal'`）、会話を開き直したときに届くことを確かめる
6. もう 1 件送って 60 秒読まずに置き、状態が `notified` のまま `reason: unread_in_terminal` が付くこと、知らせが 2 度届かないことを確かめる。ハブを再起動しても、台帳の時刻から続きを数える
7. 既定の権限モードの Claude Code のウィンドウでも知らせが受け取られ、利用者がクリックや文字入力をしなくても Claude Code が動き出すことを確かめる

スコープ外: 設定・状態の画面、`generic` など自動で知らせが届かないハーネスへの自動配達（`no_wake_path` で待ち、`inbox` / `read` で読む）、Windows / macOS / agent サーバーやシェルだけのウィンドウ・タスクのウィンドウへの配達（`terminal_not_supported` のまま残る）、別のハブの会話との連絡。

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
- 終わり方: 5 分の無活動（回の途中、答え待ち、裏の作業か予約がある間は除く）。ハブが 10 分つながらなければ、裏の作業も予約も無いとき、いまの発言を終えて終わる。あるときは、切れてから 24 時間で終わる
- 起動: Linux と macOS は切り離した子プロセス。systemd の `KillMode` が `process` / `none` でないサービスでは `systemd-run --scope`。ハブの再起動で会話が終わらないことを優先し、`KillMode=process` を確かめられず scope も作れないとき（root でないシステムサービスなど）は、起動せず、直し方を理由として返す。ユーザーの bus は、`XDG_RUNTIME_DIR` が無ければ `/run/user/<uid>` で探す。Windows は 1 回きりのタスク（`AzitoRunner-…`、終わると自分で消す）
- `claude` に渡す環境は、利用者の基本の変数と `ANTHROPIC_*` と、ユーザーが開くウィンドウと同じ `AZITO_URL`・`AZITO_PREFIX`・`AZITO_UI_TOKEN`（隔離したサーバーではチャット自体が使えない）。ハブ自身の環境の `AZITO_*`（webhook トークン、master key、agent や端末のトークン）と `CLAUDECODE`・`CLAUDE_CODE_*` は渡さない。値は、ランナーが読んだら消す spec にだけ書く（読めずに終わった起動の spec は、次にその会話を見たときに消す）。`AZITO_HEADLESS_SESSION` を付けるので、ハーネスのフックは稼働と質問の知らせを送らない（完了の通知だけ送る）

## CLI との行き来

画面: チャットの見出しの「CLI で開く」。CLI の間は入力欄の上に「CLI で使用中です。チャットは閲覧のみです。」と「CLI を開く」「チャットに戻る」を出し、一覧にも印を付ける。CLI で実行中のものがあれば終了してよいかを確かめ、CLI が別の会話にいれば、どちらを続けるかを聞く。

同じ会話に書けるのは、チャットか CLI のウィンドウのどちらか一つだけです（`owner`）。切り替えるたびに世代の番号が上がります。会話は、ID と設定フォルダーの組で扱います。

- **会話を開く・再開する入口は一つ**: 復帰・作り直し・起動コマンド・ウィンドウの追加・タスクの再開は、持ち主のウィンドウ以外からは断ります（`conversation_held`）。起動コマンドは、台帳の会話 ID がどこかに含まれていれば当たりです。持ち主の CLI ウィンドウの復帰・作り直しは、会話に保存した設定（モデル・深さ・許可の方式・設定フォルダー）で起動します。`claude --continue` のように ID を書かない再開は、ここでは見分けられません
- **CLI で開く**: 発言の配送待ち・質問や許可の待ち・実行中の発言・裏の作業があるときは断ります（何も捨てません）。チャット側のプロセスは止まっているときだけ終え、終わりを確かめます。ウィンドウの名前（`g2-chat-<会話の番号>-<世代>`、ワークスペース `g2-chat`）を先に記録してから作るので、途中でハブが落ちても名前で結び直せます。開けなかったときはチャットのままです。ただし Windows のように CLI をウィンドウと一緒に起動するマシンで、ウィンドウができたか分からないとき（返事だけが届かないなど）は、CLI で使用中のままにして名前を残し、見つかったら結び直します（「チャットに戻る」で片付けます）
- **CLI の間**: チャットは閲覧だけです（`owned_by_terminal`）
- **チャットに戻る**: 終わらせるのは、そのウィンドウの中でこの会話を開いている claude だけです（`end`）。ウィンドウは、ほかに何も動いていないときだけ閉じ、動いていれば残します。別の claude に入れ替わっていたら、何も終わらせずに断ります（`terminal_occupied`）
- **どの会話を続けるか**: CLI が `/clear` や別の会話の再開をしていたら聞きます（`conversation_changed`）。CLI がどの会話にいるか一度も知らせていない場合（azito のフックが無いマシン）は、チャットの会話で続けてよいかを聞きます（`conversation_unknown`）。答えは `conversation` と `seen`（聞き返しの応答の `seen` をそのまま）で返し、CLI が終わったと確かめたあとにもう一度照合します
- **設定フォルダーが分からないとき**（フックが送らないホストを含む）: 会話の ID が同じでも、同じ会話とは決めつけません。チャットの会話で続けるかを聞き、そのウィンドウの作り直しも止めます
- **CLI が今いる会話の記録**: CLI の会話の番号と設定フォルダーは、CLI の開始の知らせ（SessionStart のフック）のうち、そのウィンドウの先頭のペインから来たと分かったものだけを書きます（分割した 2 番目のペインや、ペインが引けない知らせは書きません）。知らせが順序を違えて届いたときのために、知らせを出したマシンの時刻が、書いた知らせより古いものは捨てます。そのマシンの時計が、2 回の知らせの間隔より大きく戻った直後は、新しい知らせも捨てられ、前の会話のままになります（ハブのログに残ります）。
- **ハブが受け取れなかった知らせ**: フックは 1 回だけ送り、数秒で諦めます。受け取ったがペインがまだ引けない知らせがある間は、戻るときにその場で引き直し、引けなければ「分からない」として聞きます（15 秒引けなかったときも同じ）。ハブが止まっている・届かない間の `/clear` は知らせが残らないので、同じ設定フォルダー・同じ作業フォルダーに、azito の知らない会話が、記録の会話を最後に書いたあとに始まっていれば聞きます。一度ファイルがあった記録の会話が見つからないとき（読めない、agent が別の設定フォルダーを見ている）や、一覧が上限で切れて調べ切れないときも聞きます。まだ一度もファイルを確かめていない会話については、この見落としが残ります。
- **会話のファイルが無いとき**: 一度確かめた会話のファイルが見つからなければ、同じ ID で新しく作らず、理由を返します（`conversation_missing`）
- **ハブの道具（Wiki の MCP）**: CLI のウィンドウの claude にも渡します。コマンドはシェルに打つので、鍵は環境変数でなく、本人だけが読める `--mcp-config` のファイル（会話のフォルダーの `cli-mcp.json`）に書きます。鍵が効くのは、そのウィンドウが会話を持っている間だけです（チャットに戻る・ウィンドウが無くなると無効。作り直しでは新しい鍵を渡し、前の鍵は無効になります）。そのウィンドウで claude がまだ動いている間は、起動コマンドを打たずに断ります（`cli_running`）。利用者の MCP の設定は、そのまま使えます
- **エージェントのサーバーの会話**: 同じ操作で、そのサーバーのウィンドウ（tmux か misao）に開きます。終了させるプロセスは、agent の側で pid と開始時刻、この会話の `claude` であることを確かめます。agent サーバーの CLI にもハブの道具を渡します（起動の前に agent がハブに届くことを確かめ、鍵の入ったファイルは agent がその機械に書きます。届かなければ道具なしで開き、理由はハブのログに出します）
- **設定フォルダー**: 会話にも agent の環境にも指定が無ければ、CLI には `CLAUDE_CONFIG_DIR` を指定せず、シェルにある値も外します（既定のフォルダーを名指しすることは、指定しないことと同じではありません）。Windows のようにシェルを通さず起動するマシンでは外せないので、ハブの環境に値があるとき、または Windows の agent でユーザーかシステムの環境変数に値があるのに agent には渡っていないときは `config_dir_differs` で開きません（変数を外し、サインインし直すと開けます）。サインインし直す前は、動いている misao が外す前の値を持っていることがあり、これは開くときには分かりません（CLI のフックが知らせるフォルダーが違えば、「チャットに戻る」ときにどちらを続けるかを聞きます）
- **Claude Code の信頼の確認**: 会話を開けるのは、azito で信頼したフォルダーだけです。CLI を起こす前に、その答えを Claude Code 自身のファイル（`~/.claude.json`。会話に `CLAUDE_CONFIG_DIR` があれば、その中の `.claude.json`）に書きます。ハブのマシンでも agent サーバーでも同じです。ファイルが無いときや書けないときは、CLI の claude がウィンドウで確認（Trust this folder?）を出すので、そこで答えてください
- **送信のたびのプロセス一覧**: チャット側のプロセスが生きている間は、別の場所で同じ会話が開かれていないかを発言のたびに調べます。実測は Linux で約 0.1 秒（242 プロセス）、Windows 11 で 0.75〜0.87 秒（254 プロセス）です
- **以前の版に戻すとき**: 前の版には会話の台帳が無いので、CLI のウィンドウは普通の claude のウィンドウとして扱います（claude が動いている間は戻しを断ります）

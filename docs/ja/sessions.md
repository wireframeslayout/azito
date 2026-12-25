# ヘッドレスの会話

端末を使わずに、Claude Code と会話する仕組み。会話ごとの別プロセス（ランナー）が `claude -p --input-format stream-json --output-format stream-json` を持つ。ハブを再起動しても、更新しても、作業は続く。いまはハブのマシンだけ。画面はまだ無い（API だけ）。

## 使える条件

- 始められる場所は、プロジェクトに登録したフォルダーと、git の各 worktree の中の同じフォルダーだけ（リポジトリの一部を登録した場合、親や隣では始められない）。追加の worktree の先頭を指定すると、その中の同じフォルダーで始まる。相手のマシンで解決した実際のパスで判定する。登録が無ければ断る
- フォルダーは、最初に 1 回だけ信頼する（`trust_required` の答えに出るパスを `POST /api/sessions/trust` に送る）
- 隔離した環境のサーバーでは使えない
- 許可の既定は確認なし（`bypassPermissions`）。`default`（確認する）にすると、変更とコマンドの前に許可の問い合わせが来る。質問（AskUserQuestion）は、どちらの方式でも来る
- 同時に動くのは 8 つまで（起動中と、つながらないがプロセスの残っているものも数える。ハブの起動直後は、数え終わるまで起動しない）。空きが無いときは、止まっている（裏の作業も無い）会話のうち、いちばん長く使われていないもののプロセスを終える（次の発言で再開する）。終えられるものが無いときだけ断る。
- 版を上げた直後の確認が済むまで（`azito db confirm`）と、前の版に戻す途中は、起動も送信もしない。起動の前にリソースの確認をする

## API

すべて操作者だけ（互換モードでも、タスクの鍵は断る）。形は `packages/contract/openapi.json`。

| ルート | 中身 |
|---|---|
| `GET /api/sessions` / `GET /api/sessions/:id` | 一覧（`projectId`・`archived`）と、発言の付いた詳細 |
| `POST /api/sessions` | 作成。プロセスは最初の発言で起動する |
| `POST /api/sessions/:id/turns` | 発言。`id` は送る側が作る UUID で、同じ ID は 1 回だけ受け付ける |
| `POST /api/sessions/:id/interrupt` | いまの回を止める（自分で始めた回も）。裏の作業も一緒に止まることがある |
| `POST /api/sessions/:id/terminal` | CLI で開く（新しいウィンドウで `claude --resume`）。もう開いていれば同じ `windowId` |
| `POST /api/sessions/:id/chat` | チャットに戻る。CLI のウィンドウを閉じる。`end`（実行中のものを終わらせる）、`conversation`（`terminal`・`chat`） |
| `POST /api/sessions/:id/confirm-stopped` | `unconfirmed_processes` で断られたあと、人が確かめた起動（`launches`。断りの返りのもの）を指定して続ける（何も終わらせない） |
| `POST /api/sessions/:id/background/stop` | 裏の作業を 1 つ止める（`taskId`） |
| `PATCH /api/sessions/:id` | 名前、モデル、考える深さ、許可の方式（次の起動から効く） |
| `POST /api/sessions/:id/archive` | 止まっている会話をアーカイブする |
| `POST /api/sessions/:id/turns/:turnId/resolve` | 途切れた発言を続ける（`continue`）か終える（`end`） |
| `/ws?mode=session&sessionId=` | 書いている途中の文（保存しない） |

`activity` は `waiting`（質問か許可の答え待ち）、`running`（回の途中。エージェントが自分で始めた回を含む）、`background`（裏の作業だけが動いている）、`needs_resolution`、`idle`。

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

## CLI との行き来

同じ会話に書けるのは、チャットか CLI のどちらか一方だけです（`owner`）。切り替えるたびに世代の番号が上がります。

- **CLI で開く**: 発言の配送待ち・質問や許可の待ち・実行中の発言・裏の作業があるときは断ります（何も捨てません）。チャット側のプロセスを終え、終わりを確かめてから、ワークスペース `g2-chat` のウィンドウ `g2-chat-<会話の番号>-…` で、モデル・深さ・許可の方式を引き継いで `claude --resume` します。開けなかったときはチャットのままです
- **CLI の間**: チャットは閲覧だけです（`owned_by_terminal`）。ウィンドウの復帰・作り直しや起動コマンドで、チャットが持つ会話を `--resume` することも断ります（`conversation_owned_by_chat`）
- **チャットに戻る**: ウィンドウを閉じ、同じ会話を開いている claude が残っていないことを確かめます。ウィンドウで何か動いていれば `end` が要ります。手で終了していれば、そのまま戻れます
- **CLI で `/clear` や別の会話の再開をしたとき**: どちらを続けるかを聞きます（`conversation_changed`）。気づくには azito のフックが要ります。入っていないマシンでは、チャットの元の会話に戻ります
- **途中でハブが落ちたとき**: どちらの操作もやり直せます
- **以前の版に戻すとき**: 前の版には会話の台帳が無いので、CLI のウィンドウは普通の claude のウィンドウとして扱います（claude が動いている間は、ほかのエージェントのウィンドウと同じく、戻しを断ります）

# ヘッドレスの会話

端末を使わずに、Claude Code と会話する仕組み。会話ごとの別プロセス（ランナー）が `claude -p --input-format stream-json --output-format stream-json` を持つ。ハブを再起動しても、更新しても、作業は続く。いまはハブのマシンだけ。画面はまだ無い（API だけ）。

## 使える条件

- 始められる場所は、プロジェクトに登録したフォルダーと、その git worktree だけ。相手のマシンで解決した実際のパスで判定する。登録が無ければ断る
- フォルダーは、最初に 1 回だけ信頼する（`trust_required` の答えに出るパスを `POST /api/sessions/trust` に送る）
- 隔離した環境のサーバーでは使えない
- 許可の既定は確認なし（`bypassPermissions`）。`default` にすると Claude Code が確認を求めるが、この版の画面には出せないので、質問と許可の問い合わせは理由を付けて断り、発言の記録（`notices`）に残す
- 同時に動くのは 8 つまで。起動の前にリソースの確認をする

## API

すべて操作者だけ（互換モードでも、タスクの鍵は断る）。形は `packages/contract/openapi.json`。

| ルート | 中身 |
|---|---|
| `GET /api/sessions` / `GET /api/sessions/:id` | 一覧（`projectId`・`archived`）と、発言の付いた詳細 |
| `POST /api/sessions` | 作成。プロセスは最初の発言で起動する |
| `POST /api/sessions/:id/turns` | 発言。`id` は送る側が作る UUID で、同じ ID は 1 回だけ受け付ける |
| `POST /api/sessions/:id/interrupt` | いまの作業を止める |
| `PATCH /api/sessions/:id` | 名前、モデル、考える深さ、許可の方式（次の起動から効く） |
| `POST /api/sessions/:id/archive` | 止まっている会話をアーカイブする |
| `POST /api/sessions/:id/turns/:turnId/resolve` | 途切れた発言を続ける（`continue`）か終える（`end`） |
| `/ws?mode=session&sessionId=` | 書いている途中の文（保存しない） |

会話の本文は DB に写さない。`GET /api/transcripts/claude/<harnessSessionId>` で読む。

## 送達

1. 発言は、`session_commands` に記録してから送る
2. ランナーは ID を書いてから `claude` に渡し、受領を返す。同じ ID は 2 度渡さない
3. 受領の無い発言は、`claude` に渡っていないと分かる場合だけ送り直す
4. 渡せたか分からないときは送り直さず、`broken`（途切れ）にして、利用者が選ぶまで次の発言を受けない

## ランナー

- ファイル: `<データの場所>/sessions/g2-<会話>/<持ち主の世代>/`（出力 `output.jsonl`、受け付けた ID `commands.log`、鍵、`runner.log`）。アーカイブと、消えた会話は起動時に削除する
- 口: Unix は `/tmp/azito-run-<uid>/`、Windows は名前付きパイプ。鍵を互いに確かめ、DB の世代が違うハブは受けない
- 終わり方: 5 分の無活動（作業中と答え待ちは除く）。ハブが 10 分つながらなければ、いまの発言を終えて終わる
- 起動: Linux と macOS は切り離した子プロセス。systemd の `KillMode` が `process` / `none` でないサービスでは `systemd-run --scope`。Windows は 1 回きりのタスク（`AzitoRunner-…`、終わると自分で消す）
- `claude` に渡す環境は、利用者の基本の変数と `ANTHROPIC_*` だけ。`AZITO_*`・`CLAUDECODE`・`CLAUDE_CODE_*` は渡さない。`AZITO_HEADLESS_SESSION` を付けるので、ハーネスのフックは稼働と質問の知らせを送らない（完了の通知だけ送る）

# API の契約

ハブの HTTP API は、`packages/contract` のルート定義（Zod）で 1 本ずつ書く。定義から、サーバーのルート登録、画面の型の付いた呼び出し、`packages/contract/openapi.json` を作る。

## 版と機能

`GET /api/health` の `apiVersion` は、既にある使い方が壊れる変更をしたときに上げる（ルートや項目を足すだけでは上げない）。`features` は、あとから足した機能の名前の一覧（いまは空）。どちらも `packages/contract/src/index.ts` の定数。

`/api` の全応答には、契約の外の header `x-azito-version`（`GET /api/health` の `version` と同じ値。CORS の `Access-Control-Expose-Headers` に入れる）が付く。開いている画面は、これでハブの版が変わったことを知る。前の版に戻った（古い版、または header が無い）ときは応答を画面に渡さず読み込み直しを案内し、新しい版になったときは帯で知らせるだけにする。前の版の間は `/api/health` を（操作を押したときと 30 秒ごとに）読み直し、画面の版と同じか新しくなれば通信を再開する（待たせた読み取りは送り直し、書き込みは送り直さない）。header が無くても `/api/health` の本文の版が画面の版と同じなら、前の版とは扱わない。

## 緩い契約の決まり（既存のルートを移すとき）

契約は「いま受け付けている形・返している形」の記述で、`validateInput` を書かないルートでは入力の検査に使わない。

- 契約の Zod は、Fastify にもリクエストにも当てない。入力は、断らず、型を直さず、項目も落とさない。断る条件は、これまでどおりハンドラーに書く。
- ハンドラーの型では、パスのパラメーターだけが確かな値。クエリの項目は無いことがあり、本文は `unknown`。
- オブジェクトは `z.object` で書く。OpenAPI は `additionalProperties: false` を出さないので、余計な項目があってもよい。
- `strictObject`・`transform`・`default`・`coerce` は使わない（`validateInput` が無いルートでは意味が無い）。
- 名前（snake_case / camelCase の混在）とエラーの形は、いまのまま書く。

## 新しいルートの入力の検査

新しいルート（sessions・runs・wiki・clients・mcp）は、定義に `validateInput: true` を書く。`params`・`query`・`body` に合わないリクエストは、次の形の 400 で断る（値は置き換えず、入れない）。

```json
{ "error": "Invalid request", "code": "invalid_request", "issues": [{ "path": "query.name", "code": "invalid_type" }] }
```

呼び出し元を断る判断（認可、`preHandler`）が先に走る。multipart と生の本文は、本文だけ検査しない。既存のルートを移すときは書かない。余計な項目も断るルートは、本文だけ `z.strictObject` で書ける。`trim` は検査にだけ効き、値は変わらないので、ハンドラーで切る（手本は `/api/clients`）。

使える相手は契約の項目には書かず、`packages/contract/src/access.ts` に経路ごとに 1 行で書く（`read: true` が `read` の範囲の端末が呼べる取得。`shared/auth/clientReadRoutes.ts` の一覧はここから作る）。行の無い経路や、サーバーの指定と違う行があると試験が落ちる。

## ルートの形

| 定義の項目 | 中身 |
|---|---|
| パス | `:name`、末尾の `*`（`params` に `'*'` で書く。OpenAPI では `{wildcard}`） |
| `bodyType` | 書かなければ JSON。`multipart`（ファイルの項目は `fileField`）、`raw` |
| `status` | 成功の状態。書かなければ 200。`201`、`[200, 206]` など |
| `responseType` | 書かなければ `json`（`response` が本文）。`binary`・`text`（`contentType` も書ける）、`event-stream`（`response` は 1 件の data）、`empty` |
| `errors` | ルートが自分で返すエラーの本文。本文の無い状態は `null` |

WebSocket は `WebSocketDefinition`（`path`・`query`・`clientMessage`・`serverMessage`）を `webSockets` に足す。OpenAPI では `x-websockets` に出る。1 通の照合は `webSocketMessageIssues`（SSE の data にも使える形）。`/ws` の全モード（`events`・`task-logs`・端末・`browser`・`devtools`・`session`）と、エージェントの `file-tail` を書いてある（`/ws/supervisor` と misao の中継は書いていない）。ハブがモードを足したのに契約に無いと、試験が落ちる。

端末は `frames=split` を付けると、バイナリフレームが端末の中身（入力と出力）、テキストフレームが JSON の制御（クライアントからは `resize`、サーバーからは `error`）になる。付けなければ今までどおり（テキストフレームで、`{"type":"resize"}` と読めるものが resize）。

API トークンの要らないルート（health、自分で webhook トークンを確かめる webhooks・tmux のフックなど）は、`access.ts` の行を `own-check` にする。`app/apiAuthScope.ts` と食い違うと試験が落ちる。

## 照合

応答の形はコンパイル時にハンドラーの戻り値の型でも確かめる（`reply.send` の中身は型で止まらない）。実行時の照合は試験と開発時だけで、違いを知らせるだけ（応答は変えない）。開発時は `AZITO_CONTRACT_CHECK=1` でハブを起こすと、違いが警告のログに出る（値は出さない）。

- 2xx: 成功の状態が定義にあるか、JSON の応答が実際に JSON か（文字列・Buffer・ストリームを返すと `not_json`）、本文、受け付けた params・query・本文。
- それ以外: 定義した `errors`。401・403・406・413・415・500・501・503 は、上の層の共通の形。定義していない状態も知らせる。
- サーバーの vitest では、`registerRoute` を通るすべての応答をこの照合にかけ、違いがあると試験が落ちる（`src/test/contractCheckSetup.ts`）。わざと契約を破る試験は `vi.unmock` する。
- 応答の型と `server` の型は `app/contractDomainTypes.test.ts` で項目をそろえる（`tsc` が落ちる）。
- 契約に書き忘れた応答の項目は `<パス>: undocumented`。和の型（`z.union`）は、最初に合った形で比べる。

## ルートを契約に替える手順

1. 替える前の動きを試験に書く（`app/contractSamples.test.ts` が手本。余計な項目、型の違う値、本文なしなど、ゆるい入力も含める）。認可の条件や `preHandler` があるルートは、相手（operator・task など）ごとの状態コードも書く（`app/contractAuth.test.ts` が手本）。
2. `packages/contract/src/routes/<面>.ts` に定義を足し、`src/index.ts` の `contract` に入れる。鍵は `'<メソッド> <Fastify のパス>'`。
3. サーバーは `fastify.get(...)` を `registerRoute(fastify, '<鍵>', handler, options)`（`shared/http/registerRoute.ts`）に替える。ハンドラーの中身は変えない。ルートの指定は `options` に移す: `preHandler`、`bodyLimit`、`condition`。
4. `npm run openapi -w packages/contract` で `openapi.json` を作り直してコミットする。
5. `packages/server/src/app/uncontractedRoutes.txt` から行を消す。`routeGuards.txt` は変わらないはず（変われば、認可や上限が落ちている）。
6. 画面は `callApi` / `callApiWithStatus`（`api/contractClient.ts`）で呼ぶ。multipart とファイルは `contractPath` でパスを作り、`uploadFile` / `postFormWithProgress` / `fetchBlob` に渡す。`@azito/contract` は `import type` だけ（値を読み込むと Zod が配布物に入る。試験とビルドが落ちる）。

`callApi` は `api()` と同じで、失敗のときもエラーの本文を返す（`error` を見る）。`callApiWithStatus` は `status` で本文の型が分かれる。

## 使える相手

定義の `access`（`classes` と `operation`）は、`registerRoute` が認可のフックに渡す。書かないルートは operator だけ（これまでの既定と同じ）。「task は自分のものだけ」のような条件があるルートは `conditional: true` を書き、サーバーが `options.condition` を渡す。片方だけだと、型と起動で落ちる。互換モードでもタスクのトークンを断るルートは、`preHandler: requireOperator(...)` を `options` で渡す。`access` は OpenAPI には出ない。

## 開発の起動

`npm run dev` のハブは、`--conditions=azito-source` で契約のソースを直接読む（直せば再起動する）。サーバーの vitest もソースを読む。サーバーの `tsc` と本番のビルドは `dist` を読むので、手元で型を確かめる前に `npm run build -w packages/contract`。ワークスペースを足した直後のチェックアウトでは `npm install` が要る。

## 見張り

`contractRatchet.test.ts` は、組み立てたサーバーのルートを読み、次のときに落ちる。

- 契約に無いルートが増えた（一覧に足さず、契約に書く）。
- 一覧の行が古い（消す）。行数は試験の定数 `UNCONTRACTED_COUNT` と同じでなければならない（消すときに下げる。上げない）。
- `read` の端末の一覧にあるルートが存在しない。
- 契約にあるのに登録されていない。
- ルートの認可・条件・`preHandler` の数・`bodyLimit` が `routeGuards.txt` と違う。
- `openapi.json` が定義と違う。

WebSocket の接続は `WS <パス>` として一覧に載る。画面の静的ファイルと、エージェントのプロセスの API は対象外。

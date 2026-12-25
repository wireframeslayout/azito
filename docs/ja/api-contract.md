# API の契約

ハブの HTTP API は、`packages/contract` のルート定義（Zod）で 1 本ずつ書く。定義から、サーバーのルート登録、画面の型の付いた呼び出し、`packages/contract/openapi.json` を作る。

## 版と機能

`GET /api/health` の `apiVersion` は、既にある使い方が壊れる変更をしたときに上げる（ルートや項目を足すだけでは上げない）。`features` は、あとから足した機能の名前の一覧（いまは空）。どちらも `packages/contract/src/index.ts` の定数。

## 緩い契約の決まり

契約は「いま受け付けている形・返している形」の記述で、入力の検査には使わない。

- 契約の Zod は、Fastify にもリクエストにも当てない。入力は、断らず、型を直さず、項目も落とさない。断る条件は、これまでどおりハンドラーに書く。
- ハンドラーの型では、パスのパラメーターだけが確かな値。クエリの項目は無いことがあり、本文は `unknown`。
- オブジェクトは `z.object` で書く。OpenAPI は `additionalProperties: false` を出さないので、余計な項目があってもよい。
- `strictObject`・`transform`・`default`・`coerce` は使わない（値を変えないので意味が無い）。
- 名前（snake_case / camelCase の混在）とエラーの形は、いまのまま書く。
- 応答はコンパイル時にハンドラーの戻り値の型で確かめる。実行時の照合は試験と開発時だけで、違いを知らせるだけ（応答は変えない）。開発時は `AZITO_CONTRACT_CHECK=1` でハブを起こすと、違いが警告のログに出る（値は出さない）。
- 照合が見るもの: 2xx では応答と、受け付けた params・query・本文。それ以外では、定義した `errors`（401・403・500 は共通の形）。定義していないエラーの状態も知らせる。

## ルートを契約に替える手順

1. 替える前の動きを試験に書く（`packages/server/src/app/contractSamples.test.ts` が手本。余計な項目、型の違う値、本文なしなど、ゆるい入力も含める）。
2. `packages/contract/src/routes/<面>.ts` に定義を足し、`src/index.ts` の `contract` に入れる。鍵は `'<メソッド> <Fastify のパス>'`。
3. サーバーは `fastify.get(...)` を `registerRoute(fastify, '<鍵>', handler)`（`shared/http/registerRoute.ts`）に替える。ハンドラーの中身は変えない。
4. `npm run openapi -w packages/contract` で `openapi.json` を作り直してコミットする。
5. `packages/server/src/app/uncontractedRoutes.txt` から行を消す。
6. 画面は `callApi` / `callApiWithStatus`（`packages/frontend/src/api/contractClient.ts`）で呼ぶ。`@azito/contract` は `import type` だけ（値を読み込むと Zod が配布物に入る。試験が落ちる）。

`callApi` は `api()` と同じで、失敗のときもエラーの本文を返す（`error` を見る）。状態コードで分けるときは `callApiWithStatus`。

## 使える相手

定義の `access`（`classes` と `operation`）は、`registerRoute` がそのまま認可のフックに渡す。書かないルートは operator だけ（これまでの既定と同じ）。`access` は OpenAPI には出ない。

## 見張り

`contractRatchet.test.ts` は、組み立てたサーバーのルートを読み、次のときに落ちる。

- 契約に無いルートが増えた（一覧に足さず、契約に書く）。
- 一覧の行が古い（消す）。
- 契約にあるのに登録されていない。
- `openapi.json` が定義と違う。

WebSocket（`/ws...`）、画面の静的ファイル、エージェントのプロセスの API は、対象外。

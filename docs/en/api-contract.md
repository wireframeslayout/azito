# API contract

Each HTTP route of the hub is written as one Zod definition in `packages/contract`. The server route registration, the typed calls of the screens and `packages/contract/openapi.json` come from it.

## Version and features

`apiVersion` in `GET /api/health` goes up when a change breaks an existing use (adding routes or fields does not). `features` lists the names of capabilities added later (empty today). Both are constants in `packages/contract/src/index.ts`.

Every `/api` answer carries `x-azito-version`, a header outside the contract (the `version` of `GET /api/health`, listed in CORS `Access-Control-Expose-Headers`). An open screen learns from it that the hub changed: after a rollback (an older version, or no header) it withholds answers and asks to reload; after an update it only shows a band. While rolled back it reads `/api/health` again (when something is pressed and every 30 seconds) and resumes once the hub is at the screen's version or newer (held reads are sent again, saves never). A missing header is not a rollback if `/api/health` reports the screen's version.

## What a "loose" contract means (moving an existing route)

The contract describes what is accepted and answered today. A route without `validateInput` is not validated by it.

- The contract's Zod is run neither by Fastify nor on a request. Nothing is refused, coerced or stripped. A handler keeps the refusals it has.
- In a handler's types only the path parameters are certain. A query field may be missing and the body is `unknown`.
- Objects are `z.object`. The OpenAPI output never says `additionalProperties: false`, so extra fields are allowed.
- Do not use `strictObject`, `transform`, `default` or `coerce`: without `validateInput` they mean nothing.
- Names (the mix of snake_case and camelCase) and error shapes are written as they are.

## Validating the input of a new route

A new route (sessions, runs, wiki, clients, mcp) says `validateInput: true`. A request that does not match `params` / `query` / `body` is refused with a 400 of this one shape (no value is replaced or quoted):

```json
{ "error": "Invalid request", "code": "invalid_request", "issues": [{ "path": "query.name", "code": "invalid_type" }] }
```

Refusing the caller (authorization, `preHandler`) comes first. A multipart or raw body is not checked (the rest is). Leave it out when moving an existing route. A route that also refuses unknown fields may write its body as `z.strictObject`. `trim` only affects the check, the value is not replaced, so the handler trims (`/api/clients` is the example).

Who may call a route is not part of its contract entry: it is one line per route in `packages/contract/src/access.ts` (`read: true` is a GET a `read` client may call; the list in `shared/auth/clientReadRoutes.ts` is made from it). A test fails on a route without a line, or on a line that differs from what the server asks for.

## Shapes of a route

| Field | Content |
|---|---|
| path | `:name`, and a trailing `*` (written `'*'` in `params`; `{wildcard}` in OpenAPI) |
| `bodyType` | JSON by default. `multipart` (a file field is `fileField`) or `raw` |
| `status` | success status, 200 by default: `201`, `[200, 206]`, ... |
| `responseType` | `json` by default (`response` is the body). `binary`, `text` (may set `contentType`), `event-stream` (`response` is one event's data), `empty` |
| `errors` | bodies of the errors the route itself sends; `null` for a status without a body |

A WebSocket is a `WebSocketDefinition` (`path`, `query`, `clientMessage`, `serverMessage`) in `webSockets`; OpenAPI lists it under `x-websockets`. `webSocketMessageIssues` holds one frame against it. Every `/ws` mode is written (`events`, `task-logs`, the terminal, `browser`, `devtools`, `session`) and the agent's `file-tail` (`/ws/supervisor` and the misao relay are not). A test fails when the hub serves a mode the contract does not have.

With `frames=split` a terminal socket carries the terminal's bytes (input and output) in binary frames and JSON control in text frames (`resize` from the client, `error` from the server). Without it, as before (text frames, one that reads as `{"type":"resize"}` resizes).

A route that needs no API token (health, the webhooks and the tmux hook that check the webhook token themselves, and so on) has an `own-check` line in `access.ts`; a test fails when this differs from `app/apiAuthScope.ts`.

## The check

Responses are also checked at compile time through the handler's return type (what is passed to `reply.send` is not). The run-time comparison is for tests and development only and only reports. Start the hub with `AZITO_CONTRACT_CHECK=1` to get differences as warnings in the log (values are never logged).

- 2xx: the success status is declared, a JSON answer really is JSON (a string, Buffer or stream is `not_json`), the body, and the accepted params, query and body.
- Otherwise: the declared `errors`. 401, 403, 406, 413, 415, 500, 501 and 503 have the common shape of the layers above. An undeclared status is reported.
- In the server's vitest every answer through `registerRoute` is held against the contract and a difference fails the test (`src/test/contractCheckSetup.ts`); a test that breaks the contract on purpose uses `vi.unmock`.
- `app/contractDomainTypes.test.ts` keeps the response types and the server's own types field for field (`tsc` fails).
- A response field the contract forgot is `<path>: undocumented`. A `z.union` is compared with the first member that matches.

## Moving a route onto the contract

1. Write a test of the current behaviour first (`app/contractSamples.test.ts`; include loose inputs). For a route with a condition or a `preHandler`, also the status each principal gets (`app/contractAuth.test.ts`).
2. Add the definition in `packages/contract/src/routes/<area>.ts` and put it into `contract` in `src/index.ts`. The key is `'<METHOD> <Fastify path>'`.
3. On the server replace `fastify.get(...)` with `registerRoute(fastify, '<key>', handler, options)` (`shared/http/registerRoute.ts`). Leave the handler's body as it is. Move the route options into `options`: `preHandler`, `bodyLimit`, `condition`.
4. Run `npm run openapi -w packages/contract` and commit `openapi.json`.
5. Delete the line from `packages/server/src/app/uncontractedRoutes.txt`. `routeGuards.txt` must not change (a change means an authorization or a limit was lost).
6. On the screen call `callApi` / `callApiWithStatus` (`api/contractClient.ts`). For multipart and files build the path with `contractPath` and give it to `uploadFile` / `postFormWithProgress` / `fetchBlob`. Import `@azito/contract` with `import type` only (a value import puts Zod into the bundle; a test and the build fail).

`callApi` behaves like `api()`: a failure returns the error body (look at `error`). With `callApiWithStatus`, `status` narrows the body's type.

## Who may call

`registerRoute` hands a definition's `access` (`classes` and `operation`) to the authorization hook. A route without it is for the operator only (the existing default). A route with a condition ("a task only its own") says `conditional: true` and the server passes `options.condition`; one without the other fails to compile and to start. A route that refuses a task token in compat mode too passes `preHandler: requireOperator(...)` in `options`. `access` is not part of the OpenAPI output.

## Development

The `npm run dev` hub reads the contract's source directly (`--conditions=azito-source`; an edit restarts it). The server's vitest reads the source too. The server's `tsc` and the production build read `dist`, so run `npm run build -w packages/contract` before type checking locally. A checkout that just gained the workspace needs `npm install`.

## The ratchet

`contractRatchet.test.ts` reads the routes of the assembled server and fails when:

- a route outside the contract was added (write it in the contract instead of listing it);
- a line of the list is stale (delete it); the number of lines must equal the test's `UNCONTRACTED_COUNT` (lower it when removing, never raise it);
- a route on the read clients' list does not exist;
- a contract entry is not registered;
- a route's authorization, condition, number of `preHandler`s or `bodyLimit` differs from `routeGuards.txt`;
- `openapi.json` differs from the definitions.

WebSocket connections are listed as `WS <path>`. The frontend's static files and the agent process's API are out of scope.

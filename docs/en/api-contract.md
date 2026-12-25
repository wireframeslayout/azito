# API contract

Each HTTP route of the hub is written as one Zod definition in `packages/contract`. The server route registration, the typed calls of the screens and `packages/contract/openapi.json` come from it.

## Version and features

`apiVersion` in `GET /api/health` goes up when a change breaks an existing use (adding routes or fields does not). `features` lists the names of capabilities added later (empty today). Both are constants in `packages/contract/src/index.ts`.

## What a "loose" contract means

The contract describes what is accepted and answered today. It does not validate input.

- The contract's Zod is run neither by Fastify nor on a request. Nothing is refused, coerced or stripped. A handler keeps the refusals it has.
- In a handler's types only the path parameters are certain. A query field may be missing and the body is `unknown`.
- Objects are `z.object`. The OpenAPI output never says `additionalProperties: false`, so extra fields are allowed.
- Do not use `strictObject`, `transform`, `default` or `coerce`: no value is ever parsed, so they would mean nothing.
- Names (the mix of snake_case and camelCase) and error shapes are written as they are.
- Responses are checked at compile time through the handler's return type. The run-time comparison is for tests and development only and only reports (it never changes an answer). Start the hub with `AZITO_CONTRACT_CHECK=1` to get differences as warnings in the log (values are never logged).
- What is compared: on a 2xx, the response and the accepted params, query and body; otherwise the declared `errors` (401, 403 and 500 have the common shape). An undeclared error status is reported too.

## Moving a route onto the contract

1. Write a test of the current behaviour first (`packages/server/src/app/contractSamples.test.ts` is the example; include loose inputs: extra fields, wrong types, no body).
2. Add the definition in `packages/contract/src/routes/<area>.ts` and put it into `contract` in `src/index.ts`. The key is `'<METHOD> <Fastify path>'`.
3. On the server replace `fastify.get(...)` with `registerRoute(fastify, '<key>', handler)` (`shared/http/registerRoute.ts`). Leave the handler's body as it is.
4. Run `npm run openapi -w packages/contract` and commit `openapi.json`.
5. Delete the line from `packages/server/src/app/uncontractedRoutes.txt`.
6. On the screen call `callApi` / `callApiWithStatus` (`packages/frontend/src/api/contractClient.ts`). Import `@azito/contract` with `import type` only (a value import puts Zod into the bundle; a test fails).

`callApi` behaves like `api()`: a failure returns the error body (look at `error`). Use `callApiWithStatus` to act on the status.

## Who may call

`registerRoute` hands a definition's `access` (`classes` and `operation`) to the authorization hook. A route without it is for the operator only (the existing default). `access` is not part of the OpenAPI output.

## The ratchet

`contractRatchet.test.ts` reads the routes of the assembled server and fails when:

- a route outside the contract was added (write it in the contract instead of listing it);
- a line of the list is stale (delete it);
- a contract entry is not registered;
- `openapi.json` differs from the definitions.

WebSockets (`/ws...`), the frontend's static files and the agent process's API are out of scope.

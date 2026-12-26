# Parity: is every operation of an earlier version still there?

`ledger.jsonl` lists what a user can do on the screens of AZITO (one line per operation, with a fixed id). This compares an
earlier checkout with the current one: the same sample data (`seed.ts`), the same screens (`screens.ts`), the same checks
(`checks/`).

```bash
git worktree add --detach ../base v0.13.1          # the earlier version
(cd ../base && npm ci && npm run build:web && npm run build -w packages/tui-supervisor)
npm ci && npm run build:web && npm run build -w packages/tui-supervisor
node e2e/parity/run.mjs ../base                    # writes e2e/parity/results/report.md
```

Each build runs in a hub of its own (temporary data, home and tmux server); the two run at once (`--serial`: one after the other). A full comparison takes 20 to 40 minutes. `PARITY_PANE_BASE=1` runs it with tmux numbering panes from 1. Needs tmux and Playwright's Chromium.

## Reading the report
- **behavior**: the operation was carried out and what the ledger says happened. **presence**: only the way in was seen; it
  does not count as passing.
- **lost**: passes on the base and not on the head. Look at these.
- **check fails on base**: the check, or the ledger, is wrong. Fix it before reading anything into the head.
- **sends differ**: the operation still works on the screen, and asks the hub something else than before (method, address,
  body or the headers that carry meaning; times, random ids, tokens and temporary folders are evened out, `requests.ts`).
  A difference that was meant goes in `allowed.mjs` with its reason.
- **Screens**: every screen of the base (`survey.ts`), wide and narrow: what was on it and is not, and what it asks.
- **Changing requests, by route** (`writes/`): one operation per route of the contract that a screen sends. Every changing
  request is answered in the browser and never reaches the hub; what was sent is compared. The ones only misao offers run
  against a daemon of their own (`writes/misao.ts`; needs the misao binary, `MISAO_CLI`). Routes with no operation are
  listed with why (`writes/uncovered.ts`). This says nothing of what happens after the request.
- **no check**: with the reason in `unreached.ts`. **unaccounted**: a row of a tried area with neither.

## What each row rests on
`evidence.jsonl` has, for every row, what it was confirmed by; the report fails when a row has nothing (and no reason why
not), or when a mark no longer holds in this run (a check, a request, a label on a screen, a test file, an untouched
file). Write it again after the head moves: `node e2e/parity/evidence.mjs <results dir>`. `judged.jsonl` holds the
judgements made by a reader (an agent or a person) of the code and the tests; a row whose files change after its
judgement has to be read again. The report says how strong each mark is: most rows rest on the code alone.

## Adding checks
`PARITY_ROOT=../base PARITY_ONLY=P0835 PARITY_DUMP=/tmp/dump PARITY_RESULT=/tmp/r.json npx playwright test --config e2e/parity.config.ts run.parity`
runs the named rows only and leaves a picture and the screen as text of each that fails. Names on the screen are the
Japanese ones. After a redesign, change `screens.ts` and the checks; the ledger's ids stay.

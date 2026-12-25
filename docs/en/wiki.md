# Wiki

Knowledge that agents read and propose changes to, and that people apply. There is a global wiki and one per project. The screen is Settings → Wiki; the API is `/api/wiki/*` (operator only).

## Where it lives

A git repository of Markdown files under `<data dir>/wiki/` (`data/wiki/` in a source checkout). On a machine without git the wiki alone is unavailable, with the reason.

## What is applied by itself

Only a proposal that meets all of these. A person applies everything else.

- It changes only the body of an existing "fact" page of a project.
- Its difference from **what a person last saw** is within 10 lines (configurable) and 2,000 characters in total.
- No proposal of the page was rejected and no change of it reverted.
- The proposer answered that it conflicts with nothing.
- No other proposal waits on the page, no page has the same title, nothing looks like a secret.

After a rejection or a revert a person applies the page's changes until they allow automatic updates again while marking it as seen.

## What is refused

- Characters that cannot be seen (zero width, direction overrides, tag characters, control characters and the like). Emoji sequences and kanji variants work. Where such a character has to be mentioned, write its code (`U+200B`).
- Keys and tokens of a known format.

What only looks like a secret is passed to a person with its line and kind.

## Limits

- **The hub cannot tell whether two texts disagree in meaning.** It looks only for a page with the same title and at the proposer's answer.
- The secret check does not find every secret. Do not write secrets into the wiki.
- The limit counts from what a person last saw. Marking a page as seen without reading the difference starts the count again.

When a person applies a proposal that touches the same or neighbouring lines as an automatic update nobody has seen, the difference starts from what was last seen and applying needs a confirmation.

## The screen

- **Pages**: list, search, read, create and edit. For a page with an unseen automatic update, look at the changes since it was last seen, then mark it as seen or revert to that state.
- **Proposals**: open one, look at the difference, apply or reject. Those you have opened can be selected and applied together; a possible secret, an overlap with an unseen update or a reported conflict is decided one at a time. ↑ ↓ move between cards, Enter opens one.
- **History**: automatic or by a person, from which conversation; each applied change can be reverted.
- **Settings**: automatic apply on or off, and the line limit.

What a person edits on the screen is never an automatic update.

Images and other outside resources in a page are not loaded by themselves: the address is shown, and a click loads it.

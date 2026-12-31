# Wiki

> **Part of the experimental versions.** Available in the pre-releases v0.14 to v0.19. It is not in the general release (v0.13), and may change before v0.20.0 makes it public.

Knowledge that agents read and propose changes to, and that people apply. There is a global wiki and one per project. The screen is **Settings → Wiki**; the new screen also has it as the "Wiki" section of a project's tab. The hub's machine needs Git (without it the wiki alone is unavailable, with the reason).

## How to use it

1. **Write a page**: under **Pages**, choose **New page**, give it a scope (global or a project), a title, a kind (rule, procedure, fact, caution), a source and a body, and save.
2. **Look at proposals**: what agents propose is listed under **Proposals**. Open one, check the difference, then **Apply** or **Reject**.
3. **Check what was applied by itself**: a small change of a fact page is applied without waiting. For a page marked as not seen, look at the changes, then **Mark as seen** or **Revert to last seen**.
4. **Undo**: revert single changes under **History**. A change that later changes built on cannot be reverted by itself.
5. **Turn automatic apply off** under **Settings**.

### How Claude uses it

Claude in a chat searches and reads the wiki of its project and the global wiki, and proposes changes and new pages. It is given the table of contents when the chat starts. A person applies what it proposes (only a small change of a fact is applied by itself). A chat opened in the CLI keeps these tools, and so do chats on agent servers. Other terminal windows cannot use them yet.

Do not write secrets (passwords, keys) into the wiki.

---

The rules and how it works in detail follow.

## The screen

- **Pages**: list, search, read, create and edit. For a page with an unseen automatic update, look at the changes since it was last seen, then mark it as seen or revert to that state.
- **Proposals**: open one, look at the difference, apply or reject. Those you have opened can be selected and applied together; a possible secret, an overlap with an unseen update, or a conflict that is reported or unchecked is decided one at a time, and only one proposal per page can be selected. A global rule can be marked Locked: it is listed first and shown to agents as a locked rule. ↑ ↓ move between cards, Enter opens one.
- **History**: automatic or by a person, from which conversation; each applied change can be reverted.
- **Settings**: automatic apply on or off, and the line limit.

What a person edits on the screen is never an automatic update.

Images and other outside resources in a page are not loaded by themselves: the address is shown, and a click loads it.

## Where it lives

A git repository of Markdown files under `<data dir>/wiki/` (`data/wiki/` in a source checkout). On a machine without git the wiki alone is unavailable, with the reason.

## What is applied by itself

Only a proposal that meets all of these. A person applies everything else.

- It changes only the body of an existing "fact" page of a project.
- Its difference from **what a person last saw** is within 10 lines (configurable; added plus removed lines, so a rewritten line counts as two) and 2,000 characters in total.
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

## From a conversation's agent (MCP)

The `claude` of a conversation (in the chat, or opened in the CLI) uses the wiki through three tools of the MCP server `azito`.

| Tool | What it does |
|---|---|
| `wiki_search` | Searches the wiki of its project and the global wiki |
| `wiki_read` | Reads a page. A long page continues at `nextOffset` |
| `wiki_propose` | Proposes a change or a new page. A person applies it (only a small change of a fact is applied by itself) |

- When the conversation starts, the table of contents is passed as the MCP `instructions`.
- The hub records which conversation a proposal comes from and treats it as having read outside material. At most 20 proposals of one conversation wait for a decision.
- Conversations have the tools, in the chat and in the CLI window opened from it; other terminal windows do not yet. On an agent server the hub has to be reachable from that server (`AZITO_PUBLIC_URL`; a localhost address is not used). When it is not, the conversation starts without the tools and says why (for a CLI window, in the hub's log).
- `claude` connects to the address and port the hub is listening on (so it works with `AZITO_BIND` set to a Tailscale IP). Only an address of the machine itself is used, so the key does not leave it.
- Where a proxy is used, the hub adds that address to the `NO_PROXY` of `claude`. **A `NO_PROXY` set in Claude Code's own settings (`env` in `settings.json`) takes precedence: add the hub's address there too.** Without it the requests, with the key, go to the proxy.

### The key of a conversation

At every start of a runner the hub makes a key and puts it in the environment of `claude` as `AZITO_SESSION_TOKEN`. **Commands that `claude` runs can read it**, so what it can do is limited: For a conversation opened in the CLI, and for one on an agent server, a new key is written to that conversation's `--mcp-config` file (readable by its owner only) instead of the environment.

- It opens `/api/mcp` only. Every other route and WebSocket refuses it, in compat mode too.
- It reads the wiki of the conversation's project and the global wiki only.
- It works only while the runner, or the CLI window, holds the conversation: not after `claude` ends, after the next start, after archiving, or after the project or the server is removed. It expires after 24 hours; each use extends it, and so does the hub while it is connected to the runner (after a long stop of the hub it works again once reconnected).
- The hub keeps only its hash and writes it to no log and no audit entry. If `claude` prints it, it stays in Claude Code's transcript and in the runner's output (and stops working when the conversation's process ends). A proposal that contains it is refused.

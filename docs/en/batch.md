# Carrying out several sub-threads together

Several sub-threads are carried out one by one, brought into one branch, reviewed as a whole, and end in one pull request.
This is the builtin workflow **まとめて進める** (`batch-standard`). For how it works and the API, see
[Headless conversations](./sessions.md#carrying-out-several-sub-threads).

The steps: each sub-thread runs the standard development workflow (plan → implement → review → test → push; no pull request
for a sub-thread), three at once at most → **the review of the whole** (a new conversation looks at the whole difference from
the base branch, and you confirm it) → **the pull request**.

## Before you start

- Use a project whose folder is on the hub's own machine
- Make an execution profile (Settings → Execution profiles)
- Set a git user name and email in the repository or on the hub's machine
- For the hub to open the pull request, register the repository with the project and give it a token

## 1. Open the parent thread

Make (or open) the thread the work is brought into, then **Thread menu** → **Start a workflow**. Choose “まとめて進める”
under **Workflow**.

## 2. Choose the sub-threads

Under **Sub-threads**:

- To make them from issues, **Add from issues** → choose → **Add (N)**. An issue that has a sub-thread already uses it. Added sub-threads stay even if you do not start
- **Request for this sub-thread** can be edited; it starts as the sub-thread's description
- Use **Start after** where there is an order. Without it they start as soon as there is room
- **Request for this batch** goes to the review and the pull request. **At once** is 1 to 3

Where someone outside wrote a text (such as the description of a sub-thread made from an issue), read all of it under
**Written by someone outside** and tick **This text goes to the workflow. I have read it.**

## 3. Check and start

Under **Check**, look at the number of sub-threads, the order, how many at once, the base branch, the combined branch and the
permissions. Press **Trust this folder** if asked, then **Start**.

## 4. Answer when it stops

Follow the progress in the **Workflow** tab of the parent thread. The run goes on when you close the screen. When an answer
is needed, the heading says “Waiting for your answer (N)” and the item is in the **Actions** list.

| What asks | How to answer |
|---|---|
| The plan of a sub-thread | **Answer** on its row → **Approve** or **Send back** → send |
| A question of an agent | **Answer** on its row → write **Your answer** → send |
| A sub-thread that stopped (conflict, failure and so on) | **Merge again**, **Have the AI redo it**, **Skip and go on** or **Stop the whole batch**. Where others wait for it: **Skip what waits for it too** or **Start what waits for it anyway** |
| The review of the whole | Read the number of commits the review added and why. The difference opens from the parent thread's **Activity** → **Changed files**. **Approve**, or **Send back** to have it changed |

The review of the whole fixes only what does not fit between sub-threads and what bringing them together broke. A larger
problem is returned to you without being fixed.

## 5. When it is done

The hub opens the pull request. Its body lists what was taken in and what was skipped, with `Closes #N` for the sub-threads
taken in that were made from an issue (not for an issue that is only a reference). Its title is the parent thread's title
(with `@` and `#` made full-width where someone outside wrote it). A pull request the agent opened first is left as it is.
Check it with **Open the PR** and merge it yourself.

When every sub-thread was skipped, the run says “Finished (nothing taken in)” and goes on to neither the review nor the pull request.

## Going on

After a stop, a failure or a skipped sub-thread, press **Go on from here**. It works in the same worktree and decides for each
sub-thread (**Keep as done**, **Go on**, **Do again**, **Remove**). The rules are in
[Going on from the batch before](./sessions.md#going-on-from-the-batch-before).

## How sub-threads are brought in

- One `merge --no-ff` at a time. Where a worktree differs from what was checked, nothing is done and you are asked
- A conflict is fixed once for each sub-thread; the second is put to you

See [how it works](./sessions.md#carrying-out-several-sub-threads).

## Changing it

Open the definition (TOML) of “まとめて進める” on the workflow definitions screen, and put your changed copy in the hub's data
folder as `workflows/batch-standard.toml` (for one project, `workflows/projects/<project id>/batch-standard.toml`). It is then
used (project, then global, then builtin). The screen does not write definitions.

## Limits

- Only on the hub's own machine (not on agent servers)
- Only sub-threads of one project
- No pull request for each sub-thread; CI runs on the one at the end
- A git user name is needed, or the merge stops
- Where the base branch is not the default branch, `Closes` may not close the issue
- Where the hub has no token, the agent opens the pull request. The hub gives it the title and body, which only an instruction holds it to
- After going back to v0.15.0-rc.3 or earlier, the progress of a run that went on from another cannot be read
- In a workflow of your own, steps after a `threads` step may write files without a `confirm = true` step

## From `/azt-mission`

In Claude Code, `/azt-mission [--parallel] [--base <branch>] [--project <id|slug>] <number | #issue>...` does the same: it
prepares the sub-threads, shows what would run, and starts once you agree. Where they cannot be carried out together (an old
hub, another machine, different projects, tasks that are not sub-threads of one thread), it says why and goes the Unit way.

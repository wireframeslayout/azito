# Carrying out several sub-threads together

Several sub-threads are carried out one by one, brought into one branch, reviewed as a whole, and end in one pull request.
This is the builtin workflow **まとめて進める** (`batch-standard`). For how it works and the API, see
[Headless conversations](./sessions.md#carrying-out-several-sub-threads).

The steps: each sub-thread runs the standard development workflow (plan → implement → review → test → push; no pull request
for a sub-thread), three at once at most → **the review of the whole** (a new conversation looks at the whole difference from
the base branch, and you confirm it) → **the pull request**.

## Before you start

- These are screens of threads: switch to the **new screen** with Settings → Appearance → “Screen” → “New screen (in progress)” (kept in this browser, applied at once)
- Use a project whose folder is on the hub's own machine
- Make an execution profile (Settings → Execution profiles)
- Set a git user name and email in the repository or on the hub's machine
- For the hub to open the pull request, register the repository with the project and give it a token

## 1. Open the parent thread

Make (or open) the thread the work is brought into, then **Thread menu** → **Start a workflow**. Choose “まとめて進める”
under **Workflow** (the standard development workflow is selected at first).

## 2. Choose the sub-threads

Under **Sub-threads**:

- To make them from issues, **Add from issues** → choose → **Add (N)**. An issue that has a sub-thread already uses it. Added sub-threads stay even if you do not start
- **Request for this sub-thread** can be edited; it starts as the sub-thread's description
- Use **Start after** where there is an order. Without it they start as soon as there is room
- **Request for after the batch (given to the later steps)** goes to the review of the whole and the pull request, not to the sub-threads. **At once** is 1 to 3

Where someone outside wrote a text (such as the description of a sub-thread made from an issue), read all of it under
**Written by someone outside** and tick **This text goes to the workflow. I have read it.**

## 3. Check and start

Under **Check**, look at the number of sub-threads, the order, how many at once, the base branch, the combined branch, the
permissions and **Pull request into**. That is what the parent thread names, else the base branch; for a base `origin` does not
have (a local branch, a tag, a commit) it is the repository's default branch. It stands out where it is not the base branch.

For a run that goes on, the line beside it says “A PR that is already open is used, and keeps its target.” (“The earlier PR is
used” where one is on record). An open pull request is used as it is: its target is not changed and no second one is made.
Where that differs, the head of the run says so (“PR #3 goes into main (the check showed release)”); change its target in the
repository if you need to. Press **Trust this folder** if asked, then **Start**.

The pull request is spoken of only where one can come of the run: nothing is said of its target when none is asked for, no step
pushes, or `origin` is missing or a folder on the machine. Where it cannot be told whether `origin` takes one, the screen says it
may not be possible. With a folder `origin` and a token of the registered repository, the hub opens the PR only if the work branch
is in that repository too.

## 4. Answer when it stops

Follow the progress in the **Workflow** tab of the parent thread, which comes forward when you open a thread with a run at
work. Without the tab (a run that is over, a thread opened at a conversation), press **Activity** and choose the run (“#1 · date”)
under Workflow. The run goes on when you close the screen. When an answer
is needed, the heading says “Waiting for your answer (N)” and the item is in the **Actions** list.

A workflow tab left on an earlier run turns to the run at work or waiting when the thread is opened (a reload too). A run that
starts while you look is only told of (“A newer run, #N, is there.”, **Show it**). Coming back to a thread from another counts as
opening it, unless you chose the earlier run after the newer one was there.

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
taken in that were made from an issue (not for an issue that is only a reference). Its title is the parent thread's title;
where someone outside wrote it, the title is “AZITO task N” and theirs is quoted as written in the body. Check it with
**Open the PR** and merge it yourself.

A run that went on from another writes the new list over the body of the pull request the first one opened, only while that body
is still as the hub wrote it: one a person or an AI edited, and one in a repository the hub has no token for, is left alone.

When every sub-thread was skipped, the run says “Finished (nothing taken in)” and goes on to neither the review nor the pull request.

## Going on

After a stop, a failure or a skipped sub-thread, press **Go on from here** on the run that is over. It works in the same worktree and decides for each
sub-thread (**Keep as done**, **Go on**, **Run again**, **Remove**). The rules are in
[Going on from the batch before](./sessions.md#going-on-from-the-batch-before).

The start screen opens with the request, the execution profile and the sub-threads of the run before. A request you were writing is
kept, and the screen says which one is there. Where that profile is gone, choose one (also for a run started by an earlier version,
which did not record it). A sub-thread that cannot be chosen now is left out, with why.

## When the pull request cannot be opened

Where the branch it was to go into is not in the registered repository, you are asked, with the branch named. Bring the branch
back, or open the pull request by hand, then choose **I did it — check again**.

## How sub-threads are brought in

- One `merge --no-ff` at a time. Where a worktree differs from what was checked, nothing is done and you are asked
- A conflict is fixed once for each sub-thread; the second is put to you

See [how it works](./sessions.md#carrying-out-several-sub-threads).

## Changing it

Open the definition (TOML) of “まとめて進める” on the workflow definitions screen, and put your changed copy in the hub's data
folder as `workflows/batch-standard.toml` (for one project, `workflows/projects/<project id>/batch-standard.toml`). It is then
used (project, then global, then builtin). The screen does not write definitions.

- Keep `verify = "push"` on the push step. Without it the hub checks neither the push nor the pull request and opens none (the
  check says “The hub checks no PR. The agent may open one.”)
- A step with `writes = true` after a `threads` step needs a person's confirmation (`confirm = true`) on every route of the
  workflow the sub-threads are carried out with; without one, add a step with `confirm = true` before it

## When something goes wrong

- **It could not be merged (uncommitted files)**: the sub-thread's row names the files (the first ten and how many more). In the sub-thread's folder, add them to `.gitignore`, delete them or commit them, and choose **Merge again**. Files a push left out, and files you approved, do not stop a merge
- **What a push takes**: the push of a workflow does not take untracked files by itself. See [what a push takes](./sessions.md#what-a-push-takes)

## Limits

- Only on the hub's own machine (not on agent servers)
- Only sub-threads of one project
- No pull request for each sub-thread; CI runs on the one at the end
- A git user name is needed, or the merge stops
- Where the base branch is not the default branch, `Closes` may not close the issue
- Where the hub has no token, the agent opens the pull request. The hub gives it the title and body, which only an instruction holds it to
- Versions up to v0.15.0-rc.3 have no batches: stop the ones at work before you go back to one

## From `/azt-mission`

In Claude Code, `/azt-mission [--parallel] [--base <branch>] [--project <id|slug>] <number | #issue>...` does the same: it
prepares the sub-threads, shows what would run, and starts once you agree. Where there is text written by someone outside (always so with a sub-thread made from an issue), you start it on the screen. Where they cannot be carried out together (an old
hub, another machine, different projects, tasks that are not sub-threads of one thread), it says why and goes the Unit way.

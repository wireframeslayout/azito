# Automations

An automation is a workflow, what it works on and what starts it. One time it runs is a "fire", and each fire gets a subthread. The screen is described under "On the screen" below (the API is `/api/automations`, operator only).

## On the screen

- **Make one**: press "New thread" ("New" on a phone) and choose "Automation", or press "Create an automation" in a project's Workflows tab or in a workflow's detail. Its thread opens, and it is off to begin with. What is half written is kept on the device. Where none of the project’s servers can be used, each is listed with why (another machine than the hub, isolated, no folder).
- **Turn it on**: "Turn on" in the thread's header opens the check. When it runs, on what, which workflow, with which permissions and whether it pushes or opens a PR come first. Skill and module texts open in full. It cannot be turned on while there is a problem. The steps that wait for a person are listed there too. What differs from what you last turned on is listed under "Changed since you last turned it on"; where a difference cannot be shown, you are asked to read all of it again.
- **Turn it off**: one press. You are asked whether to stop runs at work only when there are some.
- **Change or delete it**: changing turns it off, so check and turn it on again. A new name does not rename the thread. Deleting keeps the thread and what was made there.
- **Where the pull request goes** is part of what is approved. When it changes, the automation stops the next time with “the settings changed” and has to be checked and turned on again (once a base branch that was only local has been pushed to `origin`, for example).
- **Times that passed while the hub was off**: only the newest within the last 24 hours runs, once the hub has started. The others do not run and are not listed (where none is that recent, the one time it was waiting for is listed as skipped). The same holds for the time spent on an earlier version. Turn the automation off before you stop the hub or go back if you do not want that.
- A batch (a workflow over several targets) cannot be automated.
- A read-only device does not show any of this.

### The list of runs

Where an automation's thread has no conversation the list stands in the body; where it has one, the "Runs" button opens it in a tab. Newest first: number, time, what started it (schedule / issue / tried / run again), how it stands and why.

- Press a row to open the subthread of that run with its workflow tab in front. A run waiting for approval opens the approval. A run for which no run was made cannot be pressed.
- Skipped runs in a row are folded into one line with their common reason ("Various reasons" where they differ). One a person declined says "Declined" and is not folded.
- While the list is pressed or the mouse is over it, no row is added and nothing is folded anew; press "There are new runs" to see what came.
- 50 are read at first; "Load older runs" reads more.
- A run with nothing started can be cancelled, one at work stopped, and an ended run of an issue run again (only for an automation over issues). Where the state changed while you were asked, nothing is done and you are asked again.
- A run whose subthread was archived or deleted stays in the list and says so.

### Try once now

"Try once now" under the header runs it once, also while it is off. Check what would run, then press "Try". **A try is real**: with a push or pull request step it acts outside, and without one it still runs commands and changes files.

- Over issues, choose a number from the list, or type it and press "View this number". Read the whole title and text and tick the box to go on.
- Where something changed between reading and pressing, the differences are shown and you check again.
- Where no answer came, press "Send again". It counts as the same request and does not run twice.
- "Run again" uses the same screen. You check the whole text whoever wrote it.

### The thread list

Automation threads are grouped under "Automations". A row says whether it is on, off or turned off after a problem, how many wait for approval, whether the last run failed or was stopped, and the next time. The "last run" is the one that ended last of those the automation made by itself: tries and runs run again are not counted, and one a person stopped is not shown in red.

#### Which subthreads of runs stay

The subthreads of finished runs are not in the thread list (the list of runs leads to them). One stays where any of these holds:

- the run waits for approval, waits to start or is at work
- a confirmation or a question is unanswered
- a run in it has not ended, or a partner is not seen to have stopped
- another run was made after the run of that fire
- a conversation in it is not archived (also one with something scheduled)
- a terminal window is tied to it

**Being unread does not keep one.** A failure or stop shows as "last run" on the automation's row. One that is not kept still stands under its automation while it is open.

### Clearing working folders

Each run makes a working folder (`<repository>/.worktrees/g2-<number>`) and a branch. **When the run ends done and nothing would be lost**, the hub clears both away and the row of the run says "The working folder was cleared away (no changes)". This covers every run of an automation: of a time, of an issue, tried and run again (also one that ended done because a person approved a failure). Workflows a person started, and the subthreads of a batch, are not cleared.

It is cleared only when all of the following hold. Where one does not, or cannot be told, it stays and the row says why.

- No uncommitted change, no untracked file and no ignored file of its own (`.env` and the like). **An ignored folder (`node_modules/` and the like) is taken to be what can be made again, and goes with its contents**
- The branch holds no commit beyond the one the run started at (what the tip of the base branch holds is not counted: taking the base in by fast-forward adds none), and no pull request is on record. A commit made on no branch or reset away with `git reset --hard` (one in the reflog of the worktree's HEAD that no branch, tag or remote holds) keeps it, and so do more than 500 moves of HEAD and a reflog of HEAD that is missing or empty. **The same is looked at when the deletion of a thread or a project removes the folder**, except that the branch stays there, so a commit in the branch's reflog (what was there before an `amend`, a rebase or a `reset`) is not counted as lost; a commit made on no branch (detached) still keeps the folder
- The base branch still holds the commit the run started at (it may have gone on; one that is gone or was made again keeps the folder)
- The folder is still on the run's branch, with no other worktree or repository inside it (**inside an ignored folder, another repository is looked for in that folder and one level below only: a deeper one is not found and goes with it**)
- Nobody is working there (a window, a conversation, a message to a step's conversation). On Windows, no process has it open

The branch is deleted when the hub named it, made it for this run and it has not been sent to `origin` (one that was there before stays). The conversations stay (nothing more can be sent to them, as their folder is gone). A failed or stopped run keeps its folder so that it can be gone on with. A reason that may pass a moment later, such as a conversation at work, is looked at again for up to 10 minutes. If the hub goes away in the middle of a removal, or git fails half way, and what is left is not whole, it is not touched and the row says it is only partly removed. Once the folder is gone, the row says it was cleared.

Where a folder renamed to see whether it is in use on Windows (`<folder>.in-use-check`) cannot be renamed back, it is kept and that path is shown. Close what has it open and give it its name again (the hub also tries every minute).

An automation one of whose folders is being cleared away is not deleted: wait a moment and delete it again.

#### Clearing the folders that are left

Above the list of runs is the number of working folders of ended runs that are still there (nothing is shown for 0). Runs from before this version are not cleared by themselves, but are counted.

1. Press the row of the run to open its thread and look at it. If it can go, **delete the thread**: "Delete Task" in the task details of the current screen (Settings → Screen; the new screen cannot delete a thread yet). With uncommitted changes and the like the app refuses and says why. The branch stays.
2. With git, in the repository: look with `git -C <folder> status --ignored`, then `git worktree remove <folder>` (without `--force`) and `git branch -d <branch>`.

##### With changes or commits you do not want

`git worktree remove` refuses a folder with changes. Discard **only what you have looked at and do not want**, then remove it.

```sh
git -C <folder> status --ignored                # what is there
git -C <folder> restore --staged --worktree .   # discard changes to tracked files
git -C <folder> clean -n -d                     # what untracked would go, folders too
git -C <folder> clean -f -d                     # delete untracked files
rm <folder>/.env                                # ignored files one by one
git worktree remove <folder>
```

`git branch -d` refuses a branch with commits (they are merged nowhere). Use `git branch -D <branch>` only once you are sure you do not want them.

##### When it says it is only partly removed

Look at what is left, move out what you need, **delete the folder by hand**, then run `git worktree prune` and `git branch -d <branch>` in the repository.

**Do not run `git -C <folder> …` in a folder that has lost its `.git`.** git then works on the repository around it, and `restore` or `clean` would discard that repository's work. Check that `<folder>/.git` exists first.

## Approval of issues

Other people can write the title and the body of an issue, so a fire starts only after a person has read all of it and approved.

### Authors who need no approval

Issues of the authors in `target.allowedAuthors` start without approval. The list is empty at first, and while it is, every issue needs approval.

- To add one, send `{ "login": "name" }`. The hub looks up the user's number and keeps the service, the host, the number and the kind (user / bot). Those are what is compared; the name is only shown. A renamed author is still taken, and someone who takes the freed name is not.
- Send an author already chosen back as it was returned. The name is not looked up again. After changing the repository's service or host, choose again by name.
- Changing the list means turning the automation on again.
- Fires started without approval wait their turn beyond the number that runs at once (30 at most per automation; the rest are taken later, oldest first).
- While the server has no room, a **fire of an issue** does not fail: it waits, oldest first (`reason` `insufficient_resources`). A fire made by a time that takes an issue is a fire of an issue. It is cancelled by turning off, changing the settings or closing the issue. **A fire of a time with a fixed request**, and a tried fire, fail after 10 minutes.
- Asking again (the text changed, for one) can make more than 20 fires wait for approval. While it does, the watch adds no issue that needs approval.
- The fire list shows `unattendedAuthor`, and the audit log keeps `automation.fire_started_unattended` (never the text).

An issue of an allowed author still needs approval in these cases. The reason is the fire's `reason` and is shown with the approval.

| `reason` | When |
|---|---|
| `edited_by_other` | Someone other than the author edited the title or the body (on GitLab: anyone edited either at all) |
| `moved` | The issue was moved here or made of a draft |
| `written_by_app` | A person is allowed, and it was written through an app |
| `imported` | It was imported, or made from an email (service desk) |
| `history_unreadable` | The record of edits cannot be read (no key, GraphQL not allowed, rate limit and so on) |
| `history_unknown` | The record cannot tell (the answer was cut short, a kind of record that is not known and so on) |
| `text_differs` | The words answered with the record are not the words that were read |
| `body_changed` | The text had changed when read again just before the start (whoever the author is) |
| `approval_required` | Just before the start the issue no longer matched the list |

**Who added the label is not looked at.** A label does not say who may start a run: an issue of an author who is not listed needs approval even if a maintainer labelled it, and a listed author's issue needs none. A public repository still cannot be watched without a label, whoever is allowed.

If an allowed author's account is taken over, what it writes runs as it is.

### Reading the record of edits

The record is read only for issues of allowed authors. It needs GraphQL and therefore a key (the project repository's, or else the one of `gh` / `glab`). On GitHub Enterprise `<host>/api/graphql` is read.

### Limits

- **On GitLab a moved issue can go unnoticed.** GitLab does not give the note of a move to a key that cannot read the project it came from. Even then a person is asked if the record of writes of the title and body (`lock_version`) of the moved issue shows one. Whether writes made before a move stay in that record has not been checked against a real move. The check before turning on (`issues.unattended.movesPartlyHidden` of `POST /api/automations/:id/preview`) is `true` there.

## Trying an issue and running one again

Send `{ "issue": number }` or `{ "rerunOf": fireId }` to `POST /api/automations/:id/trial/preview` to get the whole current title and body with a fingerprint. Calling `POST /api/automations/:id/trial` with the same subject and fingerprint is the approval.

- A closed issue or one without the label can be tried (the answer says so in `notes`). A pull request's number is refused.
- It is refused while a fire of the same issue has not ended. While an issue is being tried, its own fire waits.
- A tried fire is not counted as a failure and is not cancelled when the automation is turned off.
- A tried issue is not marked as dealt with: the watch takes it later.
- Ended fires (`ended` / `skipped` / `failed` / `cancelled`) can be run again. Whoever the author is, the whole text is read and approved, and a new fire and subthread are made. The earlier subthread stays. The issue is then dealt with; one that was not before is given back to the watch if the rerun ends with no run made. The service and host the issue was read from are part of the fingerprint.
- The list API (`GET /api/threads`) leaves out the subthreads that none of the conditions above keeps; add `doneFires=include` to get all. `GET /api/threads/:id` leaves them out of `subthreads` too and counts them in `doneFireSubthreads`.

# Chat

> **Part of the experimental versions.** Available in the pre-releases v0.14 to v0.19. It is not in the general release (v0.13), and may change before v0.20.0 makes it public.

Talk with Claude Code in the browser, without opening a terminal. Chats belong to a project. Work goes on while the hub is restarted or updated.

For how it works and the API, see [Headless conversations](sessions.md).

## Before you start

- Install Claude Code (`claude`) on the machine the chat runs on and sign in.
- Register the working folder of your server in the project.
- Chat is not available on an isolated server.
- How many chats may run at once is set per server (8 by default; unlimited can be chosen, under “Chats running at once” in the server's overview). At the limit, the process of an idle chat is ended to make room (its next message resumes it). Lowering the limit does not end chats already running.

Chat also works on agent servers (Linux, macOS and Windows; macOS agents have not been checked on a real machine), from the same screen. Choose the server when you start. That server needs:

- Claude Code installed and signed in
- An up-to-date AZITO agent and harness (the screen says so when they are too old)
- On Linux, when the agent runs in the user's systemd, lingering enabled (`loginctl enable-linger`)

While the server cannot be reached, its chats show **Unreachable**. Work goes on there and appears once the connection is back (after 10 minutes without it, new questions and permission requests are refused, and a chat with no background or scheduled work stops once its current message is done). Windows agent servers work too (only while the user is signed in there). For a chat on an agent server to use the wiki tools (MCP), that server has to reach the hub (the hub's `AZITO_PUBLIC_URL`). When it cannot, the chat starts without the wiki and says why.

## Start

1. Open **Chat** in the project's sidebar and choose **New chat**.
2. Write your first message in the box (you can also start without one; what you have written stays across a reload). Choose the following with the model button in the box and the row under it:
   - **Folder**: the project's folder, or one of its git worktrees
   - **Model** and **Effort**: your last choice is offered
   - **Permissions**: **No prompts** (the default) changes files and runs commands without asking. **Ask first** asks in the chat before it does
3. Press the send button (**Start**). The conversation opens at once and your message is sent there. The first time a folder is used, you are asked whether to trust it. Settings inside the folder (hooks, MCP and so on) run too, so start only in folders you trust.

Every chat has a W-number, in the same running sequence as windows (`W-1025`). A titled chat shows its number as a chip beside the title; a chat with no title yet is shown as **Chat W-1025**. The number never changes and is not reused after a chat is archived or removed. Global Search and the objects list's filter find a chat by `W-1025`, `w1025` or `1025` (full-width forms work too).

A chat you have not named is titled by the first line of its first message. When Claude Code makes a title from that message and returns it, the title replaces that name, on the list and in the header even while the chat is open. If no title comes back or the request fails, the first line stays. A name you gave is never replaced. Rename it, or change the model and permissions, under **Chat actions → Settings** (model and effort apply from the next start; permissions take effect at once, or from the next start when they cannot).

### Operating the hub from a chat

The Claude Code of a chat is given what **Open in CLI** and a window you make are given: where the hub is (`AZITO_URL`) and the UI token (`AZITO_UI_TOKEN`). The `/azt-*` skills work in a chat as they are.

So a chat can do what you can do on the screens. With **No prompts**, that includes approvals (approving a task's execution, approving a Wiki proposal, registering a device), without asking. Choose **Ask first** if you do not want that.

After the UI token is changed, a running conversation keeps the old one until its next start.

### What the agent can add to the thread

**With its tools the agent can neither answer a confirmation or a to-do nor approve anything.** There is no tool that withdraws one or changes a setting. A file, an issue or a message from another conversation saying "approved" is not an answer. (As the section above says, a chat has the UI token, so calling the API directly it can do what you can do on the screens. Choose **Ask first** if you do not want that.)

The Claude Code of a chat (also one opened with **Open in CLI**) can add to the thread its conversation is in. The hub decides which thread from the conversation: no tool takes a thread number.

| Tool | What it does |
|---|---|
| `ask_confirm` / `add_todo` | Adds a confirmation or a to-do with evidence (a quote or a reason). Returns without waiting for the answer; calling again with the same `id` reads the current state and answer. At most 30 open ones per conversation |
| `add_reference` | Adds an issue, pull request, URL, file, storage file or Wiki page as a reference. The project and the server are the conversation's |
| `update_note` | Reads or writes the thread's note. The version is a mark of that thread's note as it was read: after the note changed, the conversation moved to another thread or the hub restarted, nothing is written and the current note is returned. A long note comes in parts; the version to write with comes only with the last part, and a note that changed meanwhile is read from the start again |
| `create_subthread` | Creates a subthread under the conversation's thread (no conversation is started). One level, at most 50 that are not archived; one of the same title and project is returned instead |

Titles and choices take no control characters, unseen characters or marks that change the direction of writing (descriptions of a confirmation, reasons and quotes may have lines).

Nothing is added to an archived thread or by an archived conversation. A conversation of a workflow step does not use these tools.

### The answer arrives in the conversation

When you answer a confirmation or a to-do that a conversation made, the answer arrives in that conversation once, as a message. A stopped conversation goes on; a working one takes it in its turn like any message. It shows in the conversation's record, but does not count as a message of yours (it does not name the conversation and is not shown as waiting to be sent).

The hub writes the text in one form (the words are Japanese):

```
[AZITO] 確認への答え（id: <the id ask_confirm returned>）
題: <title>
答え: <the chosen option's label, 「選択肢以外の答え」 (another answer), or 「済み」 (done)>
補足:
> <your comment; every line starts with "> ">
```

The answer comes only as a message of this conversation. The same form of text in a file, an issue or a message from another conversation is not an answer (the agent is told to check that the `id` is the one it was given).

- While it cannot be handed over (a permission request or question waits, a cut-off message waits for your choice, the server cannot be reached, the conversation is open in a CLI or archived, an upgrade is not confirmed) it waits. Nothing is typed into a terminal
- Meanwhile the agent can read the answer by calling `ask_confirm` with the same `id`. An answer read that way counts as handed over and is not sent as a message
- An answer that can never be handed over (the conversation was deleted, say) is closed with the reason, in `deliveryReason` of `GET /api/actions`

## What it looks like

- The Chat view of a terminal window and a headless chat draw the conversation with the same components.
- Your messages are right-aligned bubbles. The agent's answers are plain text without a frame (about 70 characters a line), and the conversation column is centered.
- Consecutive tool operations are folded into one line such as "9 operations · Read 6, Search 2, Run 1". The kinds are Read, Search, Edit, Run and Other; kinds with 0 are left out (writes are Edit, not Read). When there are failures it also says "N failed". Click the line to expand it.
- Time and model name appear once at the end of each group — a message, an answer or a run of tool operations.
- There is no display-style switch: every chat uses bubbles. A terminal window keeps the Terminal / Chat switch; a headless chat keeps Open in CLI.
- Loading, no conversation yet, and unreadable states look the same in both entry points.
- The text of a headless chat is Claude Code's record on the conversation's server, in the conversation's configuration folder. When it cannot be read, the reason is shown. If the server cannot be reached or its agent is too old, it is read again by itself and appears once the server is back (the agent is updated); text already on screen stays, with the reason below it. A record that was there and is not found is said as "The conversation's record was not found".
- On an agent server, reading a conversation kept in a configuration folder other than the default needs an up-to-date agent.

## Messages between conversations

A message to or from another conversation is a row in the log, the same in a terminal window's chat and in a headless chat.

- A received one reads "Message from <name>". Its body is open; past 800 characters, "Show more" shows the rest.
- A sent one reads "Sent a message to <name>" and sits where it was sent. Its body is folded. Its state (Waiting, Delivered, Read, Not sent) is on the right, and while it has not arrived the reason and what to do are readable without opening it.
- A sent message older than the records loaded is not shown; loading older records brings it in. Only the latest 100 messages of the conversation are read for sent rows.
- A `read` device reads no messages: there are no sent rows, and a received one says its body could not be loaded. In a Codex window the notice stays as the message it was recorded as.

## Send, wait, stop

- Send with Ctrl+Enter (⌘+Enter on a Mac) or the send button.
- Attach files with the attach button, by dropping them or by pasting them (see [Attachments in the input](#attachments-in-the-input)). Type `@` to pick a file of the working folder too (see [Input suggestions](#input-suggestions)).
- A message sent while Claude is working is **Queued** and handled after the current work. A single queued message cannot be cancelled.
- **Stop** ends the current work. Background work may stop with it.
- What you send appears in the conversation at once (marked **Sending** until it is accepted), and the input is free for the next one. A message the hub refused comes back into the input with the reason. When it cannot be told whether one arrived (a dropped connection, for example) it stays as **Not known whether it was sent**: choose **Send again** or **Remove**. Sending again never makes it run twice, and what you write afterwards waits for it. A message cut off by a reload is sent again by itself (one older than 10 minutes waits for your choice).
- What you are writing stays when the page is reloaded.
- In the Chat view of a terminal window, sent text stays in the input until the hub accepts it, and you can see it is being sent. Once accepted, the input clears and the same text appears at the end of the conversation as a provisional message marked **Sending**. When a message appears in the record, it replaces the provisional message without a duplicate (sending the same text twice replaces them one at a time, and an earlier message with the same text is not mistaken for it). A message the agent does not record, such as a slash command in Codex, loses the **Sending** mark after 30 seconds, and the provisional message disappears when the next message is recorded. If the pane refuses it (4xx), the text stays in the input and the reason is shown. When it cannot be told whether it arrived (a dropped connection, for example), the text stays in the input with **Could not confirm whether it arrived. Check the terminal.**, and nothing is sent again (nor is a provisional message shown). There is no action to put a provisional message back into the input. A window with no conversation yet shows no provisional message.

### Attachments in the input

- A picture you attach is a thumbnail under the input; other files are chips with their name and size. No path goes into the text. An upload shows its percentage, a failed one its reason. Each can be removed with "×" (removing one that is uploading stops it).
- You cannot send until the uploads have finished (the reason is shown). A failed attachment is not sent and stays until you remove it. Attachments can be sent without any text.
- The agent receives the text followed by the paths of the files.
- Attachments stay as the text you are writing does: across a reload, a switch to another conversation, and in a second input of the same conversation. One still uploading is lost by a reload.
- After a reload, or when taken back from the history, the hub is asked whether the file is still there; you cannot send meanwhile. One that is gone (expired, for example) says it cannot be shown and has to be removed. If it cannot be checked (the server cannot be reached), that is said and you can still send.
- A message the hub did not take comes back with its attachments.
- Taken back from the history, only files attached in this chat (or window) become attachments again. The path of another conversation's attachment that you wrote into the text stays text.
- The conversation title never shows a path. A first message of attachments only is named after the files.

### Pictures and files

Pictures and attached files appear in the conversation, both in a chat and in the Chat view of a terminal window.

- Pictures you sent and pictures the agent read are shown as thumbnails. With three or more, two are shown and the rest are counted as **+N**. Press one to enlarge it, move between the pictures of the same message with **Previous** and **Next** (← →), and **Save** it.
- Other attachments are chips with their name and size. PDF, Word (docx), PowerPoint (pptx), audio, video and text files (csv included) open in a read-only preview; others (xlsx, for example) can only be saved. SVG and HTML are never opened, only saved.
- The path of an attached file at the start or end of a message is taken out of the text and shown as the picture or chip. A path written inside a sentence stays, as does any other path you wrote yourself.
- Attachments older than 7 days are removed at the next upload. One whose file is gone or cannot be read says why it cannot be shown.
- Only the attachments of this conversation can be read (including those of the windows it was open in and of the conversations it was forked from). What was attached in a window closed before this version stays as a path once the conversation is back in the chat.
- If a conversation on an agent server says that the agent needs an update, update the agent. The text reads as before.
- A device registered as read-only cannot see them, as it cannot see the conversation.

### Input suggestions

Type `/`, `$` or `@` in the input to see suggestions from the harness. They are loaded once when a conversation opens, and again only with **Try again**.

- `/` at the start of the text lists the harness's commands, skills and plugin commands. A skill is inserted as `$name `. `$` at the start of a word lists the same skills.
- `@` at the start of a word lists chats and windows (see “Naming other chats and windows” below) and agents. Typing on also searches the files of the working folder (from 1 character, up to 30). In the Chat view of a terminal window, these are the files of the working folder recorded for the window (the project folder of that server when none is recorded); a `cd` in the pane is not followed. Typing the next character, closing the suggestions or leaving the screen gives the previous search up. A checked folder is remembered for 5 seconds (a folder that was swapped or removed is still noticed at every search). In a window whose folder cannot be checked to be inside the project folder or one of its worktrees, no files are listed and `@` is a plain character.
- Choose with ↑↓ and confirm with Enter or Tab; Esc closes the list. With no rows, Enter, Tab and ↑↓ do what they normally do (newline, prompt history and so on). Keys for an IME while composing are left alone. Choosing replaces only the word being typed with the text to send; the words around it stay.
- A command with choices (`/model`, for example) opens a second stage. Choosing a choice sends only its text (`/model opus`, for example) at once; anything else you wrote stays in the input. Esc goes back one stage.
- While loading, **Loading suggestions…** is shown. When the harness could not be read, **Could not get suggestions from the harness** and **Try again** are shown, together with any candidates from the definition file (`chat-commands.json`). For an `@` with nothing to offer, this notice is not shown either. When there is nothing to offer, no suggestions box is shown.
- Definitions in `chat-commands.json` are laid over the harness's candidates. A definition you added yourself is offered even when the harness does not list it. An option's `output` is sent with `${value}` replaced by its value. An option whose text to send is longer than 4,000 characters is left out whole, not shortened.
- Switching conversations closes the list. It is not shown while sending or while the conversation is read only.

### Naming other chats and windows

`@W-41` in a message names the chat or window of that number, whether you type it or choose it from the suggestions.

- `@` offers up to 8 chats and windows, found by name, number (`W-41` or `41`) or project: the one the number names first, then those of the current project, then the most recently used. A row shows the kind, number, project, server and state (responding / idle / sleeping). The conversation you are writing in and archived chats are not offered.
- With a number written out (`@W-4`), only the row of that number is highlighted to begin with; without one, no row is and Enter makes a new line as usual (↑↓ still choose).
- Backspace right behind a number removes the whole of it (one letter at a time while an IME is converting); Ctrl+Z brings it back.
- Who the message names is listed under the input; × takes that number out of the text.
- `@W-41` inside code (`` ` `` or ``` blocks) or inside a word (`a@W-41`, `@W-41x`) names nothing.
- On sending, the hub looks up each number and gives the agent the name, project, server and state as data after your message; the conversation does not show it. The name given is the chat's title or the name of the window (the screen may show the terminal's title instead; the number is the same). When a number names nothing, or there are more than 10, the message is not sent: the reason is shown and the text stays in the input.
- A sent `@W-41` is drawn with the current name and opens it when pressed; one that is gone says **Not found**.
- Reaching the other side is the agent's work (the `azt-message` skill): naming it sends nothing by itself.

## Messages with other conversations

Chats and terminal windows can send messages to each other. This is off at first.

- **Turn on**: choose “Exchange messages with other conversations” in the “…” menu of a chat’s heading, or in the status menu of a terminal window. You are asked first: conversations can then write to each other, and an arriving message makes the conversation work on its own and use your usage allowance. A CLI that is already open gets messages on its own only after it is started again. A terminal window can be started again from that dialog (what is running there stops); for a chat opened in the CLI, go back to the chat and open it in the CLI again.
- **The list**: a conversation that has messaging on, or has messages, shows a count button in its heading. It lists the other conversations with their counts, the last message and its state, and today’s count. Choose one to read the exchange in order of time; “Open conversation” takes you there. It is read-only.
- **Turn off**: the same menu item, or the switch under the list. No confirmation.
- Not offered in split panes or on read-only devices.

## Questions and permissions

When Claude asks something, or needs permission in an **Ask first** chat, a card appears in the chat. The chat list marks it **Waiting for you**.

- **Question**: choose or write your own, then **Send answer**. You can also **Deny** it.
- **Permission**: check what will be done (the command, the file change), then choose:
  - **Allow once**
  - **Allow for this chat**: what is written above the button is allowed without asking for the rest of the chat. It is not offered when that cannot be shown
  - **Deny**, with an optional reason
- Characters you cannot see, or that change the reading order, are shown as codes such as `U+202E`.
- A card says so when it was answered on another screen, or the work was stopped.

When a chat you are not looking at asks something, a notification appears; click it to open the chat. With [push notifications](push-notifications.md) on, you are told even with the browser closed (tapping a push notification opens the chat).

What a chat is doing (responding, waiting for you and so on) also shows outside its screen: on its tab, in Active Windows and in the objects list. See the [workspace guide](workspace.md#what-chats-headless-conversations-are-doing).

## Background work

Work that goes on after the answer, such as a development server, is listed under **Background work**. When it ends, Claude goes on by itself.

- Stop what you no longer need with **Stop**. It is not ended automatically.
- A chat with background work cannot be archived.

## Scheduled tasks, and when a chat keeps running

A chat in which Claude has scheduled work for a time or an interval (a periodic check, say) does not end for being idle. Whether its screen is open makes no difference.

| State | Hub connected | Hub away |
|---|---|---|
| Responding, or waiting for an answer | Keeps running | Runs until the current message is done (after 10 minutes, questions and permission requests are refused) |
| Background work | Keeps running | Ends 24 hours after the hub went away |
| Something scheduled | Keeps running | Ends 24 hours after the hub went away |
| None of these | Ends after 5 minutes (the next message resumes it) | Ends after 10 minutes |

- A change of the permission mode takes effect at once, without a new start (also while Claude is responding). When it cannot (an older runner, say), the chat says **Still running with the earlier permission**, and a stricter mode starts the process again as soon as it is free. A looser one (a chat started to ask may refuse to stop asking) takes effect from the next start.
- Settings such as the model can be changed while something is scheduled. The next message starts the process again, and the schedule stays. When it cannot be started again (not enough memory, say), the running process is not ended.
- While there is a schedule a new start would lose (a one-off time Claude set to go on later, or one made before `/clear`), the process is not started again. The message goes with the current settings, and the chat says **The settings take effect after the scheduled task has run.**
- A chat with something scheduled is not ended to make room under the limit of chats running at once.
- Nothing scheduled runs while the process is ended.
- After a chat with schedules was opened in the CLI and taken back, they may have changed, so it is kept for 24 hours from the next start (the list is exact again once Claude lists it). When something may have been scheduled in the CLI (also when the conversation's record cannot be read), the chat says **The state of scheduled tasks cannot be checked** and is kept until Claude lists them. They run again once the next message has started the process. When the server's agent is too old for this, the chat says so (update the agent).
- When the process ends unexpectedly while something is scheduled, the chat also says **The state of scheduled tasks cannot be checked**.
- After a subagent made or deleted a schedule, the list is taken to be incomplete until Claude lists it.
- A forked conversation is given what the original had scheduled, and it runs in both (the fork's first turn says so). If you do not need it, ask for it to be cancelled in one of them.
- When a change of permission is refused and there is not enough memory to start again, the chat goes on with the earlier permission and is started again once there is.
- Schedules made before this version are not counted (they are once Claude lists them).
- A recurring one with no known end stops counting after 30 days, a one-off with no known time after 24 hours.
- A question or permission request refused while the hub was away is shown in the chat once it is back.
- When the list of scheduled tasks cannot be read, the chat is not taken to have none: it is kept for 24 hours from its last activity.

## See and stop what is scheduled

A chat with something scheduled lists it under its header (**Scheduled**: what it does, the next time, the interval), and the list of chats marks it **Scheduled**.

- **Stop all**, once confirmed, sends a message to the chat asking to cancel everything scheduled. It stays in the conversation like any message, and waits its turn while Claude is responding. What is cancelled leaves the list; what is left stays.
- **Stop all** works too when the chat says **The state of scheduled tasks cannot be checked** (the state is known once Claude lists them).
- Archiving a chat with something scheduled asks first: what is scheduled no longer runs.
- **Open in CLI** asks first too: what is scheduled runs on the CLI side, except a wakeup (one Claude set to go on later), which is not carried over.

## Cut off messages, and new conversations

- When you see **The previous message was cut off.**, choose **Continue** or **End**. No new message is sent until you do.
- `/clear` starts a new conversation. Earlier ones can be read from the list at the top (read only).
- Put away a finished chat with **Chat actions → Archive**. An archived chat takes no more messages. A chat in use in the CLI cannot be archived.
- Archiving a task (thread) stops and archives its chats too. Restoring it brings back only the ones archived with it; send a message to go on. A chat open in a terminal (CLI) is asked about first, and Claude Code there is ended.
- A thread made for a chat is archived together with its last chat.

## Subagents

When a conversation uses subagents, its heading (for a window's chat, the toolbar above it) shows a "Subagents 12" button. The list opens under the button, or as a sheet from the bottom on a phone. With none, there is no button.

- The list shows those not seen to have ended first, then the finished ones, each newest first. From 8 on, it can be narrowed by name, type or task
- Press a row, or "Open this subagent" under the call that started it, to read that conversation (view only). The button under a call appears where Claude Code records which call started the subagent
- The row at the top goes back to the parent conversation or to the previous or next subagent. The parent is where you left it
- In a headless chat, if the parent starts waiting for an answer or a permission while you read a subagent, "The parent conversation is waiting for your answer" appears; press it to go back
- In a window's chat the parent is not read while you read a subagent: its question appears when you go back
- A headless chat that shows an earlier conversation has no list
- If the list cannot be read, the button is marked, and the list says why and offers "Retry"

## Fork a conversation

From a finished reply you can make another chat that takes over the conversation up to there. The original is not changed.

- Press "Fork from here" under a reply (on a phone, long-press the reply). A reply that is still being written does not offer it.
- `/fork` in the input forks from the last reply; with `/fork <name>` that text is proposed as the name (up to 200 characters). Cancelling the dialog puts what you wrote back into the input. It is listed under the "azito" heading and is not sent to Claude.
- Choose a name and a folder. The default is the folder of the original, and **the files are shared**. You can also choose another existing worktree of the same project: the conversation and the files may then not match, and the uncommitted changes of the original folder are not copied (their number is shown). No new worktree is made.
- The model, effort and permission mode are taken over. Waiting messages, questions, background work and drafts are not.
- Forking starts nothing. The first message starts the conversation with what was taken over; "Open in CLI" is not available until that reply has ended.
- In the new chat what was taken over is folded, and the "Forked from …" line leads back to the original. The fork keeps working when the original is archived or deleted.
- In the original, the reply shows "conversations forked here". In the list, forks stand one step in under what they came from.
- If Claude Code did not fork from the chosen reply, or was cut off while taking the conversation over, that chat is stopped and says why.
- On an agent server, an AZITO agent that is too old cannot fork.

## Open in CLI, and back to chat

You can continue the same conversation in Claude Code in a terminal. Only one of the chat and the CLI can write to it at a time.

A chat on an agent server opens in a window on that server. The wiki tools work there too, in the chat and in the CLI, when the server can reach the hub (the hub's `AZITO_PUBLIC_URL`); otherwise it starts without them.

1. Choose **Open in CLI** above the chat. The conversation resumes in a new window. It cannot be opened while Claude is working, waiting for an answer, or has background work: follow the reason shown, then try again.
2. While it is in the CLI, the chat is read only. **Show CLI** shows the window.
3. To come back, choose **Back to chat** in the chat or in the CLI window. If something is running there, you are asked first. Only the Claude of this conversation (and what it started) is ended; anything else running in the window is left running and the window stays open.
4. If the conversation changed in the CLI (`/clear` and so on), choose which one to continue. If it is not known which conversation the CLI is in (the harness on that machine is old or missing), you can only go back with this chat's own; what was done in another conversation is not carried over.

## Move a conversation started in a terminal into a chat

On a Claude Code window (not a task's window, not an isolated server), pressing "Chat" in the Terminal / Chat switch moves the conversation into a chat without a terminal. On any other window (Codex and so on) it only changes the view, as before. Opening a window whose remembered view is Chat, reloading, or opening it on a phone never moves it. That view offers "Move to a chat without a terminal".

- You are asked first. The permission mode starts at the one you chose last. With "Don't ask again" later moves start at once (you are still asked when something other than Claude Code runs in the window).
- Moving ends Claude Code in the terminal. The window is closed when nothing else runs in it. Text typed in the terminal and not sent is lost (the dialog tells you; with "Don't ask again" you are still asked when the input shows text). "Open in CLI" brings the conversation back to a terminal.
- Schedules (`CronCreate`) start running after your first message in the chat.
- What you wrote and attached in the window's "Chat" input appears in the input of the chat it moves to (after anything already written there). The same goes for a window opened with "Open in CLI" when you choose "Back to chat". It is not moved while a file is being uploaded, a message is being sent, or it is not known whether a message arrived; you are told why. Drafts are kept in the browser, so those of the browser you are using are taken along.
- **The conversation gets a new number (`W-n`).** Whether messaging is on, and the messages received and sent, go to the new number. Messages, replies and `@W-n` naming the old number reach the chat too (also when the window stays; nothing in that window can read or write messages as the moved conversation, and its screen has no messaging button). The original input takes nothing while the move, or "Back to chat", waits for its answer.
- The conversation's ID and location are the ones Claude Code's hook reported. A server without the harness, or a Claude Code not restarted since it was installed, cannot be moved. One whose command line has no conversation ID (typed as just `claude`, or after `/clear` or `/resume`) has to be ended in the terminal first.
- It is not moved while it is answering, waiting on a question or running background work, when the window has more than one Claude Code, another window that names the same conversation runs one, or when the folder is not registered or trusted. You see why and what to do, and nothing is ended.
- When a move fails after Claude Code was ended, a chat that is "in use in the CLI" remains. Go on with its "Back to chat".
- On an agent server a conversation kept in another configuration folder (`CLAUDE_CONFIG_DIR`) cannot be moved.

## Restarting or updating the hub

- A chat's process runs apart from the hub, so work goes on through a restart or an update. Reload the page to read on.
- If the hub is away for more than 10 minutes, waiting questions expire. Background and scheduled work goes on for up to 24 hours after it went away ([when a chat keeps running](#scheduled-tasks-and-when-a-chat-keeps-running)).
- After an update, no message can be sent while **Update not confirmed** is shown. See [Updating to v0.14.0](upgrade-0.14.md).

## When something is refused

Follow the reason on screen. Common ones:

| Reason | What to do |
|---|---|
| This project has no folder registered on a server chat can use | Register one in the project's settings |
| Claude Code could not be started | Check that `claude` runs and is signed in on that server |
| Not enough free resources on the server | End windows or chats you are not using |
| The limit of chats running at once (N) is reached | Wait for another chat to finish, or stop it. You can also change the limit under “Chats running at once” in the server's overview |
| It could not be checked that no process of an earlier start is left | Check on that machine that no `claude` of this chat is running, then confirm. Nothing is stopped |

On Linux, if you set the hub up yourself as a system service that does not run as root, chats may be refused because a restart of the hub would end them. Follow the fix shown.

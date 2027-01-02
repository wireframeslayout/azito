# Workspace Guide

The Workspace is the primary interface for interacting with a project in AZITO. It combines terminal access, agent management, file browsing, and issue tracking into a single, tab-based view.

AZITO disables prompt suggestions when it starts a new Claude Code process. A window started outside AZITO or before this version may still show suggestions; chat may refuse to send and explain why. It then shows the text seen in the input (the first 200 characters) and a Send anyway button. Choosing it sends your message after checking once more that the input still shows the same text. A suggestion is replaced by your message; a draft gets your message added to it and both are sent. If the input has changed, nothing is sent and the new text is shown.

## Layout

The Workspace is divided into four areas:

```
+------------------+-----+------------------+----------------------------+
| Project Bar      |     |                  |                            |
| (left edge)      | Act.| Sidebar          | Main Content Area          |
|                  | Bar |                  |                            |
| [Project 1]      |     | (context list)   | (terminal, file preview,   |
| [Project 2]      |     |                  |  task logs, etc.)          |
| [Project 3]      |     |                  |                            |
+------------------+-----+------------------+----------------------------+
```

- **Project Bar** -- A narrow vertical bar on the far left showing all your projects. Click a project name to switch.
- **Activity Bar** -- Icon buttons that switch the sidebar mode.
- **Sidebar** -- Shows context-specific lists and controls depending on the active mode.
- **Main Content Area** -- Displays the content for the selected tab (terminal, file, task log, etc.).

Sidekicks (tagged skill packages), Units (the team that runs an operation), and Operations (execution
runs of a Unit) are global resources shared across all projects, not something bound to a single
project. They aren't part of the per-project sidebar — open them as tabs in the main area from the top
**Units** / **Sidekicks** / **Operations** navigation links.

## Switching screens (the new screen, in progress)

Settings → Appearance → "Screen" chooses the outermost frame of the workspace: "Current screen" (the default) or "New screen (in progress)". It switches without a reload and is saved in that browser only (another tab of the same browser changes when it is reloaded). If the browser cannot save it, the choice lasts until the next reload.

- With unsaved file edits or an open input form, you are asked first, with their names. Half-typed input inside panels may be lost too.
- Back on the current screen, tabs, splits and the sidebar are as they were. A half-written chat message and a message being sent are kept on either screen. Terminals reconnect.
- Each screen remembers its own selected project.
- The left side of the new screen is a one-column sidebar: search and settings, the destinations (New thread, Actions, Projects and Environments; the "+" of Environments adds a server), the [thread list](#the-thread-list-the-new-screen), Active Windows, and "Back to the current screen". It stays while a global page such as Settings or Environments is open.
- The sidebar can be folded away. Its width is 200–600px (320px at first): drag its right edge or use the left and right arrow keys, and double-click to reset. Both are saved in the browser. At 768px and below it gives way to the [menu at the bottom](#on-a-phone-new-screen).
- When search, a notification or Active Windows asks to open a task or terminal there, you can choose "Open in the current screen". A chat opens in the tab of the thread it belongs to.
- The browser's "back" and "forward" select the tab looked at before (the tabs inside a thread too); with the screen split, each pane goes back to what it showed. A closed tab, and an entry that would change nothing, is passed over. Choosing the same tab again, or a new title, adds nothing to the history. Switching between the conversations of a thread is not part of it. No tab is closed or made anew, so what is half written and unsaved stays. The history holds numbers of tabs only, never a file's path.

### On a phone (new screen)

At 768px and below, a menu of five at the bottom takes the sidebar's place: Threads, Actions, New, Projects and Menu. A device that only reads has no "New".

- **Threads**: the thread list over the whole screen, with a title and search at the top and the "Threads" and "Automations" parts under them. A heading folds its part (remembered on the device) and is marked with what waits for you; "+" on "Automations" adds one (not on a device that only reads). "⋯" on the "Threads" heading is the archive. It shows the newest 30 at first (the sidebar shows 7). A row's menu opens on a long press; for a keyboard or a screen reader each row also has a button "Menu of (title)", seen once it has the keyboard.
- Under the list the active windows stand fixed, open at first (folding them is remembered). It lists only what is at work or waits for an answer (the latter first); what has ended is folded behind the "Ended windows" row, with the seen history and its removal. They take half of the list at most and scroll inside, and are not shown with none.
- **Actions** (the number waiting in an orange dot), **New** (what was written is kept) and **Projects** (the list).
- **Menu**: search, environments ("+" adds one), settings, the archive, usage, server health, and back to the current screen.
- **The bottom menu is not shown inside a thread or a conversation, nor on the detail of a confirmation or a to-do.** It is also hidden while the on-screen keyboard or a terminal's row of keys is shown.
- **Back**: every screen that is not a place of the bottom menu has "‹" at the top left. It does what the device's "back" and swipe do: back to where you came from, or to the list where you entered from a notification or a URL. An open sheet, dialog or button menu is closed first; on a confirmation it is "Cancel". "Back" on the list leaves the app.
- **There is no row of the screen's tabs.** What was opened is kept, and is in a row again on a wide screen. A file, a diff, a terminal, a project and the like have a band with "‹" and the title; "Close tab" in its "⋯" closes it ("Close the browser too" for a browser), and a thread has "Close tab" in the "⋯" of its heading. With an unsaved edit you are asked first, and go back only once you choose to close. Closing a thread or a project always leaves you on the thread list; the rest go one step back (to the list where that is still the closed tab).
- **A thread's heading** is "‹", the title over its number and project, activity and "⋯". "⋯" is a sheet from the bottom, with the conversation's settings, archive, "Open in CLI" and earlier conversations under a divider. The activity sheet has "×".
- Under the heading the row of the tabs inside is always there, with "+" at its end. The conversation's buttons (subagents, number of messages) are left of "+". With two tabs or more there is also "List of tabs", where "…" of a row moves a tab earlier or later. With two conversations or more there is the row of conversations too.
- A conversation is written at 15px. A long line of code, of a table or of a diff scrolls inside its own block. In the line under the input, the server and the branch are behind "…". The buttons of permission and question cards and of notices are as tall as a finger (44px).
- The tab switcher of a terminal's keys opens the list of the screen's tabs, which also leads to the thread list.
- Going to a wide screen and back (turning the phone, say) keeps what was open, what was written and the list's place.

### New thread (the new screen)

"New thread" in the sidebar, or the button of the same name when no tab is open. There is only one such tab: if it is already open it is selected. Write what you want done, choose the project, server, folder, model and effort, and permissions, and send: the thread and its first conversation are made at once and your text is sent as the first message. The tab turns into that thread's tab in the same place. If it cannot be made, neither is left behind.

- "Across projects" in the project field makes a thread without a project. A conversation needs a registered folder, so you also choose the project of the first conversation. Such a thread does not appear in the task list of the current screen.
- No title is asked for. The thread follows the conversation's title; rename it from the "⋯" of its tab.
- The project you last made a thread in is chosen to begin with. Model, effort and permissions are shared with "New chat".
- What you wrote stays when you switch or close the tab or reload, and is cleared once sent.
- While it is being sent, the text and the choices cannot be changed. If it cannot be made, you can write again.
- If it is made while you look at another tab (or after the tab is closed), the selection stays, your first message is sent right away and a notice offers "Open". If the message could not be sent, the notice says so and you can send it again after opening.
- A tab closed while sending and opened again shows "Sending…" until it is done, and then the reason if it failed (with the tab left closed, a notice says it).
- If the connection is lost before the answer, sending again uses the same thread, also after closing the tab or reloading, as long as the destination and the text are the same. Changing either makes another thread.
- Read-only devices are not offered it.

### The thread list (the new screen)

The sidebar lists the threads of every project, the one that moved last first (a parent rises when a subthread or a conversation of it moves).

- A thread's row has two lines: the title (the number if it has none) and the project's name ("Cross-project" if it has none). Subthreads are nested one level under their parent and name their project only when it differs from the parent's.
- A thread with two or more active conversations opens into a row for each (title and `W-<number>`, with "CLI" for one open in a terminal).
- Pressing a row opens the thread's tab; a conversation's row opens that conversation in it.
- At first the newest 7 are shown, plus every thread that waits for you, is working or has a new reply, and the one you are looking at. "N more" adds 50 at a time.
- One mark stands at the right end, in this order of priority. A closed row adds up its subthreads.
  - A warning: a conversation that failed or cannot be reached, or a failed run (a row with only this is not kept beyond the 7)
  - A number: unanswered confirmations and to-dos, and the conversations, runs and terminals that wait for an answer
  - A spinner: a conversation or a window of the thread is working
  - A green check: a reply you have not seen in this browser. While a thread's tab is in front, the endings of its conversations and windows count as seen
- While the mouse is over the list, while something is pressed and while you move with the arrow keys, no row moves (order, rows added or removed, open or closed; titles and marks stay current). A row that left keeps its place and cannot be pressed; the changes are applied once you leave. Opening or closing a row and "N more" take effect at once when you press them. Opening a row ends the hold of the arrow keys, and a mouse left still for 3 seconds has the changes applied once. While rows are held, the mark of a new subthread is shown on its parent, and what waits for you under "N more" is shown on that row.
- The "Menu" sheet of a narrow screen keeps its height from a press until you let go.
- In the sidebar (the list and the sheet of a narrow screen included), if the content shifts during a press and you let go over another control, that control does nothing. What you pressed is done if it is still there and usable; nothing is done if the finger moved far.
- While the mouse or the arrow keys are left where they are, each change is applied 3 seconds after it comes.
- If something else shifts the list during a press, what opens is the row you pressed; nothing opens if it is gone.
- With the keyboard: Tab enters the list, Up / Down move, Right opens, Left closes (or goes to the parent), Enter opens.
- Which rows are open is saved in the browser.
- The list is read again when something changes and every 60 seconds (not while the page is hidden; once when it is seen again). If it cannot be read, the old list stays with "Not up to date".
- A read-only device is not shown the list.

#### The menu of a row

- A thread row opens a menu by right click, long press, Shift+F10 (or the menu key) and the "⋯" that appears over the row: Open, Rename, Copy link, Archive. They do what the thread's header menu does. Where a finger is the pointer the "⋯" is always shown (not in the thread list of a phone, where a long press opens it), and on a narrow screen the menu is a bottom sheet.
- A conversation row offers only Open; the conversation's own operations are in its header.
- Rows do not move while the menu is open, and it acts on the thread it was opened for. If that thread is gone, the reason is shown above the list.
- If the focus was on a row that has been archived, it moves to a near row.

#### The archive

- "⋯" of the "Threads" heading → "View archive" opens it in a tab: 50 at a time, the most recently active first, with title, project and the time of archiving. "Show more" reads the next ones.
- Pressing a row opens the thread as it is, archived. "Restore" takes it off the list and back into the sidebar; if it cannot be restored the row stays and the reason is shown.
- Rows do not move while a finger, the mouse or the keys are at them. A restored row stays in its place saying "Restored" and cannot be pressed (one that left for another reason says "No longer listed"); the list closes up when the mouse leaves it, or after about 3 seconds without a touch.
- A subthread archived with its parent says "Archived with its parent" and offers "Open parent" instead of "Restore".
- What has been read is read again on each notice of a change and on reconnecting. Nothing is read while the tab is not seen; it is read once when it is seen again.
- A read-only device is shown nothing, and reads nothing.

### Project tabs (the new screen)

Choosing a row in the "Projects" list of the sidebar opens that project's tab (one per project); so does opening `/projects/:id`. The first row of the list, "All", is the tab of what belongs to no project.

The sections are Wiki, Skills, Workflows, Files, Git, Repositories, Threads and Settings; "All" has Wiki, Skills, Workflows and Threads. A tab opened for the first time starts with Files for a project and with Threads for "All". The chosen section, the place, the open file, the width of the list, the wiki page and proposal looked at, and the chosen workflow and skill come back after a reload.

- **Wiki**: does what the [wiki](wiki.md) screen does. The scope starts with the project in a project's tab and with "Global" in "All", and can be changed. "Wiki settings" goes to the settings screen. What is being written stays while you look at another section (not across a reload).
- **Workflows**: the usable definitions (layer, what they override, number of steps) and why the others cannot be used. Choosing one shows its steps, where it is, and its text (TOML). A skill or execution profile that does not exist is marked "Not found". "Start with this workflow" opens the new-thread form of the project (not shown in "All").
- **Skills**: the list, the body, and the workflows and steps that use a skill ("All" counts only built-in and global definitions). Adding and editing happen on the Sidekick screen.

- **Files and Git**: the same as [inside a thread](#files-and-storage-inside-a-thread), except that the project is fixed and only the server and the folder can be chosen. They start at the first server with a working folder. A diff or a file opens as a tab of the screen.
- **Reading the lists again**: coming back from another section or tab reads the folder and storage lists again. Open folders and what is being edited stay.
- **What Git compares with**: the project's default branch. When the working folder is on the default branch, uncommitted changes and recent commits are listed; likewise when that server has no default branch, which is said in one line. Nothing is read again because work ended: it is read when the tab is seen again and with "Reload".
- **Start a thread here**: opens the new-thread form with the project, server and folder filled in (only the project from Storage). What was written there stays. It cannot be pressed for a server a conversation does not run on (SSH); where a conversation cannot start in that folder, the form says so.
- **Threads**: the project's threads, in the order and with the marks of the sidebar. "View archive" at the top goes to the archive.
- **Settings**: the same as the project settings of the current screen. Choose the section at the top.

An unsaved file or wiki text stays while you look at another section, and closing the tab asks first; fields of the settings are not asked about. A deleted project is said to be not found (the tab stays, and so does an unsaved file). On a read-only device every section shows a notice and reads nothing, and the saved places and paths are removed.

### Thread tabs (the new screen)

A thread opens in one tab. Its heading is the number and the title (with "Archived" for an archived thread), and the "⋯" at the right offers the following. A read-only device is offered nothing that changes the thread.

- Rename (1–200 characters; a renamed thread no longer follows a conversation's title)
- New subthread (not inside a subthread)
- Open this conversation first (when there are two or more active conversations)
- Copy link and, for a subthread, "Open parent thread"
- Archive / Restore (see [Tasks](tasks.md))

- The row under the heading switches between conversations (Left / Right / Home / End move, Enter opens). Coming back keeps what you had written, the attachments, a half-answered question card and the scroll position. Archived conversations are read from the menu at the end of the row.
- The "+" at the end of the row adds a conversation; what you write is sent as its first message. Until it is made or cancelled, what you wrote stays while you look at another conversation. A thread without a project asks for the project first.
- A thread with no conversation shows the form for starting one from the beginning.
- Before archiving, you are shown which thread it is (number and title), the unanswered confirmations and to-dos (subthreads included), the number of subthreads archived with it and the conversations at work. Conversations that have to be stopped are listed and confirmed once more; stopping one that is open in a terminal (CLI) ends Claude Code there. A read of the thread unanswered for 10 seconds is given up; when archiving or restoring goes unanswered for long, the state is read again.
- An archived thread offers no new conversation, subthread or rename; "Restore" stands where you would write. Restore the parent first for a subthread of an archived parent.
- The tab opens with the conversation you last chose in it; otherwise the thread's first conversation, then the most recently updated one.
- `/?thread=<number>` (add `&chat=<conversation id>` for one conversation) opens it. A conversation opened from search or a notification opens in its thread's tab. If the hub does not answer within 10 seconds, the conversation opens in a tab of its own (a link that names no project says it cannot be opened).
- A read-only device is not shown the content, and the tab is named by the number alone.

### Workflows (the new screen)

In a thread of a project, "Start a workflow" in "+" or in the header's "⋯" starts a workflow ([definitions and API](sessions.md#starting-and-stopping-a-workflow)). It is not offered on a read-only device or in an archived thread.

- A dialog takes the workflow, the request, the default execution profile, the server, the base branch and the work branch. Before starting it shows the steps that would run (skill, profile, whether they write files, whether they need a confirmation) and why it cannot be started. In a thread with text written by someone outside, all of that text is shown before the Start button.
- Where an earlier run left a worktree, you choose "Continue" or "Start fresh".
- Where there is text written by someone outside, it cannot be started until "I have read it" under that text is checked. A changed text unchecks it.
- The keyboard (Ctrl/Cmd+Enter) starts it only while the Start button is on screen; otherwise it moves to the list of steps.
- The request stays in the browser until the run starts. When a start has no answer, what was sent stands in place of the form. "Send this again" sends it without starting it twice; "Cancel and go back" opens the run if it did start, and otherwise puts what was sent back into the fields.
- Starting opens the "Workflow" tab: where each step stands, its attempt, links to the conversations and to the item to decide. "Stop" asks first; the worktree and branch stay.
- Where a step pushes and the repository has no `origin`, or no PR can be opened on it (or that cannot be told), a warning says before the start which step is concerned. It can still be started.
- A run you stopped reads "Stopped" in the Workflow tab and in the activity history. In the thread list it has a quiet stop mark ("Stopped"), not the failure mark.
- Earlier runs are chosen at the top of the tab, or from "Workflow" in the activity.
- Worktrees kept when a thread is archived are listed with the reason and a path to copy.

### Activity (the new screen)

The button left of "⋯" in a thread's header shows what the thread made, what it refers to and its note, the changed files, what is in progress and the history. Pressing the button again, pressing outside or Escape closes it. At 768px and below it is a sheet. A device that only reads does not get it.

- Each section folds at its heading; the browser remembers which are folded.
- "Pin to the right" ("Open as a tab" where the panes cannot be split) puts the same into a tab inside the thread. There the history is split by day and older entries can be loaded.
- Rows do not move while one is pressed or a mouse is over the panel (what waited is shown once it rests for 3 seconds).
- Changed files are counted per place. Pressing a place opens its diff tab; a cleaned-up worktree, a place that cannot be reached, and a comparison with the base that has untracked files are not pressable and say why.
- The rows of a note and of a wiki page cannot be pressed in the activity.
- "Show all" under "References and note" opens the tab below.

### References and note (the new screen)

What a thread uses (issues, pull requests, files, storage, wiki pages, threads, windows and URLs) in the order it was added, with the note below. There is one tab per thread.

- Pressing a row opens what it points at. One that cannot be opened is not pressable and says why (there is no screen for a wiki page yet).
- "Add reference" takes a URL (issues and pull requests are told apart), `#number` (a thread), `W-number`, a wiki page or a thread. The same target is not added twice. What was not sent stays until the page is reloaded.
- The menu of a row renames it, marks it as made here or takes the mark off, and removes it after asking. The issue and run pull requests that were added automatically cannot be removed.
- An archived thread can only be read.
- Rows do not move while one is pressed, a mouse is over the list, a menu is open or the keyboard is on the list. One removed elsewhere keeps its place and cannot be pressed.

#### Writing the note

- "Edit" writes it in place, with "Write", "Preview" and "Side by side" (where the pane is wide).
- Save with "Save" or Ctrl+S (Cmd+S on a Mac). Nothing is saved on its own, and each save is one version. The limit is 100,000 characters; the number left is shown from 5,000 down.
- While something is unsaved the tab is marked, and you are asked before closing the tab, leaving the page, changing the screen or stopping the edit.
- When another device or a chat saved first, yours is not saved. Compare the two and choose "Save mine" or "Load theirs". "Save mine" replaces only the version you were shown.
- An update while you are writing leaves your text and says so. With nothing unsaved, the new note is taken.
- "Earlier versions" lists what is kept (the latest 20, and the last one a person wrote) with who and when. Press one to compare it with the current note. "Restore this version" only puts it into the field; you save it. If the note was updated after you compared, saving asks you about the difference instead of replacing it.
- An archived thread cannot be edited (its versions can be read). If a thread is archived or removed while you write, your text stays: use "Copy text".
- Tab indents. Press Esc, then Tab, to leave the field.

## Actions (new screen)

What waits for you to decide (confirmations and to-dos, questions and permissions of conversations, wiki proposals) stands in one tab. "Actions" in the left column of the new screen opens all of it; "Actions of this thread" in a thread's menu opens what is of that thread and its subthreads. A read-only device cannot see it.

- Switch with "Confirm N", "To-do N" and "Closed" at the top. A [to-do](#to-dos) is read in the detail and marked as done there. [Closed](#closed) lists the confirmations and to-dos that are over.
- Items are grouped by thread. A subthread's are in its parent's group, with its title in the row. Wiki proposals form one group. Groups can be folded.
- One item per row. The leftmost choice is the suggested one. Choosing sends nothing; pressing the chosen one again takes the choice away.
- Pressing a title, or `Enter`, opens the [detail](#the-detail).
- When what a button does changes while it is being pressed, nothing is chosen or sent, and it says "It changed. Choose again."
- Notices about the list appear above the bottom bar. Only the names of what could not be read appear above the list, without moving the rows.
- What cannot be undone, and what has no choices for a list, offers "Open". It is answered in the detail.
- "Undo" of a row and of the detail takes no press for half a second after the answer is sent off, so that a double press does not take it back.
- "Send N" at the bottom sends what was chosen. For 5 seconds each can be taken back with "Undo" in its row or "Undo N" at the bottom. The hub sends them even if you close the tab meanwhile. They go one at a time: a row waiting its turn says "Waiting to be sent", and the same "Undo" takes it out of the line.
- A choice made before the content changed is not sent. An answer that came back shows why and what you chose, with "Send again" and "Dismiss".
- Choices not sent yet are kept in this browser, over a reload too.
- While something is chosen or the list is being worked on, rows do not move: an answered one stays in place and new ones are added below.

### Splitting the tabs (the new screen)

"Split right" at the end of the tab row moves the selected tab to a pane on the right (with two or more tabs). There are at most two panes, left and right. Moving, splitting, merging and resizing keep what you had written, the attachments, unsaved edits and the scroll position.

- Move a tab to the other pane by dragging it onto the row or the content, or with "Move right" / "Move left" in its menu (right-click, Shift+F10 or long press). While there is one pane, dropping onto the left or right edge of the content splits it on that side.
- A pane with no tabs left goes away. "Stop splitting", at the end of the right row, puts the tabs into one row, left before right.
- What you open goes to the pane you touched last; what is already open is selected where it is. Only the selected tab of the pane touched last counts as watched: a reply in a conversation shown in the other pane stays unconfirmed in Active Windows until you touch that pane.
- Drag the divider, or move it with the left and right arrow keys. A pane is never narrower than 300px.
- When the content is narrower than 604px (phones included), the tabs are shown in one row and cannot be split; the panes come back when it is wide again.
- The panes, order, selections, divider and pane touched last are saved in this browser. A version without panes opens all the tabs in one row.
- With the keyboard, ArrowDown on a tab goes into its content. No key goes straight back from the content to its row: Shift+Tab goes backwards (when split, the order is left row, divider, right row, left content, right content).

### Tabs and panes inside a thread (the new screen)

The area under a thread's heading can be split into tabs. The first is "Chat" (the conversation row and the conversations) and cannot be closed. Every pane has its tab row, also with "Chat" alone. A tab is added with "+" right after the tabs. With two tabs or more, the buttons that split are at the right end of the row. In the conversation row, "Open to the right" in a conversation's menu (right-click, Shift+F10 or long press) opens it in a tab of the pane on the right.

With one conversation there is no heading row of the conversation: what it offers (subagents, number of messages, "Open in CLI", "…") is at the right of the tab row of the pane that has "Chat". With a conversation row it is at the end of that row. In a pane narrower than 480px, the subagents, the number of messages and "Open in CLI" are inside "…", and the counts and the conversation's state show on that button. "…" holds the conversation's number, its earlier records, the settings and archiving. While an earlier record is read, its name stands among the buttons (over the conversation in a pane narrower than 480px) and pressing it goes back to the current one (where the current conversation waits for an answer, the band that says so does that). Hovering the "Chat" tab shows the conversation's number (and its title where that is not the thread's). A conversation opened to the right is the same: no heading row, its buttons in the tab row of its pane.

- "+" opens the "Add a tab" menu. Under it, "Open in" chooses "Current tab" (the pane whose "+" was pressed), "Right" or "Below"; a side where nothing can be split is not offered. At 768px and under it is a sheet from the bottom, and the tab opens in that pane.
- "Files" and "Storage" open the same kind of tab (only what it starts with differs): a list on the left, the chosen file on the right. See "Files and storage inside a thread" below.
- "Side chat" starts another conversation in the same thread. A thread has one start tab; on sending, the conversation's tab takes its place. If the start tab was closed meanwhile, the toast's "Open" opens the conversation.
- "Browser" opens a browser of a server of the thread's project in a tab (for a thread without a project, of the projects its subthreads and conversations work in). Choose one that is already open (an agent's too) or a new page; with one usable server and none open, it opens at once. Closing the tab ("×" or Delete) does not close the browser on the server: it only stops saying the browser is in use, and the server closes it after about 5 minutes unless another screen, device or agent is using it (until then it can be opened again from the list; an agent server lists none). To close it at once, choose "Close the browser too" in the tab's menu (right-click, long press or Shift+F10). You are asked first, and it stops for everyone else using it. One browser is shown in only one place on the screen; the others offer "Show here". A tab that is hidden, or behind a global page such as Settings, disconnects and connects again when shown (what was being typed in the URL bar is kept, its history is not).
- What is written, with the project, server, folder and permissions chosen for it, stays in this browser until it is sent. A form opened anew while the send is under way waits for it, so nothing is made twice. A text left unsent in the form of a thread with no conversation moves into the side chat when that is opened.
- An archived thread and a read-only device have no "+".
- Where the screen is narrow, there is a tab row and the thread has one conversation, the conversation row is left out.
- There are at most three panes, side by side and stacked. A pane is never smaller than 300px wide and 160px high; where one does not fit, it cannot be split. Moving, splitting, closing and reordering work as for the tabs above, with "Split down", "Move down" and "Move up" added.
- A thread or the list of actions opened from inside opens in the tabs above.
- Tabs, panes, selections and dividers are saved in this browser for each thread: the 50 threads opened last (and those with a tab open now). Closing a thread's tab keeps them.
- An unsaved edit in a tab inside marks the thread's tab. Closing that tab or switching screens names what would be lost.
- When the content is narrow they are shown in one row, as above.

#### Confirmations and to-dos inside a thread

- While something waits in a thread or its sub-threads, the tabs "Confirm N" and "To-do N" appear in a pane to the right of the conversation. They hold the same list, detail and send bar as the Actions screen, and share what was chosen and written.
- Putting them there changes neither the focus nor the tab in front. Where a pane has to be made, it waits until the end of the conversation is on screen, no text selection, menu or dialog is in use, no field with something written in it or being composed has the focus (an empty one holds it only for a second after it was pressed or typed in), and nothing in the conversation is being pressed or has the focus as a button or choice. On a narrow screen they are only added to the row of tabs, and the conversation stays in front.
- A permission request or a question of the agent asked by the thread's own conversations brings up no pane and no tab: it is answered on the card in the conversation. It is in the rows, the counts and the Actions screen, and can be answered in the "Confirm" tab if you open it yourself. Those of sub-threads do bring the tabs up.
- While an earlier record is read and the current conversation waits for a reply, a band says so, with a button that goes to it.
- A tab that was closed does not come back by itself until something new waits (the rows of the thread list still open it). What has been offered is remembered per browser window, over reloads too.
- With everything answered the tabs stay, saying "Nothing to decide right now".
- Under a top-level thread with something waiting, the thread list shows the rows "Confirm N" and "To-do N" (sub-threads included). Pressing one opens the thread with that tab in front; for confirmations the first one is opened too. The thread looked at is shown open while something waits; once folded it stays so until another thread is looked at. A parent row whose "Confirm" and "To-do" rows are on screen shows no number of its own.

#### Marks in a conversation

When a conversation asks for a confirmation, adds a to-do or makes a sub-thread, a short row stands after that reply ("Asked for a confirmation ›", "4 subthreads ›"). What was made at the same place shares one row.

- Pressing a confirmation or to-do opens that item in the tab inside the thread (with several, the first that waits). One that is settled or withdrawn says so, and its detail can still be opened.
- Pressing sub-threads opens the thread; with several you choose. Archived ones say so.
- While a reply is streaming nothing is added at the end: the row appears where the reply ended.
- Only what the conversation itself made is marked: not what a screen or the API made, not sub-threads made before this, and not permission requests or questions (the conversation has a card for those).
- The position comes from the time the hub recorded. Where the clock of the conversation's server differs, a row may stand a reply earlier or later. Words sent within the same second as a reply was stopped may put its row after the next reply.
- Where the marks cannot be read they are read once more a little later, and otherwise nothing is shown.
- A read-only device shows none.

### Files and storage inside a thread

- The head of the tab holds, from the left, the button for the list, the project and "Folder | Storage". Choose among the thread's projects or any other; the server and working tree are chosen above the list.
- It starts at the server and folder of the thread's main conversation, or without one at the working directory of the project's first server.
- The list does what the sidebar of the current screen does (create, rename, delete, upload, search, refresh, diff).
- Moving to another file, project, server, working tree or face with an unsaved edit asks first.
- Deleting the open file in the list shows "This file is not there"; renaming it opens the new name. With an edit nothing is switched for you, and a notice says what happened. Saving a deleted file says it will be made again before it does.
- Outside the project's working directory files can be read but not saved, created or searched. A refusal shows the reason and "Go to the working directory"; the edit stays.
- The place, the chosen file, and whether and how wide the list is shown are kept per tab in this browser. Contents are not.
- Under 560px of tab width, either the list or the file is shown; the button at the top left goes back to the list.

### Git and diff inside a thread

- Open them with "Git" and "Diff" of "+". The head chooses the project, server and working tree; the first place is chosen as for files.
- "Git" shows the branch, the merge base, the pull request, the changed files and the commits. The merge base is that of the thread's latest run when it was in the same place, else the branch of the project's server. With neither, it says "Not set" and lists uncommitted changes only.
- New files git does not track yet are listed with "New (untracked)"; pressing one opens the diff of the uncommitted changes. The "Diff" tab's comparison with the merge base includes them too.
- When the chosen working tree was removed, the tab says so and offers to choose another (a folder left behind is not read as the repository around it). A folder under a repository that holds tracked files is read as part of it; with none, the tab says it cannot tell which it is.
- Pressing a changed file opens the diff at that file (an open one is read again and moved there); pressing a commit opens its diff.
- Only a pull request of this repository's own branch is shown (an open one first, then the newest, among the 100 last updated). One from a fork is not.
- "Git" reads when it is opened, when a conversation or run of the thread ends, and on "Reload". While not seen it does not read; it reads once when seen again. "Diff" does not read again by itself: press "Reload" on it, or open it again from "Git".
- Up to 300 changed files are listed; the rest are counted.
- Not available on a read-only device.

### The detail

Reads one item and answers it there. From 900px of panel width it stands beside the list; narrower, it takes the place of the list, and "Back to the list" (`Esc`) returns to the row.

Up to 768px wide ([On a phone](#on-a-phone-new-screen)) the list and the detail take turns.

- The row with "‹" at the top left stays while the detail scrolls, with "Open thread" at its right (not for an item without a thread). The browser's "back" and "‹" both go from the detail to the list, and once more to the screen looked at before. The list is where it was, with the same view. Pressing "Actions" in the bottom menu again goes back to the list too.
- The detail of an item that was answered (here or elsewhere) has "Next item" at its foot, or "Back to the list" where nothing else waits. After going on, "back" still goes to the list.
- A reload opens the same detail while the item is still listed, and the list otherwise. The history holds only the list's thread number and the item's kind and number.

- Beside the list, the detail follows the row you are on. **Being shown is not being opened.** What cannot be undone, and what is answered only once opened, cannot be answered until you press "Open" or `Enter` and the content has been read. This is not saved: after a reload it is opened again.
- When the content changes after it was opened, the changed fields are named and it is no longer opened. What you chose and wrote stays, but nothing is sent until you choose again. An item that is opened first is read once more just before it is sent.
- After a change, what you choose again is what reads otherwise: a question's text, kind or choices. What you wrote stays; words for a question that changed or is gone stand under "What you wrote before" (not sent; you can copy them; the newest 10). A question that moved to another place keeps its answer. Adding to a note or an instruction chooses nothing.
- When the content changes while you are pressing a button, nothing is chosen or sent, and you are told.
- Text written by an agent is shown as it was written. Only headings, lists, tables, code, quotes, rules, `**bold**` and the plainest `[words](address)` link are decorated; everything else stays text (`*`, `~~`, `_`, links with a title or nested brackets, images, HTML, character references). Line ends inside a paragraph are kept, and a numbered list shows the numbers written. A link names its destination where its words do not; the language of a code block, and the cells beyond a table are shown too. The drawing is compared with the source character by character, and where one is missing it says so; a table that goes on to the right says that too; "Show the source" always has all of it.
- At the top: the thread, the number of the conversation that asked (press it to open), and when it was asked.
- A confirmation shows its body, what stops without an answer, the reason and the quotes. **A quote was copied by an agent; the hub has not compared it with the source.** Pictures are not loaded and stand as written, and characters that are invisible or change the reading order are shown as their codes.
- Questions and permissions of conversations, wiki proposals, plan approvals and questions, execution approvals, and confirmations and questions of workflow runs are answered here too.
- "Send" sends this one item. It can be taken back for 5 seconds, as in the list.

### To-dos

Work the agent cannot do, such as sending an email or preparing an account. Press a row to open its detail: the steps, what stops without it, and the reasons and quotes. With none, it says "Nothing to do".

- Each code block has a "Copy" button. What is copied is the text as it was written (tabs, spaces and line ends stay, inside lists too). A block that holds invisible characters says so beside the button (they are copied too). Where copying is not possible, the text is selected and you are told.
- The boxes of the steps (`- [ ]`) are your own memo. They are kept in this browser only (numbers, not the words), are sent neither to the hub nor to the agent, and are no condition of "Mark as done". They are cleared when the content changes.
- "Mark as done" takes an optional word. One at a time; there is no way to mark several. A row or a key cannot mark a to-do as done.
- It can be taken back for 5 seconds. Then it is delivered to the agent of the conversation that asked. A to-do that did not come from a conversation is only recorded.
- A to-do that cannot be undone is opened and read before it can be marked. If the content changes while the button is pressed, nothing is sent.
- "Ask a question" opens the conversation the to-do came from. It is not shown where there is none or it is archived.

### Closed

The confirmations and to-dos that are over, withdrawn ones too: the 100 answered last, newest first. In a thread's list, those of the thread and its sub-threads. Questions of conversations, wiki proposals and run approvals are not listed.

- Each says when, what was answered, whether it reached the agent and, if not, why. A conversation in use in the CLI says it is waiting for that.
- "Delivered" is said only where it is known that the conversation took it. Otherwise it says it could not be confirmed, with a button that opens the conversation.

### Notes with an answer

- On a confirmation that an agent registered, press **Note** or `N` to open a field of up to 10,000 characters. The note goes with the choice you send. You can also send the note without a choice; such a row counts as chosen.
- Other kinds of items, and items that have to be opened first, have no field.
- A note you are writing stays when you move between rows, switch tabs or panes, or reload. The note of an answer you took back, or that came back, stays too.
- A choice you made is not dropped just because its item left the list.
- A note is deleted only when you leave its field empty, when its answer has been delivered, or when the item is closed. It survives archiving and restoring the thread, and working on the same item in another tab of the browser.
- A note sent by itself is not sent if the item changed after you began it. Check the item and press **Keep the note for what it says now**.

### Choose the rest as suggested

- **Choose the rest as suggested** chooses the suggested answer on every row where you have written nothing yet. It only chooses; it sends nothing. Suggestions come from the agent that asked.
- It never chooses what cannot be undone, what has to be opened first, an item without a suggestion, one with a held answer, or one that changed and needs choosing again.
- **Undo choosing** takes away only what that press chose; rows you changed afterwards stay. In a thread's list it works inside that list only.

### Answering with the keyboard

The keys work while you are on a row of the list (not in a text field, while an input method is composing, or while a dialog or menu is open).

| Key | Action |
|---|---|
| `↑` `↓` | Previous / next row (closed groups are skipped) |
| `1`–`6` | Choose that row's option, counted from the left; press again to take it away. You stay on the row |
| `N` | Open the note field and move to it |
| `Enter` | Open the details |
| `Ctrl+Enter` (`⌘Enter` on a Mac) | Send what is chosen (you can take it back for 5 seconds) |
| `Esc` | From the note field back to the row; the text stays |

A number on a row that has to be opened first says "Open it to answer".

## Sidebar Modes

Click icons in the Activity Bar to switch between sidebar modes.

### Windows

The default mode. Lists all tmux windows and panes assigned to the current project. Click a pane to open it in the main area as a full terminal (xterm.js with WebSocket connection).

- When removing a window, all open tabs associated with that window's panes are automatically closed.
- Right-click a window for a context menu with Detach/Delete plus an "Add to Project" submenu, which lets you add the window to any other project (projects it's already added to show as selected).
- Windows with an active agent show a neon shimmer (gradient sheen) and a braille spinner; working / blocked / finished indicators are shown across all window lists (sidebar, task window lists, and dropdowns).
- The sidebar width is synced across all projects.

- **Chat**, at the top of this mode, opens the project's chats in a tab. See [Chat](chat.md).

### Tasks

Lists tasks for the project. Each task runs under a Unit (workflow definition + execution runtime),
which in turn assigns a Sidekick (tagged skill package) to each phase. You can:

- View task status and logs
- Create new tasks (manually or from a GitHub/GitLab issue)
- Monitor running tasks in real time via streaming logs

### Files

A file explorer for browsing the project's working directory on the server. Features:

- Directory tree navigation
- Syntax-highlighted file preview (powered by highlight.js)
- Click a file to open it in a preview tab
- PDF file preview support
- Image file preview (PNG, JPEG, GIF, WebP, SVG, BMP, ICO, TIFF)

### Repositories

Lists GitHub and GitLab repositories linked to the project. Select a repository to browse its issues in the main content area. See [GitHub/GitLab Integration](github-integration.md) for setup details.

### Storage

File storage panel powered by MinIO. Upload files, view thumbnails for images, and copy shareable URLs. See [File Storage Guide](storage.md) for setup.

### Settings

Project configuration panel with sections for:

- **General** -- Project name, description, repository URL, default branch, icon (emoji or image upload with cropping), theme color, default Unit, sidekick prompt
- **Repositories** -- Add or remove linked repositories
- **Servers** -- Configure per-server working directories and branches
- **Secrets** -- Manage project secrets (injected as `AZITO_SECRET_*` environment variables during task execution)
- **Danger Zone** -- Delete the project

Deleting a project first stops its runs and conversations. A workflow run's work folder is removed only when it is certain to hold no change and no conversation, window (also one that stays on its server), registered folder or thread works in it. The records of the project's threads, tasks and conversations are deleted with it. The folders kept, and the work folders and windows of Units (which the deletion does not touch), are listed in a dialog afterwards. While something does not stop, nothing is deleted: the dialog says why and leads to the conversation or terminal. When only a conversation's server cannot be reached, you can choose "Delete without checking".

A project made without a slug gets one from its name (`project` when the name has no letter or digit), with `-2`, `-3` when it is taken. A slug you name yourself that another project uses is refused.

## Switching projects

The project bar at the left edge shows an icon for each registered project (its emoji if set, otherwise its first letter) in the project's color. Click one to switch the workspace at once. Tapping the project name at the top of the sidebar opens a menu of the projects to switch from, on desktop and phone.

## Tab Management

All content in the main area opens in tabs along the top edge. Tab types include:

| Prefix | Content |
|---|---|
| `terminal:` | Terminal view (xterm.js) for a tmux pane. Inactive tabs disconnect and reconnect automatically on re-activation to save memory |
| `file:` | File preview with syntax highlighting |
| `task:` | Task detail and log view |
| `unit:` | Unit (workflow definition + execution runtime) detail/edit view |
| `sidekick:` | Sidekick (tagged skill package) detail/edit view |
| `chat` | The project's chat list, or one chat |

### Keeping tabs

Tabs can be switched by clicking, closed with their **×**, scrolled with the mouse wheel when there are many, and reordered by dragging. The **▾** button lists every open tab. Tabs stay when you switch projects, and the open tabs and the active one are kept in the browser and restored after a reload.

### Active Windows

A section that stays docked at the bottom of the sidebar, listing windows an agent is currently active on in real time.

> The old PiP (Picture-in-Picture) floating monitor and the capture-based Input mode were removed in v0.2.1. Active Windows is the monitoring surface.

- Running rows show a neon shimmer (a pink -> purple -> blue gradient sheen) and a braille spinner.
- Blocked rows (waiting for approval) show an orange ripple animation and an "Approval Required" label.
- After an agent finishes, the entry stays in the list as an "unacknowledged completion" (green checkmark + elapsed time). Opening the row or viewing its window confirms it: it then stays below, in grey, as history. History rows can be removed one by one or all at once.
- Settings → Notifications sets how many confirmed rows are kept (0–50, default 10) and for how long (30 minutes to 7 days, default 1 hour), per device. With 0, a confirmed row disappears at once. Unacknowledged completions do not count toward that number and only expire with the period. Badges count running windows and unacknowledged completions only.
- Rows belonging to a task open that terminal inside the task detail tab when tapped (rows with no task open a plain terminal tab instead).
- Tapping a row also moves the workspace focus to the project the window belongs to.
- Watched-state is tracked per pane: only panes actually being displayed count as watched, so blocked/finished states of hidden windows in multi-window tasks show up correctly.
- The window name is shown as a dimmed second line under the label.
- The section auto-collapses to just its header while the count is 0, and auto-expands the moment it goes from 0 to 1+.
- The expand/collapse toggle state and the unacknowledged-completion entries are persisted to localStorage and restored after reload.
- On mobile (≤768px), open the glass-panel list from the Active Windows button (with a count badge) in the floating menu bar.

### What chats (headless conversations) are doing

A [chat](chat.md) shows its state in the same places a window does.

| Where | What it shows |
|---|---|
| A chat tab | Responding or working in the background: the neon comet and braille spinner. Waiting for you, cut off, cannot connect or error: an orange dot and the words. Nothing while you are looking at that tab |
| Active Windows (on a phone, the bar at the bottom and the menu; also **Active** on the home view) | Chats that are responding or working in the background, chats waiting for you (waiting for an answer, cut off, cannot connect), and chats that just finished. A row opens the chat, whatever its project. Order, confirmed history and counts follow the same rules as windows. An answer that ended in a failure says **Error** |
| **Chats** in the objects list | The project's chats, archived ones left out, most recently used first. A row opens the chat |

- A chat's row shows its `W-number` beside its title (an untitled chat shows **Chat W-number**).
- While a chat is open in the CLI, its window's row stands for it and the chat gets no row of its own.
- An answer you stop makes no finished row.
- A read-only device cannot list chats, so none of this appears there.

### Tab interactions

- **Click** a tab to switch to it.
- **Mouse wheel** on the tab bar to scroll when tabs overflow.
- **Right-click** a tab to open a context menu (close, close others, close all).
- Tabs are persisted in localStorage per project, so they survive page reloads.
- **Activity indicator** -- Tabs with an active agent show a neon comet (pink -> purple -> blue gradient) animation and a braille spinner along their bottom edge (falls back to a static indicator when `prefers-reduced-motion` is set).

## Unsent text in a terminal window's chat

There is **one unsent text per window**: the same window opened in two places shows the same text in both inputs. What you wrote before the conversation started, or before `/clear` or resuming another conversation replaced it, or before looking at a subagent, stays in the same input. A copy is also kept in the browser for reloads and view switches. When a message is accepted only the sent text is removed; what you added while waiting stays (nothing is removed if you edited the sent part itself). When it cannot be told whether the message was sent, the text is not removed.

Unsent text that an earlier version stored per conversation for terminal chats is not carried over.

## Attaching Files in Chat

The chat input bar can hand files to the agent (Claude Code / Codex). The file is saved in the **home folder of the user that runs AZITO on the server that hosts the window**, under `.azito/attachments/w<window id>/` (on Windows `%USERPROFILE%\.azito\attachments\w<window id>\`), and a thumbnail (a picture) or a chip (anything else) appears under the input. When you send, the absolute path goes behind the text, and the agent reads that path. No storage (MinIO / S3) setup is needed, and it works for windows that belong to no project. The file is never placed in a working directory, so it does not show up as a git change. The folder is created usable by its owner only (0700 on POSIX); a folder that is a link, is open to other users, or really lies outside the attachments folder (`~/.azito/attachments`) is not written to and is reported with its reason. A folder that could not be made (a file with the same name, no permission, ...) is reported the same way. The answer's `problem` is `link`, `not_directory`, `missing`, `open_permissions`, `outside`, `permission_denied` or `cannot_create`, and the screen gives a text and a remedy for each. **Neither the answer nor the screen carries an absolute path of the host or a raw exception text** (they go to the server's log only). **An agent whose home is on a Windows drive under WSL (such as `/mnt/c`) cannot use `chmod` on a mount without the metadata option and so always looks open to other users; it is refused with `open_permissions` every time.** Refusing is correct and is not relaxed; put the home on the Linux file system (`/home/...`; a folder there is fixed with `chmod 700 ~/.azito/attachments`). An agent too old to report its home folder is refused with a request to update it.

There are three ways in:

- **Attach button** -- the paperclip button to the left of the input. The file picker accepts several files.
- **Paste** -- paste into the input while the clipboard holds files (a screenshot, for example). Pasting text works as usual.
- **Drag and drop** -- drop files on the input bar (desktop only).

When several files are given, they are listed in that order. An upload shows its percentage, a failed one its reason. You cannot send until the uploads have finished, and a failed file is not sent. If you switch conversations or leave the view during an upload, the finished file goes into the draft of the input it was attached to. See [Chat](chat.md#attachments-in-the-input).

- **Limit** -- 25 MiB per file. A larger file is refused with an error that names the limit. An empty file cannot be attached.
- **Retention** -- the next time a file is attached to the same window, files in that window's folder that are named like a stored attachment (`<time>_<random>_<name>`) and are older than 7 days are deleted. Age is measured by the server's own clock, and files with other names are left alone. Deleting a window does not remove its folder by itself.
- **Phones** -- dropping is not available; use the attach button or paste.
- **When unavailable** -- in a read-only input (a subagent's conversation, for example) the button is disabled and the tooltip says why.

> Dropping files on a window's tab area (upload to storage and copy the URL) is a separate feature; see the [Storage Guide](storage.md#drag-and-drop).

## Theme and Appearance

Settings > Appearance lets you customize the look of terminals and the whole workspace (live editing, applied instantly — no save button).

- **7 preset themes** -- Azito Aurora (default, pink -> blue gradient) / GitHub Dark / Dracula / Nord / Solarized Dark / Monokai / One Dark
- **Color customization** -- Edit background, foreground, cursor, selection, and all 16 ANSI colors individually. Editing switches the preset to a custom theme
- **Custom themes** -- Save your palette + background settings under a name; select, overwrite, or delete saved themes
- **Background customization** -- Choose from 4 gradient patterns (aurora / linear / glow / mesh), an image (URL or IndexedDB-stored), or a solid color. Images support 6 overlay effects (darken / color / blur / gradient / vignette / none)
- **Scope** -- Switch between "terminal only" and "entire screen". In entire-screen mode, workspace surfaces (sidebar, tab bar, forms) become translucent with blur so the background shows through (floating UI stays opaque)
- **UI border color** -- Configurable per theme
- **Per-project themes** -- Assign a theme per project. On the current screen it applies to the whole screen when switching tabs. On the new screen it applies inside that project's terminals only (text, selection and background), and the screen keeps the theme you chose. A project without a theme, and a terminal without a project, use the screen's colors
- Settings persist to localStorage (`azito-terminal-theme`; background images to IndexedDB) and apply to xterm.js dynamically without reconnecting the WebSocket

## Page Navigation

List, form, and detail screens now share a unified layout shell.

- **PageContainer** -- A centered container with a 1400px max width, providing common spacing and scroll handling for all page bodies.
- **PageHeader / PageBody** -- Layout parts that separate the page's top heading/action area (PageHeader) from its main content (PageBody).
- **EyebrowBack** -- A "back to list" link shown above the title on detail/form screens. It follows the opener-tab relationship (the tab that opened the current tab) back to the originating list tab.
- **Unit detail page** -- Redesigned into three sections: "Now Running" (currently running Operations), "Behavior" (phase configuration and other behavior settings), and "Tasks" (tasks executed under this Unit).

## URL Navigation

The Workspace URL follows the pattern:

```
/workspace/:projectId/:sidebarMode
```

For example, `/workspace/3/repos` opens project 3 with the Repositories sidebar active. Valid mode values: `windows`, `tasks`, `files`, `repos`, `storage`, `settings`, `servers`.

## Mobile Support

AZITO is optimized for mobile browsers with the following features:

- **Floating menu bar (MobileMenuBar)** -- A floating menu docked at the bottom of the screen, with a left group (project switcher / task list / files / more) and a right group (keyboard control / notifications / settings). It slides down out of view automatically while the soft keyboard is visible.
- **Mobile sidebar** -- Same activity bar + sidebar layout as desktop, sized and spaced for touch.
- **Project switching** -- Tapping the project icon in the floating menu bar opens a project-switcher popover; each project is identified by its icon and color.
- **SP keyboard control overlay** -- Opened from the keyboard icon in the row of keys under a terminal. It starts below the terminal without hiding any row; drag its grip to float it, translucent, wherever you like. It lets you send commands (arrow keys, Ctrl+C, etc.) to the currently displayed window without needing focus.
- **Soft keyboard** -- While it is open, the whole screen fits above it: the last row of a terminal, the quick keys and the input of a chat sit right on the keyboard, and the status bar at the bottom is hidden until it closes. Where very little is left above the keyboard (a phone on its side), nothing is resized.
- **Notifications menu** -- Renders as a full-screen overlay.
- **Active Windows panel** -- The Active Windows button (with a running-count badge) in the floating menu bar opens a glass-panel list of active windows.
- **Touch swipe scrolling** -- Terminal views support touch swipe scrolling with inertia/momentum.
- **Quick action buttons** -- On mobile viewports (768px and below), quick action buttons (Enter, Tab, Esc, Ctrl+C, Arrow Up, Arrow Down) appear above the terminal.
- **Long-press context menus** -- Long-press on server, session, window, and pane rows in the sidebar, or on tabs, to open context menus (equivalent to right-click).
- **Kanban multi-line titles** -- Task titles on the kanban board wrap to 2 lines instead of truncating to a single line.
- **PWA support** -- Use "Add to Home Screen" in the browser to use AZITO as a native-like app (HTTPS required).

## Global Search

One palette finds and opens windows, tasks, chats and projects across all projects.

### Opening it

- Key: **Shift twice** by default (tap Shift alone, twice). It also works while a terminal, an input field or the chat has focus; capitals and Shift+click do not trigger it. The other choices do not respond while you are typing there. Space twice also does not open it while a button (or a tab, checkbox, menu item and other controls that Space operates) has focus, which includes right after clicking a button with the mouse; click an empty area first. Ctrl+K and Ctrl+R still work there.
- Desktop: the "Search" button in the status bar at the bottom of the screen.
- Phone: "Search" at the top of the workspace's ≡ menu.

### What you can find

| Kind | Matched against |
|---|---|
| Window | Display name, `W-123` (also `w123` or the bare number), server name, project name, the linked task's title and `#number` |
| Task | Title, `#number`, project name, status, source reference |
| Chat | Its title (or **Chat W-number** when it has none), `W-123` (also `w123` or the bare number) |
| Project | Name |

Items whose own number or name (or the start of the name) is what you typed come first, ahead of the usual order of kinds; for a bare number a task with that number comes first, and windows and chats match by the same number too. Words separated by spaces must all match. Case and full-width / half-width forms are ignored. With an empty query the palette lists running windows, recently opened tasks and recent projects.

Opening a result from another project switches to that project's workspace first. If the sessions of a server cannot be read, the palette says so at the bottom and offers a retry. Each result is one line with its name and project; a state is shown only when somebody has to act (approval or input needed). Point at a row to see its number, server and other states.

### Keys inside the palette

`Tab` / `Shift+Tab` filters by kind (shown in the field; `Backspace` or its button removes it), `↑` `↓` selects, `Enter` opens, `Esc` closes. Closing returns focus to where it was.

### Changing the key

In Settings → Keyboard choose **Shift twice / Space twice / Ctrl+K / Ctrl+R / Disabled** (on macOS ⌘ works in place of Ctrl). With Shift twice or Space twice you can also set the double-press interval (0.2 / 0.3 / 0.5 s). The setting is stored per browser. With Shift twice, Ctrl+K or Ctrl+R the same key also closes the palette.

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Shift` `Shift` (configurable) | Open Global Search |
| `Ctrl+B` | Toggle sidebar visibility |

## Sidebar Resize

The sidebar can be resized by dragging its right edge (200px-600px). Double-click resets it to the default width (320px). The width is remembered across sessions and shared across all projects. When collapsed via `Ctrl+B`, the sidebar hides completely to maximize the main content area.

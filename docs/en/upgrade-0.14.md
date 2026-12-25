# Updating to v0.14.0, and going back

v0.14.0 moves your data into a **new database file** (`data.g2.db`). The earlier file (`data.db`) is not rewritten, so you can go back.

## Before you update

- **Free space**: twice the size of the database.
- **Time**: a database of about 90 MB (45,000 records) took about 20 seconds. It depends on the machine and the amount of data.
- **Running work**: it is safer to finish it first.
- **Backup**: keeping a copy of the data folder (usually `~/.azito/data`) is wise. Both versions use the same `master.key`.

## Update

Update from **Settings → System**, or run the installer again. At start, the hub copies and moves the data and checks it before it accepts requests.

If the move does not finish or the check fails, an in-app update puts the earlier version back. See [Install and update](install-and-update.md) for what to do then.

## Nothing runs until you confirm

After the update, **recovery of unfinished work and new runs are stopped until the version is confirmed**. Chat messages are not sent either.

- An in-app update confirms by itself when it succeeds.
- After the installer or a start from source, choose **Use this version** on screen, or run `azito db confirm` on the hub's machine (from source: `npx tsx packages/server/src/main.ts db confirm`).

`azito db status` shows the state.

## Going back

```bash
azito rollback --yes                  # after an in-app update, goes back to the version before
azito rollback --to v0.13.1 --yes     # after the installer or a start from source, name the version
```

- If the hub does not run as a service, stop it first, then start it with `azito start`.

- It is refused while tasks run, questions wait, agents are working in windows, or a chat is working. Finish them and run it again.
- **What was added in v0.14.0 is not shown after going back.** Tasks and settings changed after the update, chats and registered devices do not appear in the earlier version. The data stays in `data.g2.db`.
- Device tokens do not work on the earlier version: connect with the UI token.
- A hub first installed as v0.14.0 has nothing to go back to.

## Updating again after going back

If you used the earlier version and update to v0.14.0 again, you are asked **which data to continue with**. The screen shows the last time and counts of this version's data and the earlier one's; continue with the one you choose (on the command line: `azito db choose <n>`). The two are never merged, and the one not chosen is kept.

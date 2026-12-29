# Registering devices

> **Part of the experimental versions.** Available in the pre-releases v0.14 to v0.19. It is not in the general release (v0.13), and may change before v0.20.0 makes it public.

Register each device (computer, phone, tablet) that uses the hub. A registered device has its own token, which can be revoked on its own.

For how it works, see [Security setup](security-setup.md).

## Management client and sub-clients

| | Management client | Sub-client |
|---|---|---|
| What it is | A screen signed in with the UI token | A registered device (its own token) |
| Adding and revoking devices | Yes | No |
| What it can do | Everything | **Full access** or **Read only** |
| Token | One per hub; renewing it means entering it again | One per device; revoked on its own |

The top of **Settings → Devices** shows which one the current screen is. Keep one computer as the management client, and add your other devices as sub-clients.

You can go on using the UI token as before.

## Scopes

- **Full access**: everything except managing devices.
- **Read only**: lists, status, and notifications while the screen is open. No push notifications, terminals, files, conversations or logs.

## Changing to read only

When the same browser gets a **Read only** key, it deletes what it kept from conversations the next time it opens.

- Deleted: drafts and their attachments, messages waiting to be sent, the input history, the list of notices and the rows of finished windows. Conversation and task tabs stay, without their titles.
- Kept: display settings, layouts, pins and the like.
- If there are unsent drafts or waiting messages, the screen where you enter the pairing code or token says how many.
- Back with a **Full access** key, titles show again once they are loaded. Deleted drafts, history and notices do not come back.
- Swapping one **Full access** key for another deletes nothing.
- Notifications already in the operating system's notification area are not removed.
- If the hub cannot be asked right after the key changes, a device key shows **What this device may do could not be checked** and the app stays closed until it can (it asks again by itself; **Try again** asks at once). **Use another key** goes back to the token prompt; drafts stay.

## Register (pairing)

1. On a management client, go to **Settings → Devices → Add device**, choose the scope, then **Show code**. `azito pair` on the hub's machine does the same (`--scope read` for read only).
2. Open the hub on the new device, choose **Pairing code** as the sign-in method, and enter the code. Opening the URL shown fills it in.
3. Check the device's name and register. The device becomes a sub-client.

A code works once, for 5 minutes. Showing a new code cancels the one before.

A device stays signed in for 60 days, extended on each use.

You can remove that expiry: choose **Keep this device signed in without an expiry** when registering, or switch it later on the sub-client under **Settings → Devices** (read-only devices can too). No expiry means that AZITO does not sign the device out. If the browser deletes the site's data (Safari on iPhone may do so for sites you have not interacted with for a while), register the device again. If a device without an expiry is lost, revoke it on a management client. The UI token still expires after 60 days.

**If you ever entered the UI token on another device**, renew it once your devices are registered: that device can still connect with it after its registration is revoked. The steps are on the **Devices** screen of the management client and in [Security setup](security-setup.md). Registered devices keep working.

## Changing the role

### Change to a sub-client

Press **Change to a sub-client** at the bottom of the **Devices** screen of the management client. The UI token is removed from this browser, which becomes a device with **Full access**. It can no longer list, add or revoke devices. If there is no other management client, change a browser to a management client, or use `azito pair` and `azito client` on the hub's machine, to add and revoke devices.

Opening a pairing address in the browser of a management client and registering has the same effect.

### Change to a management client

Press **Change to a management client** on the **Devices** screen of a sub-client and enter the UI token. The earlier registration stays in the list; revoke it if you do not need it. Revoking also stops the push notifications registered with it.

### Finding the UI token

- An installed hub: run `azito token show` on the hub's machine.
- Running from source: look at `AZITO_UI_TOKEN` in `packages/server/.env`, or the `ui-token` file in the data folder.

Anyone who knows the UI token can do everything. Do not show it to others or paste it into a chat.

## Revoke

On a management client, choose **Revoke** under **Settings → Devices**, or run `azito client revoke <id>` on the hub's machine (`azito client list` shows the ids). The device is disconnected at once and its push notifications stop. This cannot be undone; register the device again to use it.

Renaming a device and issuing it a new token are on the same screen.

## Lost or leaked

Revoke it at once. A **Full access** device may have been able to read the UI token, so follow all of the steps for a leaked token in [Security setup](security-setup.md).

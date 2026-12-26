# Registering devices

Register each device (computer, phone, tablet) that uses the hub. A registered device has its own token, which can be revoked on its own.

For how it works, see [Security setup](security-setup.md).

## Compared with the UI token

| | UI token | A registered device's token |
|---|---|---|
| How many | One per hub | One per device |
| Revoking | Every device starts over | That device only |
| What it can do | Everything | **Full access** or **Read only** |
| Registering and revoking devices | Yes | No |

You can go on using the UI token as before.

## Scopes

- **Full access**: everything except managing devices.
- **Read only**: lists, status, and notifications while the screen is open. No push notifications, terminals, files, conversations or logs.

## Register (pairing)

1. On a screen opened with the UI token, go to **Settings → Devices → Add device**, choose the scope, then **Show code**. `azito pair` on the hub's machine does the same (`--scope read` for read only).
2. Open the hub on the new device, choose **Pairing code** as the sign-in method, and enter the code. Opening the URL shown fills it in.
3. Check the device's name and register.

A code works once, for 5 minutes. Showing a new code cancels the one before.

A browser now using the UI token can switch to a device token with **Register this device** under **This browser**. After that it can no longer open the device list, so add your other devices first. The device gets **Full access**. A device stays signed in for 60 days, extended on each use.

**When you are done, change the UI token.** Anyone who knows it can still connect after a device is revoked. The steps are on the **Devices** screen and in [Security setup](security-setup.md).

## Revoke

Choose **Revoke** under **Settings → Devices** (opened with the UI token), or run `azito client revoke <id>` on the hub's machine (`azito client list` shows the ids). The device is disconnected at once and its push notifications stop. This cannot be undone; register the device again to use it.

Renaming a device and issuing it a new token are on the same screen.

## Lost or leaked

Revoke it at once. A **Full access** device may have been able to read the UI token, so follow all of the steps for a leaked token in [Security setup](security-setup.md).

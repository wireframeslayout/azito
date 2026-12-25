# File Storage Guide

> **File storage is disabled by default.** Provision an S3-compatible storage backend (local MinIO, AWS S3, Cloudflare R2, SeaweedFS 4.57, etc.), then register it under Settings → Storage to enable this feature.

AZITO provides per-project file storage backed by [MinIO](https://min.io/), an S3-compatible object storage server. You can upload files via the sidebar or drag-and-drop, and copy shareable URLs for use in chat or documentation.

## MinIO Setup

AZITO includes a `docker-compose.yml` at the project root that defines a MinIO service.

### Start MinIO

```bash
docker compose up -d
```

Before the first start, set `MINIO_ROOT_USER` and `MINIO_ROOT_PASSWORD` in the `.env` file at the repository root (for example with `openssl rand -hex 24`); `docker compose up` refuses to start without them.

| Setting | Value |
|---|---|
| API endpoint | `http://localhost:9000` |
| Console (web UI) | `http://localhost:9001` |
| Root user / password | the values in `.env` |
| Data volume | `minio-data` (Docker managed) |

The MinIO console at `http://localhost:9001` lets you browse buckets and objects directly if needed.

### Verify MinIO is running

```bash
docker compose ps
```

You should see the `azito-minio` container in a running state.

## Configuration

Once MinIO is running, configure AZITO to connect to it:

1. Open **Settings** from the AZITO navigation.
2. Choose **Storage**.
3. Enter:

| Field | Value | Description |
|---|---|---|
| Endpoint | `http://localhost:9000` | MinIO API URL |
| Access Key | `MINIO_ROOT_USER` in `.env` | MinIO root user |
| Secret Key | `MINIO_ROOT_PASSWORD` in `.env` | MinIO root password |
| Bucket | `azito-files` | Bucket name (created automatically) |
| Region | `us-east-1` | Default region |
| Max File Size | `100` MB | Maximum upload size (1–500 MB). New installations start at 100 MB; an existing one keeps the value it has |

AZITO will automatically create the bucket if it does not exist on first upload.

## Uploading Files

### From the sidebar

1. Open the Workspace and choose **Storage** in the sidebar.
2. Press **Upload** in the row of actions and choose **Upload files** or **Upload folder** (a right-click beside the rows offers the same).
3. Choose what to upload (several files at once are fine).

**Upload here** in a folder's menu sends files into that folder.

### Drag and drop

Drag files or folders from your desktop onto the Storage sidebar to upload them to the folder being shown. Drop them on a folder's row to put them inside it.

Dropping files on the tab area of the Workspace (the terminal or chat view) also uploads them to the project's storage. When the upload finishes, the file's URL is copied to the clipboard and a toast confirms it. A tab that does not belong to a project uploads nothing (it says so). This drop is not available on phones.

> Dropping files on the chat input bar, pasting them into it, or using its attach button does not use storage: the file is put in `.azito/attachments` in the home folder of the user running AZITO on the window's server and its path is inserted into the input. No storage setup is needed. See the [Workspace Guide](workspace.md#attaching-files-in-chat).

### Upload progress

While files are being sent, a card shows how far it is, with a **Stop** button (it stops after the file being sent). What could not be sent stays listed with the reason, and what a stop left out as "Not sent"; both can be sent again to the folder first chosen, one by one or all together. No other change (move, delete, rename, create) can start while an upload runs.

## Managing Files

The title row shows how much the project stores; above 10,000 objects it is a partial total, shown as "… or more". Below it are the actions (new folder, new file, upload, refresh, sort), a filter for the current folder, and the path. Sort by name, updated time or size, ascending or descending; when sorting by time, rows show the time instead of the size. Image files (JPEG, PNG, GIF, WebP, SVG, BMP, ICO) have a small thumbnail.

### Menus

Right-click a row, or press **…** at its end.

| On | Items |
|---|---|
| A file | Open, Download, Copy URL (for agents), Rename, Move…, Info, Delete |
| A folder | Open, Upload here, Rename, Move…, Info, Delete |
| Two or more selected | Move…, Delete, Clear selection |
| Beside the rows | New folder, New file, Upload files / folder, Select all, Refresh |

**Info** shows the location, kind, size and updated time; for a folder it counts the files inside and their total size. **New file** makes an empty Markdown file (`Untitled.md`) and opens it in the editor once it is named.

### Selecting and moving

- Ctrl-click (⌘ on macOS), or the checkbox that appears on a row under the pointer, adds to the selection; Shift-click takes a range.
- With two or more selected, a bar under the list offers move, download (when all are files), delete and clear.
- Drag rows onto a folder's row or a step of the path to move them. **Move…** walks the folders to choose a destination, and can make a new folder there.

### Keyboard

| Key | Action |
|---|---|
| ↑ / ↓, Home / End | Go between rows |
| Enter | Open |
| Space | Select or deselect |
| Shift+↑ / ↓ | Select a range |
| Ctrl / ⌘+A, Esc | Select all, clear the selection |
| F2 | Rename |
| Delete | Delete (asks first) |
| Backspace, Alt+↑ | Parent folder |
| Shift+F10, Menu key | Open the menu |

### On a phone

**…** at the end of a row, or a long press, opens the same actions in a sheet. **Select** starts the select mode: tap rows to select them, then move, download or delete them from the bar at the bottom; **×** ends it. Dragging rows is not available.

On a wide tablet, **…** or a long press opens the same menu as on a computer; its first item, **Select**, starts the same select mode.

### Downloads and URLs

Downloads go through the AZITO server, so the storage itself does not have to be reachable from the browser. **Copy URL** copies the same kind of address, for agents; it needs authentication, so it does not open in a browser.

```
https://<host>/api/projects/<projectId>/storage/<filename>/raw
```

## Storage paths

Files are stored in MinIO under:

```
<bucket>/projects/<projectId>/[<folder>/]<timestamp>_<filename>
```

Each project has a directory of its own.

## Production Considerations

For production use, consider the following changes:

- **Strong credentials** -- Change `MINIO_ROOT_USER` and `MINIO_ROOT_PASSWORD` in the repository-root `.env` and in the AZITO storage settings.
- **Persistent storage** -- The Docker volume `minio-data` persists data across container restarts. For backups, consider mounting a host directory instead.
- **HTTPS** -- If MinIO is accessed over the network, configure TLS or place it behind a reverse proxy.

## Distribution onboarding and status

An optional `distribution.json` next to the hub executable may supply `storage.onboarding.options`. Build a distribution with `--distribution <file>` to validate and include it. An absent file or absent onboarding uses the OSS guidance; malformed or invalid configuration prevents startup. The onboarding object has `heading`, `body`, `options`, and optional `dismissible` (default true). Each option has `id`, `kind`, `title`, and `description`: `connect-s3` and `local-minio` open the corresponding guidance, `link` uses an HTTP(S) `href`, and `managed` uses `defaults` containing an HTTP(S) `endpoint` and `bucket`. Managed selection retains the saved credentials. Changes to this file require a hub restart.

`GET /api/projects/:id/storage/status` distinguishes `unconfigured`, `unreachable`, and `ready`. The status is probed with a HeadBucket request only; it has no side effects and never creates the bucket. A successful probe marks even the default configuration as configured. A missing bucket reports `unreachable` with reason `bucket` regardless of configuration; use “Create bucket” in the panel to create it. Other probe failures report `unreachable` when configured and `unconfigured` otherwise. Upload still creates a missing bucket automatically.

## Folder and file operations

The storage API accepts project-relative paths; folders end in `/` and are represented by zero-byte marker objects. `GET storage/entries` accepts `prefix`, `limit` (default 200), and `cursor`. `POST storage/folders` accepts `prefix`; `PATCH storage/entries` accepts `key` and `displayName` for files or `prefix` and `newName` for folders; `POST storage/move` accepts `keys`, `prefixes`, and `destPrefix`; `POST storage/delete` accepts `keys` and `prefixes`; and `GET storage/stat` accepts `prefix` (empty for the whole project) and returns `count` and `totalSize` without the folder markers, and `truncated` (`true` when counting stopped at 10,000 objects). Upload accepts an optional multipart `prefix` field. File keys include the project root; folder prefixes are project-relative. Folder moves are limited to 1,000 objects and copy before deleting the source; partial failures are reported. S3 cannot make the existence check and copy atomic against external writers. File renames retain the object key and store the display name in metadata. The panel is a folder browser: it supports sorting by name, size or date, filtering by name, moving and deleting multiple selected entries, renaming, and uploading by dropping files or folders.

Text and Markdown files can be opened from the storage list and edited in the workspace (for the bar over an opened file see [File Operations](./files.md#the-file-bar)). Save uses the object's ETag to detect changes; on a conflict, compare the current content, reload it, or explicitly overwrite it. Text editing accepts UTF-8 files up to 500 KiB. If the S3-compatible service ignores conditional PUT, another write between the metadata check and save can still be overwritten.

For text, `GET /api/projects/:id/storage/content?key=...` returns `content`, `etag`, `language`, and `size`. `PUT` accepts `key`, `content`, and `baseEtag`; use `force: true` for an explicit overwrite. A conflict returns HTTP 409 with `error: "conflict"`, `etag`, and `content`; an S3 412 is translated to 409. The ETag is checked before saving, but an S3-compatible service that ignores IfMatch can still miss an update between that check and the write.
If the latest content cannot be read as text, the 409 response contains `error: "conflict"` and either `latest: { error, code }` with the reason or `latest: null` when it cannot be retrieved.

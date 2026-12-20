# Files

[Browser QCodex 0.179 in Files](docs/browser-qcodex-179.md) covers opening the right document, converting a recording and verifying saved copies.

## Find a saved file

In your account, choose **Search files** and enter all or part of a filename. Press **Enter** or choose **Search**. Matching ignores capitalization. To search just the open folder, select **This folder only**. The toolbar filter also stays in the current folder.

If several files have the same name, compare the full folder paths. Select a result to go to its folder and highlight that file. Use **Open** or press **Enter** on the selected row when ready. **Escape** closes search without opening a file.

Search uses saved account names and checks the versions of the results. It does not search file contents. If the account is too large for a complete list, open a likely folder and use **This folder only**. Search again if the file changes.

## Check an interrupted move or rename

If the connection drops after you confirm a change, choose **Check locations**. Files looks for the original and destination names in the two folders. This reads the folders once each and never sends a second move. Open the files to verify their contents before you try again. A matching name can belong to a file that was already there.

The warning stays in this window when you refresh. **Dismiss** clears it without changing either file. Closing Files clears the warning too.

Agents can call `check-locations` with an empty object in the same window after an interrupted move. The result contains `outcome` set to `unknown`, plus `sourcePresent` and `destinationPresent` booleans. The command does not return the private path chosen in the confirmation dialog. It rejects extra arguments, missing recovery state and denied folder access. It cannot perform a move or dismiss the warning.

### Local compatibility checks on December 15

Chromium with Intel UHD Graphics 620 and SwiftShader passed isolated browser exercises at 390, 820 and 1366 CSS pixels. Each run used synthetic storage and simulated a lost response before or after the move. Both toolbar and command flows required user confirmation. These checks cover the Files component. Desktop integration, live storage recovery and physical phones need separate verification.

## Send or receive a copy

1. Open **System Tools → Files** and select one saved file. Choose **Share a copy** on the toolbar or in the file menu. The review opens with **Cancel** focused. Press Escape to leave.
2. On a supported device, **Choose app…** opens the picker for the app and recipient. Check that app for delivery. If this browser or file type cannot use the device picker, **Download copy** saves a local copy for you to send separately. Nothing downloads on cancellation.
3. To receive a file, save the attachment on your device, open the destination folder in Files and choose **Upload**. If the name conflicts, choose **Save a separate copy…** and check the suggested name. **Save copy** creates a new file. **Dismiss** leaves the existing file alone. A batch stops at the first conflict. Select any remaining files again.

Only the saved version travels. A sent copy cannot be recalled. It gives the recipient no access to your folders or later edits. Files has no shared-folder invitation or inbox. Guest uploads stay in this tab unless you register before leaving.

A signed-in assistant can request the same review with `review-share` using the exact `path` and view `revision` from `inspect-folder`. The command accepts no destination, recipient or automatic confirmation. You choose whether to prepare the file, use a device app or download it. Both paths check the selected revision through the existing download operation. The command returns only a status of `cancelled`, `handed-off` or `download-started`. Delivery still depends on the receiving app. Stale selections and folders are refused.

A signed-in assistant can request **Open** with `review-open`, using the exact `path` and view `revision` returned by `inspect-folder`. You choose **Open** or **Cancel**. Files uses the same default application as its toolbar and checks the reviewed revision again. An already open document keeps its unsaved edits and receives focus.

## Storage and desktop integration

An independently owned Chonky/React file-browser view. The historical `apps/system/files/` baseline, its tests, mirror features and dependency patch provenance remain preserved. The public `@webos/files` package uses the same pinned Chonky 0.3.10 and React 19.2.0 libraries with a new explicit server-authoritative domain controller. It does not load the old mirror/guest interface or report local browser writes as account saves.

Synchronous `mount` requires the shared Storage service, exact instance/session identities, an opaque caller authority and authorizer, and an `openFile` callback. Async `ready` reports the initial real server listing. UI and the public `execute` interface call the same controller. Ordinary inspection returns browsing metadata, not credentials or file bytes. Closing a Files view disposes its UI and downloads, retaining the shared Storage service.

Current server operations cover listing/navigation, upload, new folder, revision-checked rename/move/delete, snapshot download and opening through the host. File revisions are read before confirmation dialogs and supplied as exact mutation preconditions. Upload creates a new file and refuses a collision. Acknowledged saves remain acknowledged if a later listing refresh fails. Interrupted mutations are reported as outcome unknown, never automatically retried or labelled saved. Backend account authority enforces ownership regardless of UI visibility.

The parent's files_upload_browser.mjs verifies the actual toolbar picker and browser-protocol external-file drops with 4 MiB binary payloads, exact server-backed byte/hash round trips, a fresh browser context, cancellation, collisions and destination changes. The separate viewer_browser.mjs covers the existing desktop/window and Text/WordCraft account-file workflows. Existing baseline helper tests cover the preserved implementation separately. These are not physical OS drag, media decoding or delegated-agent qualifications.

External files can be dropped into Files or selected with Upload. Both paths use the same server-authoritative import operation and show upload/confirmation/error messages. Picker selection and each batch item retain the intended folder; navigation cannot redirect a pending import. Folder drops are rejected. Existing names are refused without overwriting account bytes. File-picker selection and cancellation use native input events with listeners removed on unmount.

The toolbar Upload button opens the browser's native picker directly from its click handler, using showPicker when available and input.click otherwise. The public Chonky toolbar slot hosts this button; its asynchronous file-action dispatcher is not the toolbar trigger. Only one chooser may wait for selection. A late cancellation notification cannot overwrite a started/completed import or its error. The parent browser regression also exercises that late-event case explicitly.

Select several items with Ctrl/Meta-click, Shift-click for a range, or Space. The existing up arrow beside the My files breadcrumb navigates to the parent folder. The header has no duplicate Up or selection-mode buttons. Delete in the toolbar/context menu or the Delete key opens one confirmation listing every selected item. Cancel changes nothing. Rename, Move and Download still require a single selection.

The shared controller's `remove` operation accepts either `{path, expectedRevision}` or `{items: [{path, expectedRevision}, ...]}`. It captures and validates the complete selection, then authorizes every exact resource before the first deletion. Each file keeps its selected SHA-256 as the server mutation precondition; empty folders use null. Deletions run sequentially with the view busy. The first refusal/interruption stops remaining items, refreshes when possible, and reports the acknowledged count. An unknown outcome is never retried or counted as confirmed. Folder deletion is empty-only, never recursive. Domain tests cover validation, authority, mutable-input capture, navigation, stale revisions, interrupted outcomes, revocation and partial progress. The parent's `tests/files_delete_browser.mjs` exercises actual selection/confirmation gestures over signed account storage, including a second browser revision race and fresh-context retrieval.

Legacy recursive copy, archive/extraction, other multi-selection workflows, background mirror/draft recovery, internal drag moves and server word-count are preserved but not yet ported into this interface. Internal Chonky drag/drop remains disabled. Folder moves remain unavailable. The parent viewer opens Text and WordCraft through the public host callback. No live account data was copied or migrated.

Move accepts a destination path relative to My files and uses Storage's revision-checked rename operation. It never implements a copy/delete substitute. Folder moves remain unsupported; destination collisions and permission checks are enforced by the server.

Operation authorization receives the captured browsing directory, source path,
computed destination (for import, mkdir, rename and move), and expected source
revision. If navigation changes the directory while authorization waits, the
pending operation is refused before Storage runs. A grant for one folder cannot
follow a later navigation into another. Tests cover this race and policies that
grant one destination while denying another. This is a local domain boundary;
delegated server authentication remains a separate integration requirement.

## Activating an existing editor

The optional host `activateFile` callback receives the authorized canonical
path, filename and Files instance/session identity. It must return a boolean.
A true result activates the existing editor before Files transfers any bytes;
`execute('open')` then reports `{status: 'activated', path}` without claiming a
newly loaded revision. A miss follows the ordinary server read and exact-revision
`openFile` callback. That callback can also acknowledge activation when another
Files instance opened the document while the read waited. Folder navigation and
server authorization are unchanged.

The current composition reuses Text windows by account and full current path,
including after Save As. It leaves their unsaved document and base revision
intact. WordCraft multi-document activation remains separate work. Domain tests
cover authority, no-transfer activation, misses, late races and invalid replies;
the parent `tests/text_activation_browser.mjs` checks real Files/CodeMirror.

A snapshot on a PostgreSQL-backed home also returns `acceptedRevision`, which identifies the file and its accepted revision number. Pass it with the selected `expectedRevision` (the SHA-256) to move, rename, remove, download or Open With. The desktop retains both values while a confirmation dialog is open. This protects a selection when another session restores identical bytes or replaces the file under the same name.

## WebOS compatibility

The 2026-12-12 local Desktop and Files preview passed in Chromium 141 on Intel UHD 620 at 390 and 1366 CSS pixels and on SwiftShader at 390, 820 and 1366. Narrow layouts used touch emulation. The window caption and task switcher identified the current folder. Upload, guest promotion, signed move, cancellation, reload and download worked on both renderers. No dedicated GPU was needed. The signed-in `inspect-folder` and `review-move` commands rejected invalid and stale moves, and the user confirmed the destination. Shared-folder permissions and simultaneous edits remain separate checks. See [the earlier phone test](docs/webos-qa/PHONE.md).

### Files saved from another app

If you open Files while Calculator is still syncing a session, the new file appears when the upload finishes. Files checks the folder with the server before showing a new entry. A pending upload, a conflict or an unconfirmed deletion never creates a row. Refresh remains available for manual checks. In a local Chromium 141 test, a delayed session appeared with a single listing request in each of five configurations across Intel UHD 620 and SwiftShader. Downloading the session confirmed the stored result.

### Check changes on this device

When signed in, the rows in My files show the last account listing. An editor
can have newer changes in this browser. Check the number pending above the
list. The warning names pending items in this folder when available. Totals
cover all folders for this account on this device, including pending deletions.
Downloads and sharing use the account version. A check time describes the last
completed scan. It cannot confirm edits made after that check.

Keep the browser open until changes are confirmed. Follow any connection or
storage advice, then choose **Refresh** to recheck the list and device status.
The background service handles retries. Review conflicts in the affected folder
before choosing **Keep both** or **Cancel deletion**. Guest files remain in the
current tab.

A signed-in assistant can use `inspect-sync` with no parameters. Its read-only
result contains `pending`, `conflicts`, `lastSynced` (milliseconds since the
Unix epoch, or null) and an error category or null. Unknown counts are null.
This command returns no filenames or raw errors and cannot start a transfer.

### Copy exchange checks

The local Chromium 141 rehearsal used two temporary SQLite accounts, a second sender session and a guest. It compared exact downloaded bytes, uploaded them through the recipient's picker and checked both files again after signing back in. A file replaced during download review was refused. Intel UHD 620 at 390 and 1366 CSS pixels and SwiftShader at 390, 820 and 1366 passed. The narrow layouts used touch emulation. The checks include keyboard cancellation, command validation, unavailable sharing, an unsupported file type and device cancellation. The device picker was simulated. Real device delivery, physical phones, other browsers and PostgreSQL were outside this rehearsal.

To repeat, run from the Files repository with Python Playwright and Chromium installed. Use a built WebOS development viewer containing this Files package and a Python environment that can run the parent's backend. Set `WEBOS`, `VIEWER` and `QA` to the parent checkout, viewer and a private report directory outside the checkout and web roots. Supply `--python` for a separate backend Python interpreter or launcher.

```sh
node --test tests/*.test.mjs
python3 tests/share_copy.py --server "$WEBOS/scripts/run_development.py" --viewer "$VIEWER" --output "$QA" --renderer software --widths 390 820 1366
python3 tests/share_copy.py --server "$WEBOS/scripts/run_development.py" --viewer "$VIEWER" --output "$QA" --renderer gpu --widths 390 1366
```

The script starts the loopback development server on an ephemeral port and deletes its temporary account state on exit. It blocks external browser requests, uses the saved Desktop preference for dismissed guest maps and writes masked screenshots and a JSON report to the private output directory. For a partial build, `--overlay` can point to a second viewer root containing the new `assets/desktop/apps.json` and its matching Files package.

## Returning from an editor

Open an image or a report in Files, save a copy under a new name in the same folder and close the editor. On a phone the same Files window returns. The new entry appears without pressing Refresh. In a guest tab the view listens only to that temporary workspace. A guest still needs to download a copy before closing the tab.

The automatic update uses the existing authorized listing command when the folder is idle. It cannot write, retry a transfer or resolve an account conflict. An active operation takes priority. Use Refresh to retry a failed listing. See `tests/synced-listing.test.mjs` and the Image Editor browser test for the complete save and reopen sequence.

When a Download or another foreground action interrupts an automatic folder
check, Files checks the same folder once more after it becomes idle. This
requires the newly synced file to still be missing from the list. Each check
uses the current session's normal listing permission. A failed request needs
manual Refresh. Files never repeats a download, upload or other user action.

## WebOS desktop checks on December 13, 2026

The selected name and extension stay visible on small screens. After an
account save in Text Editor or PdfCraft, an open Files window in that same
folder checks for the new revision. A foreground operation gets priority.
If a network check fails, use **Refresh** after reconnecting.

Checks covered both original and edited bytes, returning to Files, device
status and the signed-in `inspect-sync` command. Delayed upload tests used
a local account with an intentionally held response.

These workflows passed in Chromium 141 with Intel UHD 620 graphics and with
SwiftShader software rendering. Tests used 1366 px desktop and emulated
390 px touch layouts on both renderers, plus an 820 px software layout.
Physical phone testing and broader compatibility remain open.

## WebOS first-use checks on December 13, 2026

Files shows a loading indicator until the first listing arrives. A failed
request keeps **Refresh** available. Retry in the same window to keep your
filter. A confirmed empty folder is different from a search with no matches.
The signed-in `inspect-folder` command rejects a busy or unavailable listing.
Local tests delayed the initial response, then returned an error. A retry
preserved the filter and clearing it exposed the saved rows.

The local WebOS checks used Chromium 141 with an Intel UHD 620 and with
SwiftShader software rendering at 390 and 1366 CSS pixels. An 820 pixel
layout ran in software. Touch was emulated. Physical phones and assistive
technology still need separate trials.

## Reading a folder status

The hint in an empty, filtered or unavailable folder uses the desktop text
colour. On a phone in portrait orientation a brief desktop notification
leaves room for the status line above it. The local browser test delayed the
first listing, returned an error and checked the message and the notification
together. Refresh retained the current search. Clearing it showed the rows.

The December 13 tests used Chromium 141 and an Intel UHD 620 at 390 and 1366
CSS pixels. SwiftShader software rendering ran at 390, 820 and 1366 pixels.
Touch was emulated. Physical devices and assistive technology remain open.

## Opening a row during Refresh

If a folder is updating, Files keeps the previous rows visible. A double-click
or Enter on a busy row leaves the file closed. The status line tells you when
to try again. Check the refreshed row before opening it. Files never saves the
gesture for later. A double-click spanning different listing revisions also
requires a fresh attempt.

Isolated Chromium checks on SwiftShader and NVIDIA RTX PRO 6000 verified
the busy message, the retry prompt and a successful retry with the same
signed-in test file. A trusted keyboard confirmation also opened the file
through the signed-in review-open command. Physical touch and assistive
technology remain unverified for this interaction.

## Reading file sizes

Files shows exact byte counts below 1 kB. A three-byte text file displays
**3 bytes**, while an empty file displays **0 bytes**. Larger files use
decimal units. Select a file to read the exact count in the status area.

Isolated guest checks on December 15, 2026 covered Chromium with NVIDIA
RTX PRO 6000 at 1366 px and SwiftShader software rendering at 320 and
390 px. Each run downloaded five sample files and verified their bytes.
The labels appeared in the accessibility tree. Physical touch and screen
reader behavior still need testing.

For a signed-in command, inspect the folder again after Refresh. If
`review-open` reports that Files is busy or the folder changed, the old
selection cannot open a file. Check the new listing and ask the user to
confirm the intended file again.

## Convert a recording

Select a 16-bit WAV or FLAC file and choose **Convert audio**.
Use **Convert**, choose a new name in that folder and save the copy.
Play both files and check that they have the same duration. If the name
is already in use, keep the existing file and choose a new name.

The signed browser qcodex review also exposes `mcp__files__convert_audio`.
It accepts the exact `/workspace/` file path and a new filename.
It uses the Files controller, the same local FFmpeg worker and the same
16 MiB input and 15 MiB decoded limits. The command refuses to replace
an existing file. It reopens the stored bytes and checks the original
revision before returning a confirmed path and duration.

A cancelled conversion can race a save already sent to storage.
Check Files before retrying an unconfirmed save. An unrelated tab or a
different account cannot receive the folder refresh from this tool.
The existing chat review dialog and manual controls remain available.

### Verified PhotoCraft exports

The browser routes `mcp__photocraft__flip_copy` through the same signed
Files controller as the audio conversion workflow. It checks the source
digest, accepted revision, pending device edits and filename before
opening a new project. A second decoder compares every pixel with the
horizontally mirrored source. A single create-only operation writes the
PNG. A readback must match the exported bytes and the newly assigned
revision. Losing confirmation leaves an uncertain outcome. Check Files
before requesting another export.

Chromium with software rendering passed the synthetic 96 × 64 PNG case.
Real account sync and a physical phone remain separate acceptance checks.

## Verifying a mirrored VectorCraft drawing

Use a distinct SVG filename in the source folder. The input may contain
one to 128 solid rectangles on an integer artboard up to 4,096 pixels on
each side and 4,194,304 pixels in total. The source limit is 256 KiB.
A responsive SVG can omit both dimensions when the viewBox defines the
whole artboard. The importer rebuilds accepted geometry and colors,
including the editor’s own simple grouped export. Other drawing features
require manual work.

Files compares the number of objects, dimensions and every decoded
pixel with a horizontal reflection before creating the copy. It checks
the source revision again and verifies the saved bytes and new revision
after creation. Keep the original and check Files if confirmation fails.
The isolated browser checks use temporary storage. Live sync and
physical phone testing remain open.

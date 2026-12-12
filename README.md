# Files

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

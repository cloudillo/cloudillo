# Changelog

All notable changes to the Cloudillo web client (`cloudillo`) are listed here. The server, the
container image and the crates are in the
[cloudillo-rs changelog](https://github.com/cloudillo/cloudillo-rs/blob/main/CHANGELOG.md), which
has the same version number `X.Y.Z`. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

Every release has a **Security** section: security fixes and hardening in the web client.
`release.sh` in cloudillo-rs refuses a tag whose version has no section here.

## [Unreleased]

### Security
- Ideallo: malformed live previews and cursors from another user are ignored; one could crash the
  board for everyone who had it open.

### Added
- `@cloudillo/crdt`: `createEditor()`, guarded edits with one undo step per user action;
  `createLivePresence()`, throttled live previews; `dropRepeats()` and `deleteItems()`,
  which remove repeated or matching array items.
- `@cloudillo/react`: `useDocEditor()` and `useSelectionEdit()` hooks for the canvas apps.
- `@cloudillo/react`: `useBusDocInfo()`, what the shell tells about the open document; `useCloudillo()` also
  returns the `theme`.
- `@cloudillo/canvas-tools`: `refitHeight()`, `isPresenceBox()`, `isSize()`, the `PresenceBox` type
  and `MAX_PRESENCE_BOXES`.
- `@cloudillo/canvas-text`: `measureRichTextHeight()`, `useTextMeasureRev()` and
  `clearTextMeasurements()`; `RichTextEditor` has a `placeholder` prop, styled by the app.
- `@cloudillo/react`: `NumberInput` has a `prefix` prop, and `PropertySection` a `persistKey` prop that
  remembers whether the section is open until the page reloads.
- Prezillo: a text box can grow to fit its text.
- Prezillo: several selected objects can be edited together in the properties panel. Values that differ
  show as "Mixed", and a message tells how many locked objects were skipped.
- Prezillo: align and distribute buttons for several selected objects.
- Prezillo: a floating bar next to the selection with its most used properties, and a menu for z-order,
  duplicate, lock and delete. F6 moves the focus into it and back.
- Prezillo: Ctrl+B, Ctrl+I and Ctrl+U format the selected text objects.
- Prezillo: a handle on rectangles for the corner radius, and handles on both ends of a line; Shift snaps
  the angle of the line to 15°.
- Prezillo: dragging an object whose position, size or rotation is locked by its template shows a message
  with an Unlock button.
- Prezillo: a shape can have its own linear or radial gradient, with a handle on the canvas for its
  direction or centre.
- Prezillo: images can be cropped without changing the file: double-click the image, or use Crop in the
  properties panel or the floating bar's menu.
- Prezillo: images can have an alt text, and Replace swaps the picture of an image but keeps its place
  and size.
- Prezillo: PPTX import and export keep the crop and the alt text of images. A PPTX file contains the whole
  image, so its crop can be changed there; a PDF contains only the visible part.
- `@cloudillo/canvas-tools`: `FloatingPropertyBar` and `computeBarPosition()`; `topReserved` keeps the bar
  below a toolbar at the top of the window.
- `@cloudillo/canvas-tools`: `RotationHandle` has an `onDoubleClick` prop.
- Prezillo: controls for line arrows, line cap, dash style, shadow, letter spacing and the pivot point.
  Arrows and shadows show on the canvas, in presentation mode, and in PDF and PPTX exports.
- Prezillo: a slide can have steps. A step moves, resizes, turns, recolours, shows or hides objects, and
  plays effects: Fade, Fly in, Grow, Wipe, Draw, Text by paragraph, Pulse, Shake, Spin and Highlight.
- Prezillo: a step starts on click or automatically, with an optional wait. *Timing* shows its animations
  as bars, and *Play* previews the steps on the canvas.
- Prezillo: a step can move a camera over the slide, with zoom and rotation. Objects with *Pin to screen*
  stay in place.
- Prezillo: steps play in presentation mode, in the presenter view, for followers and on the cast screen.
- `@cloudillo/canvas-text`: `RichTextDisplay` has a `visibleLines` prop, and `deltaToLines()` is exported.
- Pagillo: the layout engine can be restarted without a reload, and a font that failed to load is
  retried, automatically or with a button.
- Files: the list view shows thumbnails.
- The tag filter has a "Clear all" button.
- Document apps and the shell's Files, Feed, Messages and Rooms pages show an icon that tells whether
  everything is saved on the server, with details in a popover. It also warns when a change may have
  been lost with the connection or was refused by the server.
- Files, Feed, Messages and Rooms list the documents that hold unsynced edits on this device. Edits that
  can no longer be synced can be discarded there.
- Leaving a document whose edits are not saved anywhere yet asks first, also inside the shell, and also
  when the edits are in an embedded document.
- `@cloudillo/core`: the `SyncState` and `SyncSource` types, and `nextSyncState()`.
  `SyncState.pendingSince` tells when the oldest unsaved edit was made, and `SyncState.closeCode` why the
  server closed the link for good.
- `@cloudillo/crdt`: `docSync()`, whether the server has every edit of a document. `@cloudillo/rtdb`:
  `RtdbClient` has `getSyncState()`, `onSyncChange()`, `markWriteLost()` and `setUnsent()`.
- `@cloudillo/react`: `SyncIndicator`, `useSyncIndicator()`, a `status` prop on `DocBar`, and `useOnline()`.
- `@cloudillo/core`: `guardUnsaved()`, the leave guard that `openYDoc()` and `RtdbClient` start by
  themselves, and `setUnsaved()` of the app bus, with which anything else can report unsaved edits.
  `joinSync()` makes one sync state of two, such as a document and its comments.
- `@cloudillo/react`: `withLibHu()` puts an app's Hungarian texts on top of the library's.
- Files: a bar in the sidebar shows how much storage is used, and a banner warns when it is almost full
  or full. In a community, those who can create content see them.
- Settings > Files: a Storage panel shows what the storage is used for, with a button to empty the trash.
  In a community, only its leaders see it.
- Files shows the approximate size of live documents, and so do the details of the saved icon in the
  document apps.
- `@cloudillo/core`: `api.profile.storage()` with the `StorageUsage` type, `formatBytes()`,
  `formatFileSize()`, `isLiveDoc()`, and an optional `size` in `DocInfo`.
- `@cloudillo/core`: `CLOSE_QUOTA` (4414), the close code of the server when the storage is full.

### Changed
- Prezillo: the properties panel of a selected object starts with its name, visibility and
  lock, followed by Layout, Appearance and one section for its type.
- Prezillo: editing the appearance or text style of an object from a template overrides the
  template without unlocking first. The panel shows the number of overrides and can reset them all.
- Prezillo: on mobile, the properties sheet has the same sections as the desktop panel instead of its
  own tabs, and shows only the object's name, visibility and lock when collapsed.
- Prezillo: text formatting, z-order, duplicate and delete moved from the top toolbar to the floating
  bar.
- Prezillo: the pivot point can be dragged only after a double-click on the rotation handle, or with
  *Edit pivot* in the floating bar's menu or *Edit on canvas* in the properties panel. Before, it was
  easy to grab by accident when moving an object.
- Prezillo: the property fields of an object are disabled while it or its layer is locked.
- Prezillo: a text from a template follows the template's text until something is typed into it. Its
  editor opens empty, with the template's text as a hint. To make the box blank, delete its own text or
  unlock *Content* in the properties panel; the reset button there brings the template's text back.
- Calcillo: text written near the last row adds spare rows below.
- `@cloudillo/react`: `useFileImage()` keeps the loaded picture until a new size has loaded.
- Ideallo: several selected objects can no longer be resized or rotated together; they get an
  outline without handles.
- Opaque is the default theme for users who have not chosen one, with new colours and a new UI font.
  Glass stays available in the settings.
- Open apps follow a switch between Glass and Opaque without a reload.
- `@cloudillo/core`: an app that gets an unknown theme from the shell uses Opaque.
- Files looks for old-format documents only until all are upgraded. It looks again at most a day later,
  and when a document format or the user's roles change.
- `@cloudillo/react`: the `connection` prop of `AppDocBar` takes a `SyncSource`, and `provider` must come
  from `openYDoc()`.
- `@cloudillo/core`: `crdtCacheAppend()` tells whether the shell stored the update, and takes a `mark`
  that makes the shell count this edit as unsynced. `crdtCacheRead()` returns the `marks` of the cache, and
  `crdtCacheConfirm()` removes those of the edits that the server has.
- `@cloudillo/core`: `setTitle()` without `dirty` keeps the unsaved flag.
- Files: the "Has unsynced local edits" badge updates without a reload.
- The storage notification shows the used and the total storage, and opens the Storage panel.
- When the storage is full, uploading or duplicating a file, creating a document or restoring a version as
  a copy says so and tells to free up space.

### Fixed
- Undo restores the whole text after the server has echoed an edit; it could restore only a part.
- Calcillo, Ideallo, Pagillo, Prezillo: edits, imports, undo and redo stop when write
  access is lost.
- `@cloudillo/react`: `FontPicker` works inside a `Popover` or a modal `BottomSheet`; its list opened
  behind them.
- Prezillo: on mobile, the properties sheet no longer covers the last items of a menu.
- Prezillo: dragging a layer next to an object inside it no longer makes the layer disappear, and
  layers that two people moved into each other stay visible.
- Prezillo: changing the columns or rows of a table grid from a template has an effect.
- Prezillo: resizing a line changes its drawn length.
- Prezillo: Bring forward and Send backward work on several selected objects, which keep their order
  among themselves.
- Prezillo: rotation and opacity can be unlocked when the template has the default value.
- Prezillo: an object that belongs to no slide disappears from the canvas when it or its layer is made
  invisible.
- `@cloudillo/canvas-tools`: `GradientPicker` reports an added, removed or moved stop at once. It waited
  a second, and lost the change if it was closed before that.
- Prezillo: PDF export keeps stroke width, dash style and line cap.
- Prezillo: transparent images are compressed in the PDF.
- `@cloudillo/fonts`: `loadFontFaces()` notices unloaded fonts in Brave too, so the first export after
  opening a document no longer places text for the wrong font.
- Calcillo's Upgrade, and "Upgrade all" and "Restore original" in Files, are offered only to those who
  may use them. The old-format notice no longer stays for documents the user cannot upgrade.
- Documents no longer say "Changes saved on this device" when the local cache did not store them.
- An upload refused because the storage is full no longer says "File is too large for this server."
- `@cloudillo/rtdb`: `disconnect()` also ends a connect that is still running or has failed; the client went
  on trying to connect.
- Notillo: comments work after switching to another document while they were still connecting.

### Removed
- `@cloudillo/canvas-text`: `RichTextEditor` no longer has `onHeightChange` and no longer grows by
  itself. Pass the height to show as `height`; `measureRichTextHeight()` gives what the text needs.
- `@cloudillo/react`: `useConnectionNote()`, replaced by `useSyncIndicator()`, and `ConnectionSource`. Use
  `SyncSource` from `@cloudillo/core`.
- `@cloudillo/fonts`: the `Roboto UI` family and its woff2 files. Use `Cloudillo UI`, a renamed
  IBM Plex Sans build, for UI text. The static `Roboto` stays.

## [0.8.23] - 2026-12-15

### Security
- Overrides for vulnerable transitive dependencies; `yjs`, `y-protocols` and `lib0` pinned to
  exact versions.
- Push notification clicks open same-origin paths only.
- Documents open in the sandboxed `viewillo` viewer; Markdown import in notillo is safer.
- Adapted to hashed share-link ref ids and to session revocation.
- The test suite checks that the untrusted sandbox matches the server's CSP tokens.

### Added
- Shell: moderate held posts from the feed, wall and inbox.
- Shell: redesigned feed with sidebar, filters and starred posts; room overview tab.
- Shell: unread and notification counts come from `/me/summary`.
- Shell: device pairing, file versions (named, replace, download) and upload profiles; access
  keys settings; Android native bridge with device settings and push.
- `@cloudillo/core`: `tProfileKeys.settings.defaultRelation` (`'connect' | 'follow'`,
  unrecognised values decode as `'unknown'`).
- `@cloudillo/core`: CRDT close-code constants (`CLOSE_UPDATE_REFUSED`, `CLOSE_UNAUTHORIZED`,
  `CLOSE_DENIED`, `CLOSE_NOT_FOUND`, `CLOSE_TOO_LARGE`, `CLOSE_UPDATE_UNSENT`) and
  `closeCodeError()`.
- `@cloudillo/react`: `SplitButton` and `CloseCodeError` components; `caret` prop on `Button`.
- Large CRDT updates are sent over an HTTP side channel; apps show "Document too large to sync" /
  "Couldn't save your changes" instead of reconnecting forever.
- Shell: relationship control on profiles — Connect / Follow (Join for communities), Accept /
  Decline for incoming requests and invitations, Mute / Unmute.
- Shell: "As community" menu on profiles, to propose partnerships or send invitations as a
  community you manage.
- Shell: Partners tab on community profiles.
- Shell: default relation (Connect / Follow) setting in privacy and community settings.
- `@cloudillo/core`: notifications API (`notifications.list`, `listPaginated`, `count`, `update`,
  `readAll`, `seen`), `tNotificationCounts` and `ListNotificationsQuery`.
- `@cloudillo/types`: `tNotification`, and the `INVT`, `MNTN`, `BDG` and `ACK` action types.
- Shell: notification inbox with categories, per-category toast and sound settings, a
  reminder field on calendar events, and notification counts on community chips.
- `@cloudillo/core`: `CalendarObjectPatch` (the PATCH body type).
- Shell: Files "Shared with me" view.
- Shell: calendar events keep attendees (CN / PARTSTAT / ROLE / RSVP) and alarms the editor
  doesn't show across edits.

### Changed
- Shell: unfollowing a profile no longer asks for confirmation; it shows an Undo toast instead.
- `@cloudillo/core`: `actions.accept(id, { parentId })` accepts a file share into a chosen folder.
- `@cloudillo/core`: `calendars.patchObject()` takes a `CalendarObjectPatch` (was
  `CalendarObjectInput`).
- Shell: push notifications are grouped (`tag` / `renotify`), and a click only opens same-origin
  paths.

### Removed
- `@cloudillo/core`: `actions.dismiss()` (the backend route is gone); archive the notification
  row with `notifications.update(id, { archived: true })` instead.
- `@cloudillo/types`: `tActionStatus` drops `'notification'` (it now decodes as `'unknown'`) and
  adds `'rejected'`.
- Shell: the separate "show this badge" notification flow (`addShownBadge`, `badgeFromAction`);
  received badges rest at `active` and arrive as `BDG` notification rows.

## [0.8.22] - 2026-10-30

### Security
- TOTP two-factor sign-in with an authenticator app.
- Settings show a security log of sign-ins and other account events.
- Administrator UI for scheduled backups, tenant suspension and federation policy (which servers
  this one talks to).
- Settings for signing keys and a ZIP export of the tenant's files, documents, posts and profile.
- The favicon is bundled instead of loaded from cloudillo.org.
- CI actions pinned by commit SHA, installs with `--frozen-lockfile`, `pnpm audit` of production
  dependencies; security policy in `SECURITY.md`.

### Added
- Communities hub in the shell; partnerships moved there, with the access granted to partner
  members (read, take part, keep home roles) chosen when proposing. Filter-aware people and
  community lists with a partner view.
- Messaging rebuilt on the reader-state API: replies, edit and delete for everyone, typing
  indicators, read receipts (switchable under Privacy), pinned messages, in-conversation search,
  media tab, mute, archive, mark as unread and drafts.
- `@idTag` and `@all` mentions, rendered as pills in `RichText`; `@all` can be ignored per group
  or everywhere.
- Group chat roles (admin, moderator, member, observer), join modes (invitation, request, link)
  and community-owned group chats; members can browse and join a community's groups.
- Community badges (verified member, trusted member, patron; bronze to diamond), chosen per
  profile and verified with the issuing community's home node.
- Prezillo slides rail with thumbnails: reorder, duplicate and skip slides; speaker notes, kept
  through PPTX import and export.
- Quillo export to HTML, PDF and DOCX.
- Mapillo loads tile sources from the `map.tile_sources` setting.
- Onboarding settings.
- Setting to turn off the `/` and `@` keyboard shortcuts.
- `onTokenChange` subscription on `AppMessageBus`; `ViewEmbed` hosts can set the container
  `tabIndex`.

### Changed
- Relicensed from LGPL to MPL-2.0.
- React and React DOM 19.3.1; dependency updates.

### Fixed
- `useCloudillo` follows shell token rotation.
- File images no longer refetch on token rotation.
- Scanillo no longer re-resolves temporary IDs on token rotation.
- Relayed embed tokens survive iframe reloads.
- The viewed profile is kept on context switch.
- The gradient stop colour input has an `aria-label`.

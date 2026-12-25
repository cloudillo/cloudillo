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
- `@cloudillo/canvas-tools`: `refitHeight()`, `isPresenceBox()`, `isSize()`, the `PresenceBox` type
  and `MAX_PRESENCE_BOXES`.
- `@cloudillo/canvas-text`: `measureRichTextHeight()`, `useTextMeasureRev()` and
  `clearTextMeasurements()`; `RichTextEditor` has a `placeholder` prop, styled by the app.
- Prezillo: a text box can grow to fit its text.
- Pagillo: the layout engine can be restarted without a reload, and a font that failed to load is
  retried, automatically or with a button.

### Changed
- Prezillo: the property fields of an object are disabled while it or its layer is locked.
- Prezillo: a text from a template follows the template's text until something is typed into it. Its
  editor opens empty, with the template's text as a hint. To make the box blank, delete its own text or
  unlock *Content* in the properties panel; the reset button there brings the template's text back.
- Calcillo: text written near the last row adds spare rows below.
- Ideallo: several selected objects can no longer be resized or rotated together; they get an
  outline without handles.

### Fixed
- Undo restores the whole text after the server has echoed an edit; it could restore only a part.
- Calcillo, Ideallo, Pagillo, Prezillo: edits, imports, undo and redo stop when write
  access is lost.

### Removed
- `@cloudillo/canvas-text`: `RichTextEditor` no longer has `onHeightChange` and no longer grows by
  itself. Pass the height to show as `height`; `measureRichTextHeight()` gives what the text needs.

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

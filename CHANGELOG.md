# Changelog

All notable changes to this project will be documented in this file.

## [0.1.3] - 2026-12-31

### Editing
- Tab no longer moves focus around the main window. The editor, sticky notes, menus and dialogs keep their own Tab handling.

## [0.1.2] - 2026-12-31

### Storage
- Notes are stored as one file per note under `library/`, with a manifest, encrypted folder files and a recovery snapshot. Only changed files are rewritten. The first launch converts `store.json` in a temporary folder, verifies it, then renames it. `store.json` is kept unchanged until the next privacy change.
- A temporarily locked index is retried before falling back to the snapshot. Restoring from the snapshot keeps note files that are newer than it. A failed write-back no longer blocks startup.
- Duplicate note ids in older libraries are renumbered on load so both notes are kept and saves succeed.
- A local device id is created under `%LOCALAPPDATA%\KeleMemoApp` for future sync. It is not stored in the data folder.

### Data safety
- Windows shutdown is detected from `WM_QUERYENDSESSION`. The shutdown screen shows "正在保存笔记…" while saving, and a failed or slow save no longer blocks shutdown with a dialog.
- After a privacy change, removal of old plaintext copies is retried on every save until it succeeds.
- A single undecryptable locked note no longer makes every save fail.
- Each save captures its content before encryption starts, so edits made during a save cannot write a note into the wrong part of the library.
- Locking is refused while edits keep arriving, instead of discarding the latest edits.
- Program and script attachments (.exe, .bat, .ps1, .js, .lnk and similar) are not opened directly. Use "在文件夹中显示" instead.

## [0.1.1] - 2026-12-30

### Data safety
- Uninstall removes matching program files from an embedded hash manifest. Optional data removal checks library identity and preserves unrelated files. Migration requires a separate empty destination and serializes attachment writes with the directory switch.
- Password changes take effect only after the primary save succeeds. A failed primary replacement restores the previous recovery copy. Errors after commit are reported separately.
- Sticky notes share the main save queue and track acknowledgements by note and edit. Exit waits for pending sticky edits, and canceled exits ignore stale replies.
- HTML and Markdown exports turn remote images into links. HTML embeds available local images and restricts network loading.

### Editing and Windows
- Find and replace handles all matches, including large single paragraphs, while rendering highlights in batches. Improved IME, AltGraph, screen reader and intranet link handling.
- Reduced repeated full-document scans and redundant saves. Global search reuses a bounded, in-memory index during an active search. Undo and redo retain asynchronous web card results.
- Window placement writes are coalesced outside the UI thread. A second launch requests activation of the existing main window.
- Windows shutdown and installer-requested exits no longer wait on a sticky note that declined to close. A crashed or disabled sticky note no longer stalls exit.
- Link checks block only junctions and symbolic links, so OneDrive folders remain usable. A data folder holding only first-run window state can be reused on reinstall and is removed on uninstall.
- Updates work for installs at a drive root. A save that never answers is reported as failed and asks for a restart. The uninstall data checkbox shows the path on its own line.

### Build
- Pinned workflow actions and isolated release write access from read-only testing and packaging. Release tags must match VERSION.

## [0.1.0] - 2026-12-12

### Local storage and privacy
- Clarified offline use, network requests, storage location and backups in Settings, the welcome note and README.
- Duplicates of locked notes remain encrypted. Protected notes require confirmation before plaintext export.
- Password changes refresh the automatic backup, and auto-lock interval changes take effect immediately.

### Performance and interaction
- Reduced repeated scans during folder navigation, bulk deletion and import. Failed import batches no longer leave partially inserted notes and folders.
- Fixed global search in focus mode, current-note highlighting, gallery selection counts and fast keyboard selection in sticky notes.

### Windows
- Manual installation and removal now stop when Memo is running. Interrupted exit saves no longer count as successful.
- Quick notes ask before resubmitting the same draft while a save is pending.

## [0.0.14] - 2026-12-12

### Repository
- Moved the project to `now-hot/memo`. In-app update checks and downloads, plus README links, now point to the new repository.

### Editor
- Find & replace: case / whole-word / regex options, F3 / Shift+F3, matches across inline formatting; nested lists and line breaks are no longer searched twice or matched across.
- Section folding with stable section ids and Ctrl+Alt+[ / ]; folding now works while the caret is inside the section.
- Math in lists and tables with full-width operators; results that use variables from earlier items or cells no longer turn into `?`.
- Nested checklists, hashtag highlighting and click-to-filter, link dialog that edits existing links, plain-text paste (Ctrl+Shift+V), and sketch eraser, ellipse tool and paper options.
- Fixed an editor freeze when changing or removing a highlight that contained bold, italic or link text.
- Pasting or importing content with a malformed section link no longer fails.
- Tags such as `#2024`, `#cafe`, `#B2B` and `#B2C` are kept, while common color codes such as `#fff` and `#1a2b3c` are ignored.
- Zero-width regex matches no longer freeze search on supplementary Unicode characters. Pressing Enter on an empty checklist parent preserves its children.

### Windows host
- Quick note window is resizable, remembers its position, and adds Ctrl+S and Ctrl+Shift+Enter. Saves that take longer than 10 s no longer leave saved text behind (which could create duplicate notes).
- Exiting with a quick-note draft asks only once, and forced or installer exits are no longer blocked by the prompt.
- Tray menu colors follow the accent color; desktop notes can be resized from the top edge; failed saves show a toast with Retry.
- Dropped images respect the drop location on sticky notes. A delayed image response cannot insert into a different note, and out-of-order quick-note replies no longer roll back the exit sequence.

## [0.0.13] - 2026-12-08

### Image Lightbox & Floating Image Bar
- Redesigned the image lightbox bottom dock into grouped icon buttons: prev/next with an `n/N` counter, zoom out/in with min/max disabled states, fit-to-window, rotate left/right (`L` / `Shift+R` / `R`), copy, Save As (`Ctrl+S`), open in system viewer, edit sketch, and jump to note; transforms now animate smoothly and respect `prefers-reduced-motion`.
- Copy now flashes a check mark only after a confirmed success and only on the image that was copied (no stale check after navigating mid-copy or on failure).
- Converted the editor's floating image action bar to icon buttons with a segmented Small / Medium / Original size control.

### Delete Confirmations
- Added confirmation dialogs before deleting checked checklist items (shows the item count), removing a file attachment, deleting a link card, and deleting an image from the floating bar or context menu; dialogs are ignored safely if the user switches notes or the editor becomes read-only meanwhile.

### Desktop Sticky Notes
- Sticky lightbox copy now waits for a `copyImageResult` acknowledgement (with a 15 s timeout) from the host before showing success.
- Sticky notes no longer collapse when an owned system dialog (e.g. Save As) takes focus, via owner-chain window matching in `DesktopNoteForm`.

### Tests
- Added E2E coverage for the new delete confirmations, lightbox dock navigation/rotation/fit, and sticky copy acknowledgements; added a host test for sticky window ownership; E2E fixtures now read the version from `VERSION`.

## [0.0.12] - 2026-12-08

### Theme System, Morandi Palette & New App Icon
- Introduced a brand-new flat vector desktop app icon (`assets/memo-icon.svg`, `src/WebUI/assets/memo-icon.svg`) and 7-size multi-resolution Windows icon (`assets/memo.ico`, 16–256px) featuring a matte sage green squircle (`#859483`), creamy ivory note page (`#F8F5EB`) with folded corner (`#EAE4D3`) and terracotta ribbon bookmark (`#C85A3B`), and a tilted warm sand-yellow sticky note (`#E5C27D` / `#DBB66E`); synced automatically in builds and embedded in Settings About, empty states, and HTML favicons.
- Redesigned the light and dark visual theme system with four selectable **Theme Styles** — **Pure White** (`pure-white`, new default), **Soft Off-White** (`warm-paper`), **Stationery Ivory** (`stationery`), and **Sage Forest** (`sage`) — plus four Morandi **Accent Colors** (**Sage Green**, **Warm Sand**, **Terracotta**, **Slate Blue**) with live preview cards and WCAG AA contrast across light, dark, and high-contrast modes.
- Retuned text highlights, attachment semantic badges, sketch canvas inks, Settings category badges, and standalone HTML exports into a cohesive low-saturation Morandi stationery palette.

### Synchronized Desktop Sticky Notes & Native Windows Chrome
- Added default **Follow Main Theme (`auto`)** mode for Desktop Sticky Notes so note backgrounds, headers, top strips, checkboxes, drawers, and screen-edge handles automatically stay in sync with the main app's Light/Dark mode, Theme Style, and Accent Color while retaining 6 manual per-note Morandi paper overrides (Pure White, Warm Sand, Sage, Slate, Mauve, Terracotta).
- Added seamless one-time settings migration (`themeSyncVersion = 2`) for existing local stores so upgrades automatically adopt the Pure White default and synchronized sticky theme without overwriting future user choices.
- Synced native Windows surfaces with the active theme: Windows 11 DWM titlebar caption/text tinting (`MainForm`, `QuickNoteForm`), theme-aware Light/Dark `TrayMenuRenderer`, `DesktopNoteForm` edge-handle palettes, and updated `Setup` / `Uninstall` dialogs.

## [0.0.11] - 2026-12-08

### Architecture, Security & Reliability
- Refactored the monolithic C# WinForms host and WebUI scripts into focused modules (`MainForm`, `StoreRepository`, `MediaServer`, `UrlMetadataFetcher`, `AppleNotesImporter`, `QuickNoteForm`, `TrayMenuRenderer`; `rich-core`, `editor-find`, `editor-sketch`, `media-viewer`, `desktop-sticky-sync`, `attachments-view`, `app-export`, `settings-modal`) while preserving 100% backward compatibility with existing `store.json`, `.memoenc`, and update handoffs.
- Hardened desktop security and durability: strict CSP, SSRF-protected URL metadata fetching with GBK/GB18030 decoding, Zip Slip & Zip Bomb caps on Apple Notes imports, durable `Flush(true)` atomic saves, safe uninstall without recursive directory deletion, graceful shutdown handshakes (`WM_GRACEFULEXIT`), pinned & SHA-256-verified WebView2 SDK, 600k PBKDF2 + v2 AAD encryption (with legacy 120k/no-AAD decryption support), and immediate secure backup rotation on note lock.
- Added automated JS unit tests, C# host security/I/O tests, Playwright E2E regression tests, and GitHub Actions CI test gates.

### Media Viewer, Attachments & Native Clipboard
- Added a unified Image Lightbox (wheel zoom, pan, rotate, `←`/`→` gallery navigation, `Ctrl+C` copy, Save As, and broken-image fallback) across the main editor, Attachments Browser, version history, and Desktop Sticky Notes, plus a floating image action bar and keyboard shortcuts (`Space` / `Ctrl+C` / `Delete`).
- Added Windows native dual-format clipboard image copy (`PNG` stream preserving transparency + white-composited `CF_BITMAP`) supporting both plain and encrypted `.memoenc` images.
- Added in-app Attachment Quick Look supporting large-window PDF viewing, `Range 206` audio/video playback, inline audio cards, CSV/TSV table preview, formatted JSON, and line-numbered text/code preview (UTF-8 / GB18030 auto-detection, 512 KB cap, zero plaintext temp files for encrypted folders), along with semantic color badges and Save As export.

### Editor, Sticky Notes, Settings UI & Performance
- Replaced permanent 140ms sticky polling with Win32 `SetWinEventHook`, eliminated expand/collapse flicker, added `WM_DPICHANGED` scaling, WebView2 `ProcessFailed` recovery, dynamic edge tooltips, clipboard image paste, optimistic title sync, and full keyboard navigation in the sticky note switcher drawer.
- Optimized large-document typing and library scalability: 120ms coalesced typing sync, O(1) `Map` indexes, `vaultCipherCache` incremental encryption, `RichCore` selection/math fast-paths, `IntersectionObserver` batched attachment rendering, and one-click orphan media cleanup in Settings.
- Polished rich-text visuals and Settings UI: seamlessly fused multi-line `.mono` code blocks, refined blockquotes, table headers, `#tag` chips, flicker-free `Aa` format popover toggles, Apple HIG semantic gradient settings icons, grouped card elevation, and smooth switch animations.

## [0.0.10] - 2026-12-07

- Changed Desktop Sticky Notes to expand only when you actively click the edge handle (or enable Pin on Top), removing automatic expansion on desktop focus (`Win+D`) or pointer hover.
- Kept the edge handle collapsed and non-intrusive across desktop/window switches while allowing unpinned sticky cards to fold back cleanly on Collapse, `Esc`, `Alt+F4`, or focus loss.
- Redirected initial WebView2 keyboard focus to the note editor body on sticky expansion so header controls do not show an unintended focus ring.

## [0.0.9] - 2026-12-07

- Redesigned Desktop Sticky Notes with rich WYSIWYG editing (headings, bold, highlight, bullet/numbered lists, checklists, quotes, and invisible Markdown shortcuts), lossless bidirectional HTML sync with the main library, 6 light/dark/high-contrast paper themes, a multi-note switcher drawer, free desktop positioning, edge/corner resizing, and optional always-on-top pinning.
- Added smart edge-tab behavior (14x76 rounded pill with a pending-todo indicator dot) that expands on the Windows desktop, collapses when switching to other apps, previews on hover, and remembers explicit collapses.
- Added a one-click Pin to Desktop Sticky toggle in the editor toolbar and desktop badge in the note list, partial note-list row updates during sticky edits, and instant-apply Settings without a separate Save button.
- Synchronized Quick Note theme and Windows high-contrast colors with app appearance, improved dark-theme toast and tooltip contrast, and gave the tray menu item a distinct desktop sticky icon.

## [0.0.8] - 2026-12-06

- Give the Windows tray menu a light background in both app themes. Quick Note shows the active keyboard shortcut. Windows high contrast uses system colors.
- Remove the blue outline around the note body while editing in light and dark themes. Keep visible keyboard focus on controls and in high contrast.

## [0.0.7] - 2026-12-06

- Keep editor commands accessible from the More menu when resizing the window or widening the folder and note panes.
- Render the visible portion of large note lists and galleries so searches with thousands of matches remain responsive.
- Match all or any selected tags and save that combination as a Smart Folder. Global search now works from the gallery and attachment browser.
- Keep keyboard navigation and range selection in the same order as the pinned notes on screen. Improve toolbar labels, keyboard focus and contrast in light and dark themes.
- Wait for pending attachments and encrypted edits before confirming a manual save. Protected note contents are excluded from search previews and attachment or checklist filters.

## [0.0.6] - 2026-12-06

- Reorganized the folder sidebar into scrollable groups with Recently Deleted pinned at the bottom. New Folder is beside the sidebar title, and New Note is in the note list.
- Drop documents and images into the active note, including the blank space below its text. A group of files dropped together can be undone or redone in one step.
- Added Undo and Redo controls to the note editor, with separate editing history for each note.
- Reworked desktop Settings into five keyboard-accessible categories with light and dark appearance previews.
- Added password protection to note folders. Descendants, notes and their history are encrypted together, and local attachments used exclusively by protected folders are encrypted on disk.
- Added a manual update check in Settings. Installed and portable copies can download a verified GitHub release, save open notes, and restart in place.
- Recover from a damaged note store using the local backup. Changing the data folder now checks for an existing library before copying notes or attachments.

## [0.0.3] - 2026-12-05

### Added
- **Quick Note & System Tray**: Minimize-to-tray support, tray context menu, and configurable global hotkey (`Ctrl+Alt+N` / `Win+Alt+N` / `Ctrl+Shift+Space` / `Alt+Q`) to summon a floating Quick Note popup anywhere on Windows.
- **PDF Inline Preview & File Attachments**: Attach PDFs and arbitrary files via toolbar picker or drag-and-drop; PDFs support expandable inline reading right inside the note body.
- **Attachments Browser**: Dedicated sidebar view aggregating all Photos/Sketches, PDFs/Documents, and Web Links across notes with one-click jump to source note.
- **Web Link Preview Cards**: Optional rich bookmark cards with async page `<title>` and `<meta description>` fetching, convertible to/from plain links.
- **Built-in Sketch Canvas**: Interactive drawing board (Pen, Marker, Line, Arrow, Rectangle, Eraser, multi-color & stroke sizes, Undo/Redo, and re-editing saved sketches).
- **Note Version History**: Automatic per-note historical snapshots (up to 10 revisions) with side-by-side preview and one-click restore.
- **Apple Notes Multi-Format Importer**: Import single or bulk notes from Apple `privacy.apple.com` `.zip` archives, exported folders, `.rtfd` bundles, `.rtf`, `.html` (rewriting local/base64 images), and `.md` (rewriting relative image paths) while preserving folder hierarchy and timestamps.

## [0.0.2] - 2026-12-05

### Added
- **Three-Pane Apple Notes UI**: Folder/Tag sidebar, List & Gallery card views, and rich-text editor with Light/Dark theme support.
- **Rich Formatting & iOS 18–27 Features**:
  - Paragraph styles (Title, Heading, Subheading, Body, Monospaced), Blockquote, Bullet/Dash/Numbered lists, and 5 dual-tone Highlight colors.
  - Interactive circular Checklists with auto-sort checked items to bottom and batch actions.
  - Collapsible heading sections, live Math Notes (`=` expression & variable evaluation), `>>` Note/Section linking, Tables, Dividers, Image attachments, and 7 Lines & Grids paper styles.
- **Privacy & Interoperability**:
  - AES-256-GCM note locking (`PBKDF2-SHA256` wrapped vault key) keeping titles visible while encrypting bodies at rest.
  - Smart Folders, `#tag` browser, 30-day Recently Deleted trash, and Markdown (`.md`) import/export.
- **Installer & Version Management**:
  - Standalone `Setup.exe` one-click installer with customizable install directory and independent user data directory, plus standard Windows `Uninstall.exe`.
  - Unified `VERSION` management (`0.0.2`) and `scripts/bump-version.ps1`.

## [0.0.1] - 2026-12-05

### Added
- Initial lightweight WinForms plain-text memo prototype with auto-save, instant search, and local `.txt` storage.

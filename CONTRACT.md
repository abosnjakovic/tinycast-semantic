# Contract C1

Shared decisions for the note builder (`apps/`), the curated app and shortcut text (`apps/curated.toml`) and the Tinycast extension (`extension/`). Change this file only through the plan.

## Paths and names

- App notes: `~/.local/share/tinycast-semantic/apps/<bundle id>.md`. The file name is the bundle ID exactly, case kept.
- Shortcut notes: `~/.local/share/tinycast-semantic/shortcuts/<id>.md`. The ID is the UUID that `shortcuts list --show-identifiers` prints.
- Settings pane notes: `~/.local/share/tinycast-semantic/settings/<bundle id>.md`, one per `.appex` in `/System/Library/ExtensionKit/Extensions` whose extension point is `com.apple.Settings.extension.ui`.
- Command notes: `~/.local/share/tinycast-semantic/commands/<id>.md`. An extension command's ID is `extension.<extension name>.<command name>`, from the `package.json` files under `~/Library/Application Support/com.abueammar.tinycast/extensions/`. A Tinycast command's ID is `command.<slug>`, its `tinycast://command/<slug>` link. Without `/Applications/Tinycast.app`, `build.py` deletes these notes.
- Switchblade command notes: `~/.local/share/tinycast-semantic/switchblade/<id>.md`. The ID is the one `switchblade commands` prints; commands with the `deny` policy are left out.
- Vault root: `/Users/adam/Library/Mobile Documents/iCloud~md~obsidian/Documents/Obsidian`.
- qmd index `tinycast` (every qmd command passes `--index tinycast`), collections `vault`, `apps`, `shortcuts`, `settings`, `commands` and `switchblade`, HTTP on `127.0.0.1:8182`.
- Switchblade helper: `switchblade/serve.ts`, HTTP on `127.0.0.1:8183`.
- Caches: `~/.cache/tinycast-semantic/`.
- Query log: `~/.cache/tinycast-semantic/queries.jsonl`. Each opened result appends one JSON line: `{"at": "<ISO 8601>", "query": "<text>", "collections": [...], "picked": "<result ID>", "rank": <1-based>}`.
- Result IDs: `apps/<bundle id>.md`, `shortcuts/<id>.md`, `settings/<bundle id>.md`, `commands/<id>.md`, `switchblade/<id>.md` and `vault/<path relative to the vault root>`. The eval fixtures and the query log both use them.
- No step runs `qmd query`, `qmd vsearch` or `qmd bench`: they load the 1.1 GB expansion model or the 640 MB reranker. Only the embedder (`embeddinggemma-300M`) is approved.

## Note format

No frontmatter. Leave out a line that has no value. `build.py --no-phrases` leaves out the phrases line. Shortcut, pane and command notes use the same format with no Category line; the heading is the item's name.

```md
# Parsec
Remote desktop.
Category: Utilities
Search phrases: control my PC from the Mac; stream games from another computer; ...
```

Never index permission prompts (`*UsageDescription` keys): they give the reason for an access request, and some are placeholders.

## `apps/curated.toml`

```toml
[apps."com.apple.calculator"]
description = "Calculator for basic, scientific and programmer maths."
phrases = ["add up numbers", "convert hex to decimal", "...", "...", "..."]

[apps."com.anthropic.claude-code-url-handler"]
exclude = true
```

- `description` overrides every looked-up description.
- `phrases` holds exactly 5 entries. No phrase contains the app's name.
- `exclude = true` drops a helper app from the index.
- `unsure = true` marks an app whose purpose could not be confirmed; the user settles it.

Shortcuts sit under `[shortcuts."<name>"]`, keyed by the name `shortcuts list` prints, with the same keys and rules. No phrase contains the shortcut's name. Curated text is the only description source for shortcuts.

```toml
[shortcuts."Tea Timer"]
description = "Starts a timer for a cup of tea."
phrases = ["...", "...", "...", "...", "..."]
```

Panes sit under `[settings."<bundle id>"]` and commands under `[commands."<id>"]`, with the same keys and rules. A `name` key replaces the name the scan finds. A pane's name is `en.CFBundleDisplayName` from `Contents/Resources/InfoPlist.loctable`, else `CFBundleDisplayName` or `CFBundleName` from `Info.plist`. Curated text is the only description source for panes. An extension command's description is its own `description` from `package.json`, then the extension's; a curated `description` replaces both. Tinycast commands exist only as curated entries, each with a `name`.

```toml
[settings."com.apple.Displays-Settings.extension"]
description = "Screen resolution, brightness, Night Shift and arranging more than one display."
phrases = ["...", "...", "...", "...", "..."]

[commands."command.clipboard-history"]
name = "Clipboard History"
description = "..."
```

Switchblade's commands sit under `[switchblade."<id>"]`, with the same keys and rules. Curated text is their only description source.

## App description sources, first match wins

1. `curated.toml`.
2. The first paragraph of the App Store description (`https://itunes.apple.com/lookup?bundleId=<id>&country=au&entity=macSoftware`).
3. Installed Homebrew casks (`brew info --cask --installed --json=v2`, field `desc`).
4. The Homebrew cask list (`https://formulae.brew.sh/api/cask.json`), matched by app file name in `artifacts[].app`, then by token (lower-cased name, spaces to `-`, then with `-app`).

Category: `LSApplicationCategoryType` (e.g. `public.app-category.developer-tools` → `Developer Tools`), else `kMDItemAppStoreCategory` from `mdls`, else the App Store `primaryGenreName`.

App folders: `/Applications`, `/Applications/Utilities`, `/System/Applications`, `/System/Applications/Utilities`, `~/Applications`.

## Query request

`POST http://127.0.0.1:8182/query`:

```json
{"searches": [{"type": "lex", "query": "<text>"}, {"type": "vec", "query": "<text>"}],
 "collections": ["vault", "apps", "shortcuts"], "limit": 20, "rerank": false}
```

`collections` holds one or more of `vault`, `apps`, `shortcuts`, `settings` and `commands`; all five by default. The Switchblade plugin sends `switchblade` in place of `commands`. The search bar dropdown picks All, Apps, Notes, Shortcuts, Settings or Commands.

Response: `{"results": [{docid, file, title, score, context, line, snippet}]}`.

- `file` is `qmd://<collection>/<path>`, each path segment percent-encoded (`encodeQmdPath`, qmd `dist/mcp/server.js:70`).
- `snippet` starts with a `@@ … @@` header line and carries line numbers.

## Open actions

- App: `open -b <bundle id>`.
- Note: `obsidian://open?path=<percent-encoded absolute path>`.
- Shortcut: Enter runs `shortcuts run <id>` in the background. A second action runs `shortcuts view <name>`, which opens it in the Shortcuts app. No test or check runs a real shortcut; tests check the arguments only.
- Settings pane: `x-apple.systempreferences:<bundle id>`.
- Extension command: `tinycast://extensions/<extension name>/<command name>` through the extension API's `open()`, which Tinycast runs in-process.
- Tinycast command: `/usr/bin/open tinycast://command/<slug>`. The extension API's `open()` sends any other `tinycast://` link back to the launcher (Tinycast 0.19.1 `ExtensionHostBridge.swift:539-569`). Only commands that `DeepLinkConsentPolicy` opens without asking are indexed.
- Switchblade command: `switchblade open switchblade://command/<id>`, never `switchblade run`, which skips the confirmation on risky commands.

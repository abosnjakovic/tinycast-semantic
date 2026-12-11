# Contract C1

Shared decisions for the app-note builder (`apps/`), the curated app text (`apps/curated.toml`) and the Tinycast extension (`extension/`). Change this file only through the plan.

## Paths and names

- App notes: `~/.local/share/tinycast-semantic/apps/<bundle id>.md`. The file name is the bundle ID exactly, case kept.
- Vault root: `/Users/adam/Library/Mobile Documents/iCloud~md~obsidian/Documents/Obsidian`.
- qmd index `tinycast` (every qmd command passes `--index tinycast`), collections `vault` and `apps`, HTTP on `127.0.0.1:8182`.
- Caches: `~/.cache/tinycast-semantic/`.
- No step runs `qmd query`, `qmd vsearch` or `qmd bench`: they load the 1.1 GB expansion model or the 640 MB reranker. Only the embedder (`embeddinggemma-300M`) is approved.

## App note format

No frontmatter. Leave out a line that has no value. `build.py --no-phrases` leaves out the phrases line.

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

## Description sources, first match wins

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
 "collections": ["vault", "apps"], "limit": 20, "rerank": false}
```

Response: `{"results": [{docid, file, title, score, context, line, snippet}]}`.

- `file` is `qmd://<collection>/<path>`, each path segment percent-encoded (`encodeQmdPath`, qmd `dist/mcp/server.js:70`).
- `snippet` starts with a `@@ … @@` header line and carries line numbers.

## Open actions

- App: `open -b <bundle id>`.
- Note: `obsidian://open?path=<percent-encoded absolute path>`.

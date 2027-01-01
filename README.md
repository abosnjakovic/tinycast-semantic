# tinycast-semantic

Search the Obsidian vault, the installed apps, your shortcuts, System Settings panes and your launcher's commands by describing what you want. It runs in Tinycast, Raycast and [Switchblade](https://github.com/anomalyco/switchblade). The Tinycast command sends what you type to a local [qmd](https://github.com/tobi/qmd) service and lists the matching items in qmd's ranking order. Each query is a typed `lex:` and `vec:` pair with reranking off, so qmd's 300 MB embedding model is the only model that runs. `CONTRACT.md` holds the shared formats.

## Layout

- `apps/build.py` writes one note per app to `~/.local/share/tinycast-semantic/apps/<bundle id>.md`: name, description, category and search phrases. Descriptions come from `apps/curated.toml`, the App Store, then Homebrew. It also writes one note per shortcut to `~/.local/share/tinycast-semantic/shortcuts/<id>.md`, from `shortcuts list --show-identifiers`. If that command fails or lists nothing, the existing shortcut notes stay as they are. It writes one note per System Settings pane to `~/.local/share/tinycast-semantic/settings/<bundle id>.md`, and one per command to `~/.local/share/tinycast-semantic/commands/<id>.md`: each installed Tinycast extension's commands, read from their `package.json`, and Tinycast's own commands. An empty pane scan or a missing extensions folder also leaves the existing notes alone. The log names every item with no description or no phrases.
- `apps/curated.toml` holds hand-written descriptions, five search phrases per item, and exclusions. Shortcuts, panes and Tinycast's own commands get no description from anywhere else; Tinycast's commands exist only there. `unsure = true` marks a guess you still need to check.
- `bin/reindex` rebuilds the notes, then runs `qmd --index tinycast update` and `embed`.
- `extension/` is the Tinycast command (Raycast API).
- `switchblade/` is the Switchblade plugin (`plugin/`) and the helper service it needs (`serve.ts`). `build.py` writes one note per Switchblade command to `~/.local/share/tinycast-semantic/switchblade/<id>.md`, from `switchblade commands`.
- `eval/` scores retrieval against the running service.

## Index and services

The qmd index is `tinycast` (`~/.config/qmd/tinycast.yml`, `~/.cache/qmd/tinycast.sqlite`), kept apart from qmd's default index. It has six collections: `vault`, `apps`, `shortcuts`, `settings`, `commands` (Tinycast's) and `switchblade` (Switchblade's). Each launcher searches the first four and its own commands. The `vault` collection skips the wiki's index, log and tag pages, the Excalidraw plugin scripts and the Excalidraw drawings (`**/*.excalidraw.md`), whose indexed text is only element IDs. qmd has no command for `ignore`, so that list lives in the YAML.

Three launchd agents live in `~/stow/launchd/Library/LaunchAgents/`:

- `io.adimension.qmd-tinycast` serves `qmd --index tinycast mcp --http --port 8182 --host 127.0.0.1`. qmd's default `localhost` binds `::1` only. Log: `/tmp/qmd-tinycast.log`.
- `io.adimension.tinycast-reindex` runs `bin/reindex` hourly and when `/Applications` changes. Log: `/tmp/tinycast-reindex.log`. A newly installed extension joins the index at the next hourly run.
- `io.adimension.switchblade-semantic` runs `switchblade/serve.ts` on `127.0.0.1:8183`. Only the Switchblade plugin needs it. Log: `/tmp/switchblade-semantic.log`.

Restart the service with `launchctl kickstart -k gui/$(id -u)/io.adimension.qmd-tinycast`. To rebuild the index now, run `launchctl kickstart gui/$(id -u)/io.adimension.tinycast-reindex` rather than `bin/reindex`: a shell without Full Disk Access cannot read the iCloud vault.

macOS ties the vault permission to one build of Node, so it asks again after Homebrew upgrades Node. Until you answer, `qmd update` waits at `[1/6] vault` and the index goes stale. Searches keep working from the old one.

## The command

- Opening the command sends one search straight away, so the embedder is loaded before you finish typing. qmd unloads it after 5 idle minutes.
- The dropdown in the search bar picks All, Apps, Notes, Shortcuts, Settings or Commands. It asks Tinycast to keep the last choice (`storeValue`).
- The preview pane shows the matching part of the note. Show Preview or Hide Preview in the action panel turns it on and off.
- Enter on a shortcut runs `shortcuts run <id>` in the background. Open in Shortcuts shows it in the Shortcuts app.
- Enter on a pane opens it in System Settings.
- Enter on an extension command runs it in Tinycast through its `tinycast://extensions/…` link. Tinycast's own commands go through `/usr/bin/open tinycast://command/<slug>`, because an extension's `open()` sends those links back to the launcher. Only the 33 commands that Tinycast opens from a link without asking are indexed; Fix Grammar, Paste Sequentially and the others that act outside Tinycast are left out.
- Each result you open adds a line to `~/.cache/tinycast-semantic/queries.jsonl` with the query, the collections, the result's ID and its rank. A query whose pick sat low in the list, or that you searched again, is a candidate for the eval fixtures.

## The Switchblade plugin

It lists the same results as the Tinycast command, except that Switchblade's commands replace Tinycast's. Plugins cannot start programs or read files, so the plugin asks `serve.ts` to search and to open what you pick.

- ⌃1 to ⌃6 pick All, Apps, Notes, Shortcuts, Settings or Commands. The plugin keeps the last choice.
- ⌘K lists the other actions: Copy Bundle ID, Copy Path, Show in Finder, Open in Shortcuts, and Show Preview or Hide Preview.
- Enter on a command opens its `switchblade://command/<id>` link. Empty Trash, Shut Down and the other risky ones stop at a confirmation. The three commands Switchblade refuses to open from a link are not indexed.
- A shortcut closes the panel as it starts. If it fails later, the panel comes back with the reason.
- Results show a symbol for their kind, because plugins cannot show an app's own icon.

The helper answers only requests with the plugin's `X-Semantic` header, and opens only what is in the index, so a web page cannot use it to start an app.

## Install

The command needs the qmd service from [Index and services](#index-and-services) on `127.0.0.1:8182`. It opens notes under `VAULT_ROOT` in `extension/src/qmd.ts`, which points at one person's iCloud vault; to use your own, change that line in a fork and install from the fork.

### Tinycast

In Tinycast's settings, open Extensions and choose Install from GitHub. Paste `https://github.com/abosnjakovic/tinycast-semantic/tree/main/extension`, or replace `main` with a release tag such as `v0.1.0`. Tinycast downloads that folder, runs your package manager and `ray build`, and keeps only the build, so it needs Node and one of pnpm, npm, Yarn or Bun. To update, install it again: the new build replaces the old one.

### Raycast

Raycast runs an extension from outside its store in development mode:

```sh
git clone https://github.com/abosnjakovic/tinycast-semantic.git
cd tinycast-semantic/extension
npm install && npx ray develop
```

Once Semantic Search appears in Raycast, stop `ray develop` with Ctrl-C. The command stays installed. After pulling changes, run `npx ray develop` again.

Command results only work in Tinycast: the `commands` collection lists Tinycast's commands and its installed extensions, and runs them through `tinycast://` links.

### Switchblade

Load the `io.adimension.switchblade-semantic` agent, or run `node switchblade/serve.ts` (Node 24.2 or later). Then build the plugin from a Switchblade checkout and install it:

```sh
git clone https://github.com/anomalyco/switchblade.git && cd switchblade
SWITCHBLADE_CODESIGN_ID=none ./scripts/bootstrap.sh
BLOOD_WASM_LD=/path/to/wasm-ld sh scripts/build-plugin.sh ~/Repositories/tinycast-semantic/switchblade/plugin
switchblade ext install ~/Repositories/tinycast-semantic/switchblade/plugin
```

Setting `SWITCHBLADE_CODESIGN_ID` stops the bootstrap script from adding a signing certificate to your login keychain, which plugins don't need. The linker has to come from LLVM 23. `brew install lld` has one, and so does a recent Rust toolchain, at `lib/rustlib/aarch64-apple-darwin/bin/gcc-ld/wasm-ld`. Switchblade picks up a new build the next time its panel opens.

## Releases

Open the Actions tab on GitHub, pick Release and choose Run workflow, or run `gh workflow run release.yml`. With the bump left at `auto`, the commits since the last release decide the version: a `feat` makes a minor release, a breaking change (`feat!:` or a `BREAKING CHANGE:` footer) a major one, and anything else a patch. Pick patch, minor or major to override that. The workflow runs the tests and builds the extension the way Tinycast does. Then it tags the commit and publishes a release that lists the commits and the Tinycast install link for that tag. With no new commits since the last release, it stops. `bin/next_version.py` picks the version.

## Development

```sh
python3 -m unittest apps/test_build.py bin/test_next_version.py
node --test switchblade/serve.test.ts
cd extension && bun install && bun run build && bun run test
```

To try a local build in Tinycast, copy `extension/package.json`, `extension/semantic-search.js` and `extension/assets/` to `~/.config/raycast/extensions/tinycast-semantic/`, then use Import from Raycast in Tinycast's Extensions settings.

The import makes a copy in `~/Library/Application Support/com.abueammar.tinycast/extensions/tinycast-semantic/`, and Tinycast runs that copy. After each build, import the folder again or copy the same three items there; changing the first folder alone does nothing.

## Evaluation

```sh
node eval/score.ts eval/apps.json --min 0.8
node eval/score.ts eval/vault.json --min 0.7
node eval/score.ts eval/shortcuts.json --min 0.8
node eval/score.ts eval/settings.json --min 0.8
node eval/score.ts eval/commands.json --min 0.8
node eval/score.ts eval/switchblade.json --switchblade --min 0.8
```

`--switchblade` searches what the Switchblade plugin searches. It works with the other fixtures too, except `commands.json`.

Each query runs three ways (keyword only, meaning only, both), and a query hits when an expected file is in the top 5. A run passes when the combined search reaches `--min` and beats keyword-only. Queries that share a stemmed word with their target count as lexical, and are reported apart from the pass rate. The vault eval reads each note's heading through `qmd get`, so it runs from a shell without Full Disk Access. Do not run `qmd query`, `vsearch` or `bench` against this index: they load the 1.1 GB query-expansion model and the 640 MB reranker.

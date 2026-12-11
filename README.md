# tinycast-semantic

Search the Obsidian vault and the installed apps from Tinycast by describing what you want. The Tinycast command sends what you type to a local [qmd](https://github.com/tobi/qmd) service and lists the matching notes and apps in qmd's ranking order. Each query is a typed `lex:` and `vec:` pair with reranking off, so qmd's 300 MB embedding model is the only model that runs. `CONTRACT.md` holds the shared formats.

## Layout

- `apps/build.py` writes one note per app to `~/.local/share/tinycast-semantic/apps/<bundle id>.md`: name, description, category and search phrases. Descriptions come from `apps/curated.toml`, the App Store, then Homebrew.
- `apps/curated.toml` holds hand-written descriptions, five search phrases per app, and exclusions.
- `bin/reindex` rebuilds the app notes, then runs `qmd --index tinycast update` and `embed`.
- `extension/` is the Tinycast command (Raycast API).
- `eval/` scores retrieval against the running service.

## Index and services

The qmd index is `tinycast` (`~/.config/qmd/tinycast.yml`, `~/.cache/qmd/tinycast.sqlite`), kept apart from qmd's default index. Its `vault` collection skips the wiki's index, log and tag pages and the Excalidraw plugin scripts. qmd has no command for `ignore`, so that list lives in the YAML.

Two launchd agents live in `~/stow/launchd/Library/LaunchAgents/`:

- `io.adimension.qmd-tinycast` serves `qmd --index tinycast mcp --http --port 8182 --host 127.0.0.1`. qmd's default `localhost` binds `::1` only. Log: `/tmp/qmd-tinycast.log`.
- `io.adimension.tinycast-reindex` runs `bin/reindex` hourly and when `/Applications` changes. Log: `/tmp/tinycast-reindex.log`.

Restart the service with `launchctl kickstart -k gui/$(id -u)/io.adimension.qmd-tinycast`.

## Development

```sh
python3 -m unittest apps/test_build.py
cd extension && bun install && bun run build && bun run test
```

Install the command by copying `extension/package.json`, `extension/semantic-search.js` and `extension/assets/` to `~/.config/raycast/extensions/tinycast-semantic/`, then importing that folder in Tinycast.

## Evaluation

```sh
node eval/score.ts eval/apps.json --min 0.8
node eval/score.ts eval/vault.json --min 0.7
```

Each query runs three ways (keyword only, meaning only, both), and a query hits when an expected file is in the top 5. A run passes when the combined search reaches `--min` and beats keyword-only. Queries that share a stemmed word with their target count as lexical, and are reported apart from the pass rate. Do not run `qmd query`, `vsearch` or `bench` against this index: they load the 1.1 GB query-expansion model and the 640 MB reranker.

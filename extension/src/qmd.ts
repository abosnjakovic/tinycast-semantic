/**
 * Talking to the local qmd service (index `tinycast`; collections `vault`, `apps`, `shortcuts`,
 * `settings` and `commands`).
 * No Raycast or React imports: this module runs under plain node for the tests.
 */

export const QMD_URL = "http://127.0.0.1:8182/query";
export const VAULT_ROOT =
  "/Users/adam/Library/Mobile Documents/iCloud~md~obsidian/Documents/Obsidian";

// `snippet` is the first line of qmd's snippet, `preview` all of it. The command
// swaps every non-note `snippet` for the note's description (`noteDescription`).
export type Result =
  | { kind: "app"; bundleId: string; title: string; snippet: string; preview: string }
  | { kind: "note"; path: string; title: string; snippet: string; preview: string }
  | { kind: "shortcut"; id: string; title: string; snippet: string; preview: string }
  | { kind: "setting"; bundleId: string; title: string; snippet: string; preview: string }
  | { kind: "command"; id: string; title: string; snippet: string; preview: string };

/** The C1 result ID, as the eval fixtures and the query log name a result. */
export function resultId(item: Result): string {
  if (item.kind === "app") return `apps/${item.bundleId}.md`;
  if (item.kind === "shortcut") return `shortcuts/${item.id}.md`;
  if (item.kind === "setting") return `settings/${item.bundleId}.md`;
  if (item.kind === "command") return `commands/${item.id}.md`;
  return `vault/${item.path.slice(VAULT_ROOT.length + 1)}`;
}

export function settingsPaneUrl(bundleId: string): string {
  return `x-apple.systempreferences:${bundleId}`;
}

/**
 * A command's Tinycast link. `viaOpen` is true for Tinycast's own commands: the
 * extension API's `open()` sends those links back to the launcher, so they go
 * through `/usr/bin/open` (C1 open actions).
 */
export function commandLink(id: string): { url: string; viaOpen: boolean } {
  const extension = /^extension\.([^.]+)\.(.+)$/.exec(id);
  if (extension) return { url: `tinycast://extensions/${extension[1]}/${extension[2]}`, viaOpen: false };
  return { url: `tinycast://command/${id.replace(/^command\./, "")}`, viaOpen: true };
}

/**
 * Line 2 of an app or shortcut note (C1 note format), or "" when the note has no
 * description and line 2 is already its Category or Search phrases line.
 */
export function noteDescription(note: string): string {
  const line = note.split("\n")[1] ?? "";
  return /^(Category|Search phrases): /.test(line) ? "" : line.trim();
}

/** Arguments for `shortcuts`: Enter runs a shortcut by its ID, which a rename cannot break. */
export function runShortcutArgs(id: string): string[] {
  return ["run", id];
}

export const COLLECTIONS = ["vault", "apps", "shortcuts", "settings", "commands"] as const;
export type Collection = (typeof COLLECTIONS)[number];

export function buildRequest(text: string, collections: readonly string[] = COLLECTIONS) {
  return {
    searches: [
      { type: "lex", query: text },
      { type: "vec", query: text },
    ],
    collections: [...collections],
    limit: 20,
    rerank: false,
  };
}

/** qmd snippets read `12: @@ -11,4 @@ (10 before, 3 after)` then numbered body lines. */
export function snippetBody(snippet: unknown): string[] {
  return String(snippet ?? "")
    .split("\n")
    .map((line) => line.replace(/^\s*\d+: ?/, ""))
    .filter((line) => !/^@@ -\d+(,\d+)? @@/.test(line));
}

export function parseResults(json: unknown): Result[] {
  if (!json || typeof json !== "object" || !("results" in json)) return [];
  const results = json.results;
  if (!Array.isArray(results)) return [];

  const items: Result[] = [];
  for (const result of results) {
    const match = /^qmd:\/\/([^/]+)\/(.+)$/.exec(String(result?.file ?? ""));
    if (!match) continue;
    const [, collection, encoded] = match;
    const path = encoded.split("/").map(decodeURIComponent).join("/");
    const title = String(result?.title ?? "");
    const body = snippetBody(result?.snippet);
    const snippet = body.map((line) => line.trim()).find(Boolean) ?? "";
    const preview = body.join("\n").trim();

    if (collection === "apps") {
      const name = path.split("/").pop() ?? path;
      items.push({ kind: "app", bundleId: name.replace(/\.md$/, ""), title, snippet, preview });
    } else if (collection === "shortcuts") {
      items.push({ kind: "shortcut", id: path.replace(/\.md$/, ""), title, snippet, preview });
    } else if (collection === "settings") {
      items.push({ kind: "setting", bundleId: path.replace(/\.md$/, ""), title, snippet, preview });
    } else if (collection === "commands") {
      items.push({ kind: "command", id: path.replace(/\.md$/, ""), title, snippet, preview });
    } else if (collection === "vault") {
      items.push({ kind: "note", path: `${VAULT_ROOT}/${path}`, title, snippet, preview });
    }
  }
  return items;
}

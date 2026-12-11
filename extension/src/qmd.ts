/**
 * Talking to the local qmd service (index `tinycast`, collections `vault` and `apps`).
 * No Raycast or React imports: this module runs under plain node for the tests.
 */

export const QMD_URL = "http://127.0.0.1:8182/query";
export const VAULT_ROOT =
  "/Users/adam/Library/Mobile Documents/iCloud~md~obsidian/Documents/Obsidian";

export type Result =
  | { kind: "app"; bundleId: string; title: string; snippet: string }
  | { kind: "note"; path: string; title: string; snippet: string };

export function buildRequest(text: string) {
  return {
    searches: [
      { type: "lex", query: text },
      { type: "vec", query: text },
    ],
    collections: ["vault", "apps"],
    limit: 20,
    rerank: false,
  };
}

/** qmd snippets read `12: @@ -11,4 @@ (10 before, 3 after)` then numbered body lines. */
function firstSnippetLine(snippet: unknown): string {
  for (const line of String(snippet ?? "").split("\n")) {
    const text = line.replace(/^\s*\d+:\s?/, "").trim();
    if (text && !text.startsWith("@@")) return text;
  }
  return "";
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
    const snippet = firstSnippetLine(result?.snippet);

    if (collection === "apps") {
      const name = path.split("/").pop() ?? path;
      items.push({ kind: "app", bundleId: name.replace(/\.md$/, ""), title, snippet });
    } else if (collection === "vault") {
      items.push({ kind: "note", path: `${VAULT_ROOT}/${path}`, title, snippet });
    }
  }
  return items;
}

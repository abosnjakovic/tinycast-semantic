import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRequest, parseResults, VAULT_ROOT } from "./qmd.ts";

// Shaped like a real qmd response: addLineNumbers(snippet, line) over extractSnippet output.
const snippet =
  "12: @@ -11,4 @@ (10 before, 3 after)\n13: \n14: Remote desktop for games and work.\n15: Category: Utilities";

test("buildRequest matches the agreed body and searches every collection by default", () => {
  assert.deepEqual(buildRequest("quiet place to write"), {
    searches: [
      { type: "lex", query: "quiet place to write" },
      { type: "vec", query: "quiet place to write" },
    ],
    collections: ["vault", "apps", "shortcuts"],
    limit: 20,
    rerank: false,
  });
});

test("buildRequest searches only the picked collection", () => {
  assert.deepEqual(buildRequest("quiet place to write", ["apps"]).collections, ["apps"]);
});

test("parses both collections, decodes paths and drops unknown ones", () => {
  const items = parseResults({
    results: [
      { file: "qmd://apps/com.parsec.app.md", title: "Parsec", snippet },
      {
        file: "qmd://vault/Daily%20Notes/2026-01-02%20Plan%20%26%20review.md",
        title: "2026-01-02 Plan & review",
        snippet: "3: @@ -2,2 @@ (1 before, 9 after)\n4: Ship the launcher.",
      },
      { file: "qmd://scratch/other.md", title: "Other", snippet },
      { file: "not-a-qmd-uri", title: "Nope", snippet },
    ],
  });

  assert.deepEqual(items, [
    {
      kind: "app",
      bundleId: "com.parsec.app",
      title: "Parsec",
      snippet: "Remote desktop for games and work.",
      preview: "Remote desktop for games and work.\nCategory: Utilities",
    },
    {
      kind: "note",
      path: `${VAULT_ROOT}/Daily Notes/2026-01-02 Plan & review.md`,
      title: "2026-01-02 Plan & review",
      snippet: "Ship the launcher.",
      preview: "Ship the launcher.",
    },
  ]);
});

test("empty or malformed responses give no items", () => {
  assert.deepEqual(parseResults({ results: [] }), []);
  assert.deepEqual(parseResults({}), []);
  assert.deepEqual(parseResults(null), []);
});

// A real vault snippet: the body keeps its blank line, its indent and its own
// `@@` text; only the line numbers and the header go.
test("preview is the whole snippet body without line numbers or the header", () => {
  const [item] = parseResults({
    results: [
      {
        file: "qmd://vault/raw-sources/herbs-in-water-year-round.md",
        title: "Herbs",
        snippet:
          "8: @@ -7,4 @@ (6 before, 288 after)\n9: ---\n10: https://gardeningsoul.com/herbs\n11: \n12: # 12 Herbs\n13:   @@ kept @@",
      },
    ],
  });
  assert.equal(item.snippet, "---");
  assert.equal(item.preview, "---\nhttps://gardeningsoul.com/herbs\n\n# 12 Herbs\n  @@ kept @@");
});

test("snippet cleanup keeps the first meaningful line only", () => {
  const [item] = parseResults({
    results: [{ file: "qmd://apps/com.apple.calculator.md", title: "Calculator", snippet }],
  });
  assert.equal(item.snippet, "Remote desktop for games and work.");
});

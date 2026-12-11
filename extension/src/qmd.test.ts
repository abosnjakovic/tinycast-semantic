import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRequest, parseResults, VAULT_ROOT } from "./qmd.ts";

// Shaped like a real qmd response: addLineNumbers(snippet, line) over extractSnippet output.
const snippet =
  "12: @@ -11,4 @@ (10 before, 3 after)\n13: \n14: Remote desktop for games and work.\n15: Category: Utilities";

test("buildRequest matches the agreed body", () => {
  assert.deepEqual(buildRequest("quiet place to write"), {
    searches: [
      { type: "lex", query: "quiet place to write" },
      { type: "vec", query: "quiet place to write" },
    ],
    collections: ["vault", "apps"],
    limit: 20,
    rerank: false,
  });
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
    },
    {
      kind: "note",
      path: `${VAULT_ROOT}/Daily Notes/2026-01-02 Plan & review.md`,
      title: "2026-01-02 Plan & review",
      snippet: "Ship the launcher.",
    },
  ]);
});

test("empty or malformed responses give no items", () => {
  assert.deepEqual(parseResults({ results: [] }), []);
  assert.deepEqual(parseResults({}), []);
  assert.deepEqual(parseResults(null), []);
});

test("snippet cleanup keeps the first meaningful line only", () => {
  const [item] = parseResults({
    results: [{ file: "qmd://apps/com.apple.calculator.md", title: "Calculator", snippet }],
  });
  assert.equal(item.snippet, "Remote desktop for games and work.");
});

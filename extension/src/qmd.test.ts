import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildRequest,
  commandLink,
  noteDescription,
  parseResults,
  resultId,
  runShortcutArgs,
  settingsPaneUrl,
  VAULT_ROOT,
} from "./qmd.ts";

// Shaped like a real qmd response: addLineNumbers(snippet, line) over extractSnippet output.
const snippet =
  "12: @@ -11,4 @@ (10 before, 3 after)\n13: \n14: Remote desktop for games and work.\n15: Category: Utilities";

test("buildRequest matches the agreed body and searches every collection by default", () => {
  assert.deepEqual(buildRequest("quiet place to write"), {
    searches: [
      { type: "lex", query: "quiet place to write" },
      { type: "vec", query: "quiet place to write" },
    ],
    collections: ["vault", "apps", "shortcuts", "settings", "commands"],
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

// Enter must pass the note's ID to `shortcuts run` as one argument, never the name.
test("parses shortcut results and runs them by ID", () => {
  const [item] = parseResults({
    results: [
      {
        file: "qmd://shortcuts/3193AFB1-19C7-4D63-ACE5-7DFD87B8E14C.md",
        title: "Tea Timer",
        snippet: "1: @@ -1,2 @@ (0 before, 1 after)\n2: # Tea Timer\n3: Starts a timer for steeping tea.",
      },
    ],
  });
  assert.deepEqual(item, {
    kind: "shortcut",
    id: "3193AFB1-19C7-4D63-ACE5-7DFD87B8E14C",
    title: "Tea Timer",
    snippet: "# Tea Timer",
    preview: "# Tea Timer\nStarts a timer for steeping tea.",
  });
  assert.deepEqual(runShortcutArgs(item.kind === "shortcut" ? item.id : ""), [
    "run",
    "3193AFB1-19C7-4D63-ACE5-7DFD87B8E14C",
  ]);
});

// The eval fixtures and the query log hold these IDs; a drift here makes every
// eval query miss without an error.
test("resultId round-trips qmd files to C1 result IDs", () => {
  const items = parseResults({
    results: [
      { file: "qmd://apps/com.parsec.app.md", title: "Parsec", snippet },
      { file: "qmd://shortcuts/3193AFB1-19C7-4D63-ACE5-7DFD87B8E14C.md", title: "Tea Timer", snippet },
      { file: "qmd://settings/com.apple.Displays-Settings.extension.md", title: "Displays", snippet },
      { file: "qmd://commands/extension.brave-fuzzy.brave-search.md", title: "Brave Fuzzy", snippet },
      { file: "qmd://vault/Daily%20Notes/2026-01-02%20Plan%20%26%20review.md", title: "Plan", snippet },
    ],
  });
  assert.deepEqual(items.map(resultId), [
    "apps/com.parsec.app.md",
    "shortcuts/3193AFB1-19C7-4D63-ACE5-7DFD87B8E14C.md",
    "settings/com.apple.Displays-Settings.extension.md",
    "commands/extension.brave-fuzzy.brave-search.md",
    "vault/Daily Notes/2026-01-02 Plan & review.md",
  ]);
});

// A wrong link opens the wrong thing or nothing. Tinycast's own commands must go
// through /usr/bin/open: the extension API's open() only reopens the launcher for them.
test("each pane and command result builds its own link", () => {
  const [pane, extension, own] = parseResults({
    results: [
      { file: "qmd://settings/com.apple.Displays-Settings.extension.md", title: "Displays", snippet },
      { file: "qmd://commands/extension.pick-your-wallpaper.set-as-wallpaper.md", title: "Set as Wallpaper", snippet },
      { file: "qmd://commands/command.clipboard-history.md", title: "Clipboard History", snippet },
    ],
  });
  assert.equal(pane.kind === "setting" && settingsPaneUrl(pane.bundleId), "x-apple.systempreferences:com.apple.Displays-Settings.extension");
  assert.deepEqual(extension.kind === "command" && commandLink(extension.id), {
    url: "tinycast://extensions/pick-your-wallpaper/set-as-wallpaper",
    viaOpen: false,
  });
  assert.deepEqual(own.kind === "command" && commandLink(own.id), {
    url: "tinycast://command/clipboard-history",
    viaOpen: true,
  });
});

// The subtitle must never show the Category or phrases line as if it were the
// description; build.py omits the description line when it has none.
test("noteDescription reads line 2 only when it is a description", () => {
  assert.equal(
    noteDescription("# Splash\nRuns a language model locally.\nCategory: Developer Tools\nSearch phrases: a; b\n"),
    "Runs a language model locally.",
  );
  assert.equal(noteDescription("# Odd\nCategory: Utilities\nSearch phrases: a\n"), "");
  assert.equal(noteDescription("# Tea Timer\nSearch phrases: a; b\n"), "");
  assert.equal(noteDescription("# Bare\n"), "");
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

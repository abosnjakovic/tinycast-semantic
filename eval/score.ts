// Scores a fixture against the live qmd service with the extension's own request
// and parser. Each query runs three ways (lex only, vec only, both); a query hits
// when any expected file is in the top k. Usage:
//   node eval/score.ts eval/apps.json --min 0.8 [--switchblade] [--json]
// --switchblade searches the collections the Switchblade plugin does, instead of Tinycast's.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { QMD_URL, buildRequest, parseResults, resultId } from "../extension/src/qmd.ts";
import { COLLECTIONS as SWITCHBLADE_COLLECTIONS, toItems } from "../switchblade/serve.ts";

// `excluded` names why a query is known to be compromised; it is run but not scored.
type Query = { id: string; query: string; expected: string[]; k: number; excluded?: string };
type Mode = "lex" | "vec" | "hybrid";
const MODES: Mode[] = ["lex", "vec", "hybrid"];
const NOTES_DIR = join(homedir(), ".local/share/tinycast-semantic");
const switchblade = process.argv.includes("--switchblade");

// Stop words as in the check that wrote the fixtures. qmd's keyword index stems
// words (FTS5 `porter unicode61`), so words are compared by a rough stem: a plural
// `s` dropped, then the first 5 letters. It over-matches porter (process/processor),
// which only makes the rule stricter.
const STOP = new Set(
  "the and for with from that this into onto over under your you my our are was were what which who how why when where can not but all any its it's his her their them they then than too very just also out off per via one two use uses using about after before while does did done have has had will would could should a an of in on to by as at is be or if so do i me we".split(" "),
);
const stems = (s: string) =>
  new Set(
    (s.toLowerCase().match(/[a-z0-9]+/g) ?? [])
      .filter((t) => t.length >= 3 && !STOP.has(t))
      .map((t) => (t.length > 3 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t).slice(0, 5)),
  );

// A vault note's first heading, read from the index: the iCloud folder itself is
// closed to shells without Full Disk Access. `qmd get` numbers each line `N: `.
function vaultHeading(rel: string): string {
  const out = execFileSync("qmd", ["--index", "tinycast", "get", `qmd://vault/${rel}`], { encoding: "utf8" });
  for (const line of out.split("\n")) {
    const m = /^\d+: (# .*)$/.exec(line);
    if (m) return m[1];
  }
  return "";
}

// A query is lexical when it shares a stemmed content word with its target: an
// app, shortcut, pane or command note outside the phrases line (descriptions
// written after the fixtures could leak words), or a note's file name and first heading.
function lexicalOverlap(q: Query): string[] {
  const words = stems(q.query);
  const shared = new Set<string>();
  for (const e of q.expected) {
    let text: string;
    if (!e.startsWith("vault/")) {
      const note = readFileSync(join(NOTES_DIR, e), "utf8");
      text = note.split("\n").filter((l) => !l.startsWith("Search phrases:")).join(" ");
    } else {
      const rel = e.slice("vault/".length);
      text = `${basename(rel, ".md")} ${vaultHeading(rel)}`;
    }
    for (const t of stems(text)) if (words.has(t)) shared.add(t);
  }
  return [...shared];
}

async function search(text: string, mode: Mode): Promise<{ ids: string[]; ms: number }> {
  const body = buildRequest(text, switchblade ? SWITCHBLADE_COLLECTIONS : undefined);
  if (mode !== "hybrid") body.searches = body.searches.filter((s) => s.type === mode);
  const start = performance.now();
  const res = await fetch(QMD_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const ms = performance.now() - start;
  if (!res.ok) throw new Error(`qmd ${res.status}: ${await res.text()}`);
  const json = await res.json();
  const ids = switchblade ? toItems(json).map((item) => item.id) : parseResults(json).map(resultId);
  return { ids, ms };
}

const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))];

const args = process.argv.slice(2);
const fixturePath = args.find((a) => !a.startsWith("--"));
const minIdx = args.indexOf("--min");
const min = minIdx >= 0 ? Number(args[minIdx + 1]) : NaN;
if (!fixturePath || !(min >= 0 && min <= 1)) {
  console.error("usage: score.ts <fixture.json> --min <0..1> [--switchblade] [--json]");
  process.exit(2);
}
const queries: Query[] = JSON.parse(readFileSync(fixturePath, "utf8")).queries;

await search("warm up", "hybrid"); // loads the embedder so timings are warm
const rows = [];
const hybridMs: number[] = [];
for (const q of queries) {
  const hits = {} as Record<Mode, boolean>;
  let top = "";
  for (const mode of MODES) {
    const { ids, ms } = await search(q.query, mode);
    hits[mode] = ids.slice(0, q.k).some((id) => q.expected.includes(id));
    if (mode === "hybrid") {
      hybridMs.push(ms);
      top = ids[0] ?? "";
    }
  }
  rows.push({ id: q.id, lexical: lexicalOverlap(q), excluded: q.excluded ?? "", ...hits, top });
}

const scored = rows.filter((r) => r.lexical.length === 0 && !r.excluded);
const usable = rows.filter((r) => !r.excluded);
const rate = (set: typeof rows, m: Mode) => (set.length ? set.filter((r) => r[m]).length / set.length : 0);
const summary = {
  fixture: fixturePath,
  queries: rows.length,
  scored: scored.length,
  lexical: rows.filter((r) => r.lexical.length > 0).map((r) => ({ id: r.id, shared: r.lexical })),
  excluded: rows.filter((r) => r.excluded).map((r) => ({ id: r.id, reason: r.excluded })),
  // The pass rule uses only `scored`; `all` adds the lexical queries, as a user sees them.
  hit_at_k: { lex: rate(scored, "lex"), vec: rate(scored, "vec"), hybrid: rate(scored, "hybrid") },
  hit_at_k_all: { lex: rate(usable, "lex"), vec: rate(usable, "vec"), hybrid: rate(usable, "hybrid"), n: usable.length },
  hybrid_ms: { p50: Math.round(pct(hybridMs, 50)), p95: Math.round(pct(hybridMs, 95)) },
  min,
};
const pass = scored.length > 0 && summary.hit_at_k.hybrid >= min && summary.hit_at_k.hybrid > summary.hit_at_k.lex;

if (args.includes("--json")) {
  console.log(JSON.stringify({ ...summary, pass, rows }, null, 2));
} else {
  for (const r of rows) {
    const mark = (b: boolean) => (b ? "hit " : "miss");
    const note = r.excluded ? `  (excluded: ${r.excluded})` : r.lexical.length ? `  (lexical: ${r.lexical.join(", ")})` : "";
    console.log(`${r.id.padEnd(16)} lex ${mark(r.lex)}  vec ${mark(r.vec)}  hybrid ${mark(r.hybrid)}  top ${r.top}${note}`);
  }
  const f = (x: number) => x.toFixed(2);
  const all = summary.hit_at_k_all;
  console.log(`\n${scored.length} scored of ${rows.length}; hit@k lex ${f(summary.hit_at_k.lex)} vec ${f(summary.hit_at_k.vec)} hybrid ${f(summary.hit_at_k.hybrid)} (min ${min}); hybrid p50 ${summary.hybrid_ms.p50} ms p95 ${summary.hybrid_ms.p95} ms; ${pass ? "PASS" : "FAIL"}`);
  console.log(`all ${all.n} not excluded, lexical included: lex ${f(all.lex)} vec ${f(all.vec)} hybrid ${f(all.hybrid)}`);
}
process.exit(pass ? 0 : 1);

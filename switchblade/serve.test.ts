import { after, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VAULT_ROOT } from "../extension/src/qmd.ts";
import { helper, plan } from "./serve.ts";

const TEA = "3193AFB1-19C7-4D63-ACE5-7DFD87B8E14C";
const root = mkdtempSync(join(tmpdir(), "semantic-"));
const note = (id: string, text: string) => {
  mkdirSync(join(root, id, ".."), { recursive: true });
  writeFileSync(join(root, id), text);
};
note("apps/com.parsec.app.md", "# Parsec\nRemote desktop.\nSearch phrases: a; b\n");
note("settings/com.apple.Displays-Settings.extension.md", "# Displays\nScreen resolution.\n");
note(`shortcuts/${TEA}.md`, "# Tea Timer\nTimes a cup of tea.\n");
note("switchblade/empty_trash.md", "# Empty Trash\nDeletes what is in the Trash.\n");
after(() => rmSync(root, { recursive: true }));

type Call = { file: string; args: string[]; done: (error: Error | null, stdout: string, stderr: string) => void };
type Reply = { status: number; body: { error?: string; items?: unknown[] } };

async function listen(server: Server): Promise<number> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as AddressInfo).port;
}

/** A helper that starts no programs: the test takes each call from `next()` and decides how it ends. */
async function start(t: { after: (fn: () => void) => void }, qmdUrl = "http://127.0.0.1:1/query") {
  const programs = new EventEmitter();
  const calls: Call[] = [];
  const log = join(mkdtempSync(join(root, "log-")), "deep", "queries.jsonl");
  const run = (file: string, args: string[], done: Call["done"]) => {
    calls.push({ file, args, done });
    programs.emit("call");
  };
  const server = helper({ run, qmdUrl, notes: root, log });
  const port = await listen(server);
  t.after(() => server.close());
  // node:http because fetch refuses to set Host.
  async function post(path: string, headers: Record<string, string> = { "X-Semantic": "1" }): Promise<Reply> {
    const req = request({ host: "127.0.0.1", port, path, method: "POST", headers }).end();
    const [res] = await once(req, "response");
    let text = "";
    for await (const chunk of res) text += chunk;
    return { status: res.statusCode, body: JSON.parse(text) };
  }
  // Ask for the call before causing it, or the event is gone.
  async function next(): Promise<Call> {
    await once(programs, "call");
    return calls[calls.length - 1];
  }
  return { post, calls, next, log };
}

test("each kind of result opens the way the Tinycast command opens it", () => {
  const path = `${VAULT_ROOT}/Daily Notes/Plan & review.md`;
  const cases: [string, string, string, string[]][] = [
    ["apps/com.parsec.app.md", "open", "/usr/bin/open", ["-b", "com.parsec.app"]],
    ["settings/com.apple.Displays-Settings.extension.md", "open", "/usr/bin/open", ["x-apple.systempreferences:com.apple.Displays-Settings.extension"]],
    [`shortcuts/${TEA}.md`, "open", "/usr/bin/shortcuts", ["run", TEA]],
    [`shortcuts/${TEA}.md`, "view", "/usr/bin/shortcuts", ["view", "Tea Timer"]],
    ["vault/Daily Notes/Plan & review.md", "open", "/usr/bin/open", [`obsidian://open?path=${encodeURIComponent(path)}`]],
    ["vault/Daily Notes/Plan & review.md", "reveal", "/usr/bin/open", ["-R", path]],
  ];
  for (const [id, action, file, args] of cases) assert.deepEqual(plan(id, action, root), [file, args], `${action} ${id}`);
});

// `switchblade run` would empty the Trash on Enter; the link stops to ask.
test("commands go through Switchblade's links, which ask before anything destructive", () => {
  assert.deepEqual(plan("switchblade/empty_trash.md", "open", root), [
    "/opt/homebrew/bin/switchblade",
    ["open", "switchblade://command/empty_trash"],
  ]);
});

test("nothing outside the index can be opened", () => {
  for (const id of ["apps/not.indexed.md", "apps/../apps/com.parsec.app.md", "vault/../../secret.md", "vault/x/../../y.md", "commands/command.about.md", "/etc/passwd", ""]) {
    assert.equal(plan(id, "open", root), null, id);
  }
  assert.equal(plan("apps/com.parsec.app.md", "reveal", root), null);
});

// Any page open in a browser can send requests to this port.
test("a request without the private header or with another host runs nothing", async (t) => {
  const { post, calls } = await start(t);
  const path = "/open?id=apps/com.parsec.app.md";
  assert.equal((await post(path, {})).status, 403);
  assert.equal((await post(path, { "X-Semantic": "1", Host: "evil.example:8183" })).status, 403);
  assert.equal(calls.length, 0);
});

test("opening an app logs the query behind it, then answers once `open` has finished", async (t) => {
  const { post, next, log } = await start(t);
  const call = next();
  const reply = post("/open?id=apps/com.parsec.app.md&q=control%20my%20pc&in=apps&rank=3");
  (await call).done(null, "", "");
  assert.equal((await reply).status, 200);
  const { at, ...line } = JSON.parse(readFileSync(log, "utf8"));
  assert.deepEqual(line, { query: "control my pc", collections: ["apps"], picked: "apps/com.parsec.app.md", rank: 3 });
});

test("a failed open carries the program's own reason", async (t) => {
  const { post, next } = await start(t);
  const call = next();
  const reply = post("/open?id=apps/com.parsec.app.md");
  (await call).done(new Error("exit 1"), "", "Unable to find application\n");
  assert.deepEqual(await reply, { status: 500, body: { error: "Unable to find application" } });
});

// 200 closes the panel; closing it after a 202 would hide the view or the question just opened.
test("the panel closes after a background command and stays for a view or a confirmation", async (t) => {
  const { post, next } = await start(t);
  for (const [outcome, status] of [["ran", 200], ["opened", 202], ["staged", 202]] as const) {
    const call = next();
    const reply = post("/open?id=switchblade/empty_trash.md");
    (await call).done(null, JSON.stringify({ ok: true, data: { outcome } }), "");
    assert.equal((await reply).status, status, outcome);
  }
  const call = next();
  const refused = post("/open?id=switchblade/empty_trash.md");
  (await call).done(null, JSON.stringify({ ok: false, error: "disabled" }), "");
  assert.deepEqual(await refused, { status: 500, body: { error: "disabled" } });
});

test("a shortcut answers before it finishes, and a later failure is shown", async (t) => {
  const { post, next } = await start(t);
  const shortcut = next();
  assert.equal((await post(`/open?id=shortcuts/${TEA}.md`)).status, 200);
  const toast = next();
  (await shortcut).done(new Error("exit 1"), "", "No network");
  assert.deepEqual((await toast).args, ["toast", "Tea Timer failed: No network", "--reveal"]);
});

test("search asks qmd for the picked kind and lists descriptions, decoded paths and copy text", async (t) => {
  const snippet = "1: @@ -1,2 @@ (0 before, 1 after)\n2: Search phrases: a; b";
  const asked: string[][] = [];
  const qmd = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    asked.push(JSON.parse(text).collections);
    const results = [
      { file: "qmd://apps/com.parsec.app.md", title: "Parsec", snippet },
      { file: "qmd://vault/Daily%20Notes/Plan%20%26%20review.md", title: "Plan", snippet: "3: @@ -2,1 @@ (1 before, 0 after)\n4: Ship it." },
    ];
    res.end(JSON.stringify({ results }));
  });
  const port = await listen(qmd);
  t.after(() => qmd.close());
  const { post } = await start(t, `http://127.0.0.1:${port}/query`);
  assert.deepEqual((await post("/search?q=remote")).body.items, [
    { id: "apps/com.parsec.app.md", title: "Parsec", subtitle: "Remote desktop.", preview: "Search phrases: a; b", copy: "com.parsec.app" },
    { id: "vault/Daily Notes/Plan & review.md", title: "Plan", subtitle: "Ship it.", preview: "Ship it.", copy: `${VAULT_ROOT}/Daily Notes/Plan & review.md` },
  ]);
  await post("/search?q=remote&in=apps");
  assert.deepEqual(asked, [["vault", "apps", "shortcuts", "settings", "switchblade"], ["apps"]]);
  assert.equal((await post("/search?q=remote&in=nope")).status, 400);
});

test("search says so when qmd is down", async (t) => {
  const { post } = await start(t);
  assert.deepEqual(await post("/search?q=remote"), { status: 502, body: { error: "The search index (qmd) is not answering" } });
});

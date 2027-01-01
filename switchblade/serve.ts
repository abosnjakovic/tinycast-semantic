/**
 * Helper for the Switchblade plugin in `plugin/`. Switchblade plugins cannot start programs or
 * read files, so the plugin asks this for results and to open the one you pick.
 * launchd keeps it running (`io.adimension.switchblade-semantic`).
 */
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { dirname } from "node:path";
import {
  QMD_URL,
  VAULT_ROOT,
  buildRequest,
  noteDescription,
  runShortcutArgs,
  settingsPaneUrl,
  snippetBody,
} from "../extension/src/qmd.ts";

// `switchblade` stands in for the Tinycast command's `commands`, whose links only Tinycast opens.
export const COLLECTIONS = ["vault", "apps", "shortcuts", "settings", "switchblade"];

const OPEN = "/usr/bin/open";
const SHORTCUTS = "/usr/bin/shortcuts";
const SWITCHBLADE = "/opt/homebrew/bin/switchblade";
const NOTES = `${homedir()}/.local/share/tinycast-semantic`;
const LOG = `${homedir()}/.cache/tinycast-semantic/queries.jsonl`;

type Item = { id: string; title: string; subtitle: string; preview: string; copy: string };

function readNote(notes: string, id: string): string {
  try {
    return readFileSync(`${notes}/${id}`, "utf8");
  } catch {
    return "";
  }
}

/** qmd's reply as the plugin lists it. `id` is the C1 result ID; `copy` is what Copy puts on the clipboard. */
export function toItems(json: unknown, notes = NOTES): Item[] {
  if (!json || typeof json !== "object" || !("results" in json) || !Array.isArray(json.results)) return [];
  return json.results.flatMap((result: { file?: unknown; title?: unknown; snippet?: unknown }) => {
    const match = /^qmd:\/\/([^/]+)\/(.+)$/.exec(String(result.file ?? ""));
    if (!match) return [];
    const [, collection, encoded] = match;
    const path = encoded.split("/").map(decodeURIComponent).join("/");
    const id = `${collection}/${path}`;
    const body = snippetBody(result.snippet);
    // The vault is closed to processes without Full Disk Access, so a note keeps qmd's own line.
    const description = collection === "vault" ? "" : noteDescription(readNote(notes, id));
    return [
      {
        id,
        title: String(result.title ?? ""),
        subtitle: description || (body.map((line) => line.trim()).find(Boolean) ?? ""),
        preview: body.join("\n").trim(),
        copy: collection === "vault" ? `${VAULT_ROOT}/${path}` : collection === "apps" ? path.replace(/\.md$/, "") : "",
      },
    ];
  });
}

/** The program and arguments for an action on a result, or null for anything that is not in the index. */
export function plan(id: string, action: string, notes = NOTES): [string, string[]] | null {
  const note = /^vault\/(.+\.md)$/.exec(id);
  if (note) {
    if (note[1].split("/").includes("..")) return null;
    const path = `${VAULT_ROOT}/${note[1]}`;
    if (action === "open") return [OPEN, [`obsidian://open?path=${encodeURIComponent(path)}`]];
    return action === "reveal" ? [OPEN, ["-R", path]] : null;
  }
  const item = /^(apps|shortcuts|settings|switchblade)\/([A-Za-z0-9._-]+)\.md$/.exec(id);
  if (!item || !existsSync(`${notes}/${id}`)) return null;
  const [, collection, name] = item;
  if (action === "view" && collection === "shortcuts") return [SHORTCUTS, ["view", noteTitle(notes, id)]];
  if (action !== "open") return null;
  if (collection === "apps") return [OPEN, ["-b", name]];
  if (collection === "settings") return [OPEN, [settingsPaneUrl(name)]];
  if (collection === "shortcuts") return [SHORTCUTS, runShortcutArgs(name)];
  // A link, not `switchblade run`: links stop at a confirmation for Empty Trash, Shut Down and the like.
  return [SWITCHBLADE, ["open", `switchblade://command/${name}`]];
}

function noteTitle(notes: string, id: string): string {
  return readNote(notes, id).split("\n")[0].replace(/^# /, "");
}

type Run = (file: string, args: string[], done: (error: Error | null, stdout: string, stderr: string) => void) => unknown;

export function helper({ run = execFile as Run, qmdUrl = QMD_URL, notes = NOTES, log = LOG } = {}) {
  const server = createServer(async (req, res) => {
    const send = (code: number, body: object = {}) => {
      // Refusals are logged too. The query text is left out: launchd keeps this log in /tmp.
      const [path, query] = req.url!.split("?");
      console.log(new Date().toISOString(), req.method, path, JSON.stringify(new URLSearchParams(query).get("in") ?? ""), code);
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    // Any web page can reach this port. Checking Host stops DNS rebinding, and the custom header
    // makes a browser ask permission first, which this never grants.
    const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    if (req.method !== "POST" || req.headers.host !== host || req.headers["x-semantic"] !== "1") {
      return send(403, { error: "forbidden" });
    }
    const url = new URL(req.url!, `http://${host}`);
    const param = (name: string) => url.searchParams.get(name) ?? "";
    const collections = param("in") ? [param("in")] : COLLECTIONS;
    if (!COLLECTIONS.includes(collections[0])) return send(400, { error: `no collection ${param("in")}` });

    if (url.pathname === "/search") {
      try {
        const reply = await fetch(qmdUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(buildRequest(param("q"), collections)),
        });
        if (!reply.ok) throw new Error(`HTTP ${reply.status}`);
        return send(200, { items: toItems(await reply.json(), notes) });
      } catch (error) {
        console.error("search:", error);
        return send(502, { error: "The search index (qmd) is not answering" });
      }
    }

    if (url.pathname !== "/open") return send(404, { error: "no route" });
    const id = param("id");
    const action = param("action") || "open";
    const command = plan(id, action, notes);
    if (!command) return send(404, { error: `Not in the index: ${id}` });

    // The C1 query log: one JSON line per opened result, to grow the eval from real misses.
    if (action !== "reveal") {
      const line = { at: new Date().toISOString(), query: param("q"), collections, picked: id, rank: Number(param("rank")) };
      try {
        mkdirSync(dirname(log), { recursive: true });
        appendFileSync(log, `${JSON.stringify(line)}\n`);
      } catch (error) {
        console.error("query log:", error);
      }
    }

    // A shortcut can run for minutes, so the panel closes at once and only a failure speaks up.
    const isShortcut = command[0] === SHORTCUTS;
    if (isShortcut) send(200);
    run(...command, (error, stdout, stderr) => {
      const reason = error && (stderr.trim() || error.message);
      if (isShortcut) {
        if (error) run(SWITCHBLADE, ["toast", `${noteTitle(notes, id)} failed: ${reason}`, "--reveal"], () => {});
        return;
      }
      if (error) return send(500, { error: reason });
      if (command[0] !== SWITCHBLADE) return send(200);
      const reply: { ok: boolean; error?: string; data?: { outcome: string } } = JSON.parse(stdout);
      if (!reply.ok) return send(500, { error: reply.error });
      // 202 keeps the panel: the link opened one of Switchblade's own views, or a confirmation.
      send(reply.data?.outcome === "ran" ? 200 : 202);
    });
  });
  return server;
}

if (import.meta.main) helper().listen(8183, "127.0.0.1", () => console.log("listening on 127.0.0.1:8183"));

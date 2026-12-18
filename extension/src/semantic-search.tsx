import { useEffect, useRef, useState } from "react";
import { Action, ActionPanel, Icon, List, Toast, getApplications, open, showToast } from "@raycast/api";
import { execFile } from "child_process";
import { readFileSync } from "fs";
import { appendFile, mkdir } from "fs/promises";
import { homedir } from "os";
import { join } from "path";
import {
  COLLECTIONS,
  QMD_URL,
  buildRequest,
  commandLink,
  noteDescription,
  parseResults,
  resultId,
  runShortcutArgs,
  settingsPaneUrl,
  type Collection,
  type Result,
} from "./qmd.ts";

// The search bar dropdown: value -> collections searched.
const FILTERS: Record<string, readonly Collection[]> = {
  all: COLLECTIONS,
  apps: ["apps"],
  vault: ["vault"],
  shortcuts: ["shortcuts"],
  settings: ["settings"],
  commands: ["commands"],
};

const SYSTEM_SETTINGS_APP = "/System/Applications/System Settings.app";
const TINYCAST_APP = "/Applications/Tinycast.app";

const CACHE_DIR = join(homedir(), ".cache/tinycast-semantic");
// App, shortcut, pane and command notes; their resultId paths are relative to this.
const NOTES_ROOT = join(homedir(), ".local/share/tinycast-semantic");

// qmd's snippet is the lines round the best match, so for an app or a shortcut it
// is often the heading or the search phrases. Their notes are small local files:
// read the description instead.
function withDescription(item: Result): Result {
  if (item.kind === "note") return item;
  try {
    const description = noteDescription(readFileSync(join(NOTES_ROOT, resultId(item)), "utf8"));
    return description ? { ...item, snippet: description } : item;
  } catch {
    return item;
  }
}

// The query and collections behind the results on screen.
type Shown = { query: string; collections: readonly Collection[] };

// The C1 query log: one JSON line per opened result, to grow the eval from real misses.
function logOpen(shown: Shown, item: Result, rank: number) {
  const line = JSON.stringify({ at: new Date().toISOString(), ...shown, picked: resultId(item), rank });
  mkdir(CACHE_DIR, { recursive: true })
    .then(() => appendFile(join(CACHE_DIR, "queries.jsonl"), `${line}\n`))
    .catch(() => {});
}

function post(text: string, collections?: readonly Collection[]) {
  return fetch(QMD_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(buildRequest(text, collections)),
  });
}

export default function Command() {
  const [items, setItems] = useState<Result[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isDown, setIsDown] = useState(false);
  // Only the newest query may write state: a slow earlier reply must not win.
  const latest = useRef(0);
  const [appPaths, setAppPaths] = useState(new Map<string, string>());
  const [showPreview, setShowPreview] = useState(true);
  const [filter, setFilter] = useState("all");
  const query = useRef("");
  const shown = useRef<Shown>({ query: "", collections: COLLECTIONS });

  // On open: reload the embedder, which qmd unloads after 5 idle minutes, while the
  // user types; and map bundle IDs to app paths for the icons.
  useEffect(() => {
    post("warm up").catch(() => {});
    getApplications()
      .then((apps) => setAppPaths(new Map(apps.flatMap((a) => (a.bundleId ? [[a.bundleId, a.path]] : [])))))
      .catch(() => {});
  }, []);

  async function search(text: string, picked = filter) {
    query.current = text;
    const seq = ++latest.current;
    if (text.trim().length < 3) {
      setItems([]);
      setIsDown(false);
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    try {
      const response = await post(text, FILTERS[picked]);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const json = await response.json();
      if (seq !== latest.current) return;
      setItems(parseResults(json).map(withDescription));
      shown.current = { query: text, collections: FILTERS[picked] ?? COLLECTIONS };
      setIsDown(false);
    } catch {
      if (seq !== latest.current) return;
      setItems([]);
      setIsDown(true);
    } finally {
      if (seq === latest.current) setIsLoading(false);
    }
  }

  const togglePreview = (
    <Action
      title={showPreview ? "Hide Preview" : "Show Preview"}
      icon={Icon.Sidebar}
      onAction={() => setShowPreview((shown) => !shown)}
    />
  );

  return (
    <List
      isLoading={isLoading}
      isShowingDetail={showPreview}
      throttle
      onSearchTextChange={(text) => search(text)}
      searchBarPlaceholder="Describe what you are after"
      searchBarAccessory={
        <List.Dropdown
          tooltip="Search in"
          storeValue
          onChange={(value) => {
            setFilter(value);
            search(query.current, value);
          }}
        >
          <List.Dropdown.Item title="All" value="all" />
          <List.Dropdown.Item title="Apps" value="apps" />
          <List.Dropdown.Item title="Notes" value="vault" />
          <List.Dropdown.Item title="Shortcuts" value="shortcuts" />
          <List.Dropdown.Item title="Settings" value="settings" />
          <List.Dropdown.Item title="Commands" value="commands" />
        </List.Dropdown>
      }
    >
      {isDown && (
        <List.EmptyView
          icon={Icon.Plug}
          title="qmd is not running on 127.0.0.1:8182"
          description="launchctl kickstart -k gui/$(id -u)/io.adimension.qmd-tinycast"
        />
      )}
      {/* One list in qmd's ranking, the order eval/score.ts measures; the icon and
          accessory mark the kind. */}
      {!isDown &&
        items.map((item, i) =>
          item.kind === "app" ? (
            <List.Item
              key={`app:${item.bundleId}`}
              icon={appPaths.has(item.bundleId) ? { fileIcon: appPaths.get(item.bundleId)! } : Icon.AppWindow}
              title={item.title}
              subtitle={item.snippet}
              detail={<List.Item.Detail markdown={item.preview} />}
              accessories={[{ text: "App" }]}
              actions={
                <ActionPanel>
                  <Action
                    title="Open App"
                    icon={Icon.AppWindow}
                    onAction={() => {
                      logOpen(shown.current, item, i + 1);
                      execFile("open", ["-b", item.bundleId], (error) => {
                        if (error) {
                          showToast({
                            style: Toast.Style.Failure,
                            title: "Could not open app",
                            message: item.bundleId,
                          });
                        }
                      });
                    }}
                  />
                  <Action.CopyToClipboard title="Copy Bundle ID" content={item.bundleId} />
                  {togglePreview}
                </ActionPanel>
              }
            />
          ) : item.kind === "shortcut" ? (
            <List.Item
              key={`shortcut:${item.id}`}
              icon={Icon.Bolt}
              title={item.title}
              subtitle={item.snippet}
              detail={<List.Item.Detail markdown={item.preview} />}
              accessories={[{ text: "Shortcut" }]}
              actions={
                <ActionPanel>
                  {/* Runs in the background, so Tinycast stays in front. */}
                  <Action
                    title="Run Shortcut"
                    icon={Icon.Play}
                    onAction={() => {
                      logOpen(shown.current, item, i + 1);
                      // The toast carries `shortcuts`' own reason, so a failure is not read as a bug here.
                      execFile("shortcuts", runShortcutArgs(item.id), (error, _stdout, stderr) =>
                        showToast(
                          error
                            ? { style: Toast.Style.Failure, title: `${item.title} failed`, message: stderr.trim() || error.message }
                            : { style: Toast.Style.Success, title: "Ran shortcut", message: item.title },
                        ),
                      );
                    }}
                  />
                  <Action
                    title="Open in Shortcuts"
                    icon={Icon.Bolt}
                    onAction={() => {
                      logOpen(shown.current, item, i + 1);
                      execFile("shortcuts", ["view", item.title], (error) => {
                        if (error) {
                          showToast({ style: Toast.Style.Failure, title: "Could not open shortcut", message: item.title });
                        }
                      });
                    }}
                  />
                  {togglePreview}
                </ActionPanel>
              }
            />
          ) : item.kind === "setting" ? (
            <List.Item
              key={`setting:${item.bundleId}`}
              icon={{ fileIcon: SYSTEM_SETTINGS_APP }}
              title={item.title}
              subtitle={item.snippet}
              detail={<List.Item.Detail markdown={item.preview} />}
              accessories={[{ text: "Setting" }]}
              actions={
                <ActionPanel>
                  <Action
                    title="Open Settings Pane"
                    icon={Icon.Gear}
                    onAction={() => {
                      logOpen(shown.current, item, i + 1);
                      open(settingsPaneUrl(item.bundleId)).catch(() =>
                        showToast({ style: Toast.Style.Failure, title: "Could not open pane", message: item.title }),
                      );
                    }}
                  />
                  {togglePreview}
                </ActionPanel>
              }
            />
          ) : item.kind === "command" ? (
            <List.Item
              key={`command:${item.id}`}
              icon={{ fileIcon: TINYCAST_APP }}
              title={item.title}
              subtitle={item.snippet}
              detail={<List.Item.Detail markdown={item.preview} />}
              accessories={[{ text: "Command" }]}
              actions={
                <ActionPanel>
                  <Action
                    title="Run Command"
                    icon={Icon.Play}
                    onAction={() => {
                      logOpen(shown.current, item, i + 1);
                      const { url, viaOpen } = commandLink(item.id);
                      const failed = () =>
                        showToast({ style: Toast.Style.Failure, title: "Could not run command", message: item.title });
                      if (viaOpen) execFile("/usr/bin/open", [url], (error) => error && failed());
                      else open(url).catch(failed);
                    }}
                  />
                  {togglePreview}
                </ActionPanel>
              }
            />
          ) : (
            <List.Item
              key={`note:${item.path}`}
              icon={Icon.Document}
              title={item.title}
              subtitle={item.snippet}
              detail={<List.Item.Detail markdown={item.preview} />}
              accessories={[{ text: "Note" }]}
              actions={
                <ActionPanel>
                  <Action
                    title="Open in Obsidian"
                    icon={Icon.Document}
                    onAction={() => {
                      logOpen(shown.current, item, i + 1);
                      open(`obsidian://open?path=${encodeURIComponent(item.path)}`);
                    }}
                  />
                  <Action.ShowInFinder path={item.path} />
                  <Action.CopyToClipboard title="Copy Path" content={item.path} />
                  {togglePreview}
                </ActionPanel>
              }
            />
          ),
        )}
    </List>
  );
}

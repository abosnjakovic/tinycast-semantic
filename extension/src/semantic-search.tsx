import { useRef, useState } from "react";
import { Action, ActionPanel, Icon, List, Toast, open, showToast } from "@raycast/api";
import { execFile } from "child_process";
import { QMD_URL, buildRequest, parseResults, type Result } from "./qmd.ts";

export default function Command() {
  const [items, setItems] = useState<Result[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isDown, setIsDown] = useState(false);
  // Only the newest query may write state: a slow earlier reply must not win.
  const latest = useRef(0);

  async function search(text: string) {
    const seq = ++latest.current;
    if (text.trim().length < 3) {
      setItems([]);
      setIsDown(false);
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    try {
      const response = await fetch(QMD_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildRequest(text)),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const json = await response.json();
      if (seq !== latest.current) return;
      setItems(parseResults(json));
      setIsDown(false);
    } catch {
      if (seq !== latest.current) return;
      setItems([]);
      setIsDown(true);
    } finally {
      if (seq === latest.current) setIsLoading(false);
    }
  }

  const apps = items.filter((item) => item.kind === "app");
  const notes = items.filter((item) => item.kind === "note");

  return (
    <List
      isLoading={isLoading}
      throttle
      onSearchTextChange={search}
      searchBarPlaceholder="Describe what you are after"
    >
      {isDown && (
        <List.EmptyView
          icon={Icon.Plug}
          title="qmd is not running on 127.0.0.1:8182"
          description="launchctl kickstart -k gui/$(id -u)/io.adimension.qmd-tinycast"
        />
      )}
      {!isDown && apps.length > 0 && (
        <List.Section title="Apps">
          {apps.map((app) => (
            <List.Item
              key={`app:${app.bundleId}`}
              icon={Icon.AppWindow}
              title={app.title}
              subtitle={app.snippet}
              actions={
                <ActionPanel>
                  <Action
                    title="Open App"
                    icon={Icon.AppWindow}
                    onAction={() =>
                      execFile("open", ["-b", app.bundleId], (error) => {
                        if (error) {
                          showToast({
                            style: Toast.Style.Failure,
                            title: "Could not open app",
                            message: app.bundleId,
                          });
                        }
                      })
                    }
                  />
                  <Action.CopyToClipboard title="Copy Bundle ID" content={app.bundleId} />
                </ActionPanel>
              }
            />
          ))}
        </List.Section>
      )}
      {!isDown && notes.length > 0 && (
        <List.Section title="Notes">
          {notes.map((note) => (
            <List.Item
              key={`note:${note.path}`}
              icon={Icon.Document}
              title={note.title}
              subtitle={note.snippet}
              actions={
                <ActionPanel>
                  <Action
                    title="Open in Obsidian"
                    icon={Icon.Document}
                    onAction={() => open(`obsidian://open?path=${encodeURIComponent(note.path)}`)}
                  />
                  <Action.ShowInFinder path={note.path} />
                  <Action.CopyToClipboard title="Copy Path" content={note.path} />
                </ActionPanel>
              }
            />
          ))}
        </List.Section>
      )}
    </List>
  );
}

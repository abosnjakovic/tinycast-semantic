import { useEffect, useRef, useState } from "react";
import { Action, ActionPanel, Icon, List, Toast, getApplications, open, showToast } from "@raycast/api";
import { execFile } from "child_process";
import { QMD_URL, buildRequest, parseResults, type Result } from "./qmd.ts";

function post(text: string) {
  return fetch(QMD_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(buildRequest(text)),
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

  // On open: reload the embedder, which qmd unloads after 5 idle minutes, while the
  // user types; and map bundle IDs to app paths for the icons.
  useEffect(() => {
    post("warm up").catch(() => {});
    getApplications()
      .then((apps) => setAppPaths(new Map(apps.flatMap((a) => (a.bundleId ? [[a.bundleId, a.path]] : [])))))
      .catch(() => {});
  }, []);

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
      const response = await post(text);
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
      {/* One list in qmd's ranking, the order eval/score.ts measures; the icon and
          accessory mark the kind. */}
      {!isDown &&
        items.map((item) =>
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
                    onAction={() =>
                      execFile("open", ["-b", item.bundleId], (error) => {
                        if (error) {
                          showToast({
                            style: Toast.Style.Failure,
                            title: "Could not open app",
                            message: item.bundleId,
                          });
                        }
                      })
                    }
                  />
                  <Action.CopyToClipboard title="Copy Bundle ID" content={item.bundleId} />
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
                    onAction={() => open(`obsidian://open?path=${encodeURIComponent(item.path)}`)}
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

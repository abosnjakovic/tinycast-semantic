/** node extension/src/smoke.ts "<query>" — prints the top 5 results from the live qmd service. */
import { QMD_URL, buildRequest, parseResults } from "./qmd.ts";

const query = process.argv[2];
if (!query) {
  console.error('usage: node src/smoke.ts "<query>"');
  process.exit(1);
}

try {
  const response = await fetch(QMD_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(buildRequest(query)),
  });
  if (!response.ok) {
    console.error(`qmd returned HTTP ${response.status}`);
    process.exit(1);
  }
  for (const item of parseResults(await response.json()).slice(0, 5)) {
    console.log(`${item.kind}\t${item.title}`);
  }
} catch (error) {
  console.error(`could not reach qmd at ${QMD_URL}: ${(error as Error).message}`);
  process.exit(1);
}

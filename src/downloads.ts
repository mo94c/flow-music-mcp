import { constants, lstatSync } from "node:fs";
import { copyFile } from "node:fs/promises";
import type { Page } from "playwright-core";
import { requireFlowPage } from "./chrome.js";
import type { AudioFormat } from "./driver.js";
import { saveDownload } from "./files.js";

// In an attached profile Chrome chooses the destination. Subscribe to the
// native completion event for this Flow frame without redirecting downloads.
export async function exportInChrome(
  page: Page, activate: () => Promise<void>, target: string, format: AudioFormat,
): Promise<string> {
  const context = page.context();
  const browser = context.browser();
  if (!browser) throw new Error("The connected Chrome session ended.");
  const session = await context.newCDPSession(page);
  const frame = await session.send("Page.getFrameTree").then(x => x.frameTree.frame.id)
    .finally(() => session.detach().catch(() => {}));
  const events = await browser.newBrowserCDPSession();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await events.send("Browser.setDownloadBehavior", { behavior: "default", eventsEnabled: true });
    let guid: string | undefined;
    const complete = new Promise<string>((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error("No completed download reported. Check Chrome downloads before trying again.")), 90000);
      events.on("Browser.downloadWillBegin", event => {
        if (event.frameId === frame && !guid) guid = event.guid;
      });
      events.on("Browser.downloadProgress", event => {
        if (!guid || event.guid !== guid || event.state === "inProgress") return;
        if (event.state !== "completed" || !event.filePath) {
          reject(new Error("Chrome did not return a completed file path. Check Chrome downloads."));
          return;
        }
        resolve(event.filePath);
      });
    });
    requireFlowPage(page);
    const [path] = await Promise.all([complete, activate()]);
    if (!lstatSync(path).isFile()) throw new Error("Unexpected Chrome download path.");
    return await saveDownload({
      saveAs: dest => copyFile(path, dest, constants.COPYFILE_EXCL),
    }, target, format);
  } finally {
    clearTimeout(timeout);
    await events.detach().catch(() => {});
  }
}

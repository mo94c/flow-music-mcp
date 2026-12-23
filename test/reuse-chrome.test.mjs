import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright-core";

const root = mkdtempSync(join(tmpdir(), "flow-attach-"));
process.env.HOME = process.env.USERPROFILE = root;
process.env.FLOW_MUSIC_OUTPUT_DIR = join(root, "songs");
test.after(() => rmSync(root, { force: true, recursive: true }));
const { DOWNLOAD_DIR, FLOW_MUSIC_URL, closeBrowser, connectExistingChrome, getMusicPage,
  prepareTab, selectFlowTab, takePreparedTab } = await import("../dist/chrome.js");
const { newSessionFast } = await import("../dist/driver.js");
const { projectDir, saveDownload } = await import("../dist/files.js");

function tab(url, focus = false) {
  return { url: () => url, isClosed: () => false, evaluate: async () => focus,
    goto: async next => { url = next; } };
}

test("a refusal ends the connection attempt without trying to launch a browser", async () => {
  const calls = [];
  const transport = {
    connectOverCDP: async (...args) => { calls.push(args); throw Error("denied"); },
    launch: () => calls.push("launch"),
    launchPersistentContext: () => calls.push("profile"),
  };
  await assert.rejects(connectExistingChrome(transport), /No browser was started/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "chrome");
  assert.equal(calls[0][1].noDefaults, true);
});

test("only select a live Flow tab, with explicit focus for multiple candidates", async () => {
  const other = tab("https://www.flowmusic.app.example.org/session", true);
  const a = tab(FLOW_MUSIC_URL), b = tab(FLOW_MUSIC_URL, true);
  await assert.rejects(selectFlowTab([other, { ...a, isClosed: () => true }]), /No new window/);
  assert.equal(await selectFlowTab([other, a]), a);
  assert.equal(await selectFlowTab([a, b]), b);
  await assert.rejects(selectFlowTab([a, tab(FLOW_MUSIC_URL)]), /Focus/);
});

test("a missing tab needs opt-in, then the same connection and tab are reused", async t => {
  const pages = [tab("https://example.org/")];
  const context = { pages: () => pages, newPage: async () => {
    const page = tab("about:blank");
    pages.push(page);
    return page;
  } };
  const attached = Object.assign(new EventEmitter(), {
    contexts: () => [context], close: async () => attached.emit("disconnected"),
  });
  const connect = t.mock.method(chromium, "connectOverCDP", async () => attached);
  t.after(() => closeBrowser());
  await assert.rejects(getMusicPage(), /No new window/);
  assert.equal(pages.length, 1);
  const flow = await getMusicPage(true);
  assert.equal(flow.url(), FLOW_MUSIC_URL);
  prepareTab(flow);
  assert.equal(await getMusicPage(true), flow);
  assert.equal(takePreparedTab(flow), true);
  assert.equal(takePreparedTab(flow), false);
  assert.equal(connect.mock.callCount(), 1);
  assert.equal(pages.length, 2);
  pages.pop();
  await assert.rejects(getMusicPage(), /No new window/);
  assert.equal(pages.length, 1);
});

test("a side chat is opened directly and a draft is never overwritten", async () => {
  const page = tab(FLOW_MUSIC_URL);
  let draft = "";
  const visible = { waitFor: async () => {}, isVisible: async () => true, count: async () => 0,
    inputValue: async () => draft };
  page.getByRole = page.locator = () => visible;
  assert.equal((await newSessionFast(page)).url, FLOW_MUSIC_URL + "?side=1");
  draft = "unsent text";
  await assert.rejects(newSessionFast(page), /empty Flow side chat/);
});

test("copy the single download event through staging without deleting Chrome's copy", async () => {
  const dir = projectDir("recordings");
  mkdirSync(dir, { recursive: true });
  const audio = Buffer.from("RIFF1234WAVEdata");
  const download = { saveAs: async path => writeFileSync(path, audio), delete: () => assert.fail() };
  const saved = await saveDownload(download, join(dir, "one"), "wav");
  assert.deepEqual(readFileSync(saved), audio);
  await assert.rejects(saveDownload(download, join(dir, "two"), "mp3"), /unexpected/);
  assert.deepEqual(readdirSync(DOWNLOAD_DIR), []);
});

test("Chrome exports only the file from the requested tab and preserves the original", async () => {
  const { exportInChrome } = await import("../dist/downloads.js");
  const dir = projectDir("exports");
  mkdirSync(dir, { recursive: true });
  const audio = Buffer.from("RIFF1234WAVEdata");
  const source = join(root, "export.wav");
  writeFileSync(source, audio);
  let detached = 0;
  const detach = async () => { detached++; };
  const events = Object.assign(new EventEmitter(), { detach, send: async (method, opts) => {
    assert.equal(method, "Browser.setDownloadBehavior");
    assert.deepEqual(opts, { behavior: "default", eventsEnabled: true });
  } });
  const page = tab(FLOW_MUSIC_URL);
  page.context = () => ({
    browser: () => ({ newBrowserCDPSession: async () => events }),
    newCDPSession: async () => ({ detach, send: async () => ({ frameTree: { frame: { id: "flow" } } }) }),
  });
  const saved = await exportInChrome(page, async () => {
    events.emit("Browser.downloadWillBegin", { frameId: "unrelated", guid: "other-file" });
    events.emit("Browser.downloadWillBegin", { frameId: "flow", guid: "song" });
    events.emit("Browser.downloadProgress", { guid: "other-file", state: "completed", filePath: "unrelated" });
    events.emit("Browser.downloadProgress", { guid: "song", state: "completed", filePath: source });
  }, join(dir, "title"), "wav");
  assert.deepEqual(readFileSync(source), audio);
  assert.deepEqual(readFileSync(saved), audio);
  assert.equal(detached, 2);
});

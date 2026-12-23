import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";

// Isolate even the profile and folder constants before importing application code.
const originalEnv = { ...process.env };
const root = mkdtempSync(join(tmpdir(), "flow-local-"));
test.after(() => rmSync(root, { force: true, recursive: true }));
process.env.HOME = process.env.USERPROFILE = root;
process.env.FLOW_MUSIC_OUTPUT_DIR = join(root, "music");
process.env.FLOW_PROFILE_DIR = process.env.FLOW_MUSIC_PROFILE_DIR = join(root, "unrelated");
const { PROFILE_DIR, DOWNLOAD_DIR, requireFlowPage } = await import("../dist/chrome.js");
const { projectDir, saveTrack } = await import("../dist/files.js");
const { FlowMusicManager } = await import("../dist/queue.js");
const { parseTrack } = await import("../dist/inputs.js");
const { confirmInClient } = await import("../dist/approval.js");

test("profile ignores shared settings and submissions require the Flow origin", () => {
  assert.equal(PROFILE_DIR, join(root, ".flow-music-local", "chrome-profile"));
  assert.throws(() => requireFlowPage({ url: () => "https://www.flowmusic.app.example.org/session" }));
  requireFlowPage({ url: () => "https://www.flowmusic.app/session" });
});

test("output stays under a real project folder and preserves prior files", async () => {
  const dir = projectDir("A waltz");
  assert.equal(dir, join(root, "music", "A_waltz"));
  for (const project of [".", "..", "  ", "NUL", "con.txt"]) assert.throws(() => projectDir(project));
  mkdirSync(dir, { recursive: true });
  symlinkSync(dir, join(root, "music", "link"), "junction");
  assert.throws(() => projectDir("link"));
  mkdirSync(DOWNLOAD_DIR, { recursive: true });
  const unrelated = join(root, "Downloads", "other.wav");
  mkdirSync(join(root, "Downloads"));
  const file = join(DOWNLOAD_DIR, "received");
  const target = join(dir, "one");
  const data = Buffer.from("RIFF0000WAVEdata");
  writeFileSync(unrelated, data);
  writeFileSync(file, data);
  await assert.rejects(saveTrack(unrelated, target, "wav"), /private/);
  await assert.rejects(saveTrack(file, target, "mp3"), /unexpected/);
  await assert.rejects(saveTrack(file, join(root, "one"), "wav"), /project/);
  writeFileSync(target + ".wav", "previous");
  assert.equal(await saveTrack(file, target, "wav"), target + "-1.wav");
  assert.equal(readFileSync(target + ".wav", "utf8"), "previous");
  assert.deepEqual(readFileSync(target + "-1.wav"), data);
  assert.deepEqual(readFileSync(unrelated), data);
});

test("declining a reference upload leaves the entire queue empty", async () => {
  const audio_path = join(root, "reference.wav");
  writeFileSync(audio_path, "audio");
  let review;
  const manager = new FlowMusicManager({ confirm: async message => { review = message; return false; } });
  await assert.rejects(manager.enqueue("test", [
    { prompt: "Quiet piano" }, { prompt: "More strings", audio_path }
  ]), /Approval required/);
  assert.match(review, /Quiet piano/);
  assert.match(review, /reference.wav/);
  assert.match(review, /entire file/);
  assert.equal(manager.list().length, 0);
});

test("every submission needs a separate approval and no automatic retries are accepted", async () => {
  const track = { prompt: "Soft strings" };
  assert.equal(parseTrack(track).retries, 0);
  assert.throws(() => parseTrack({ ...track, retries: 1 }));
  const manager = new FlowMusicManager();
  await assert.rejects(manager.enqueue("test", [track]), /Approval required/);
  await assert.rejects(manager.downloadExisting("test", ["one"], "stems"), /Approval required/);
  const responses = [true, false, true];
  const guarded = new FlowMusicManager({ confirm: async () => responses.shift() });
  // Stub the browser boundary. No Google account or network is involved.
  guarded.runProducer = async () => { throw new Error("Flow Music error: interrupted"); };
  const batch = await guarded.enqueue("test", [track]);
  const id = batch.jobs[0].id;
  await guarded.wait([id], 1);
  assert.equal(guarded.get(id).status, "failed");
  assert.equal(guarded.get(id).attempts, 1);
  await assert.rejects(guarded.retry([id]), /Approval required/);
  assert.equal(guarded.get(id).attempts, 1);
  await guarded.retry([id]);
  await guarded.wait([id], 1);
  assert.equal(guarded.get(id).attempts, 2);
  assert.equal(responses.length, 0);
});

test("only an affirmative form answer is accepted", async () => {
  const server = { getClientCapabilities: () => ({ elicitation: { form: {} } }) };
  const confirm = confirmInClient({ server });
  for (const [action, approve, expected] of [["decline", true, false], ["accept", false, false], ["accept", true, true]]) {
    server.elicitInput = async () => ({ action, content: { approve } });
    assert.equal(await confirm("Approve?"), expected);
  }
  server.getClientCapabilities = () => ({});
  await assert.rejects(confirm("Approve?"), /cannot show approval/);
});

test("MCP user can decline a generation before Chrome starts", async t => {
  const client = new Client({ name: "check", version: "1" }, { capabilities: { elicitation: { form: {} } } });
  let form;
  client.setRequestHandler(ElicitRequestSchema, async request => {
    form = request.params;
    return { action: "decline" };
  });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL("../dist/index.js", import.meta.url))],
    env: { FLOW_MUSIC_OUTPUT_DIR: join(root, "music"), USERPROFILE: root, HOME: root },
  });
  await client.connect(transport);
  t.after(() => client.close());
  const result = await client.callTool({ name: "music_generate", arguments: {
    project: "offline", tracks: [{ prompt: "A quiet waltz" }]
  } });
  assert.match(form.message, /A quiet waltz/);
  assert.equal(form.requestedSchema.properties.approve.default, false);
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /Approval required/);
  const queue = await client.callTool({ name: "music_wait", arguments: {} });
  assert.deepEqual(JSON.parse(queue.content[0].text).jobs, []);
});

test("a download comes from its own tab and unrelated files stay put", { timeout: 20000 }, async t => {
  const { chromium } = await import("playwright-core");
  const { findChromeExecutable } = await import("../dist/chrome.js");
  const { downloadSongFast } = await import("../dist/driver.js");
  const executablePath = findChromeExecutable();
  if (!executablePath) return t.skip("No Chrome available");
  mkdirSync(DOWNLOAD_DIR, { recursive: true });
  const dir = projectDir("offline");
  mkdirSync(dir, { recursive: true });
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    executablePath, env: originalEnv, headless: true, chromiumSandbox: true,
    downloadsPath: DOWNLOAD_DIR, acceptDownloads: true, serviceWorkers: "block",
  });
  t.after(() => context.close());
  const page = await context.newPage();
  const unrelated = join(root, "Downloads", "unrelated.mp3");
  const id = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
  const bytes = Buffer.from("RIFF1234WAVEdata");
  // Only serve a local fixture. Generate the download in the tab itself.
  await page.context().route("**/*", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/session") {
      return route.fulfill({ contentType: "text/html", body:
        '<main><a href="/song/' + id + '">Test</a><button aria-label="More options for Test"></button></main>' +
        '<button role="menuitem">Download</button><a role="menuitem" download="test.wav">WAV</a>' });
    }
    return route.abort();
  });
  await page.goto("https://www.flowmusic.app/session");
  await page.evaluate(data => {
    document.querySelector("a[download]").href = URL.createObjectURL(new Blob([data], { type: "audio/wav" }));
  }, bytes.toString());
  page.once("download", () => writeFileSync(unrelated, "outside"));
  const [saved] = await downloadSongFast(page, id, join(dir, "test"), "wav");
  assert.deepEqual(readFileSync(saved), bytes);
  assert.equal(readFileSync(unrelated, "utf8"), "outside");
});

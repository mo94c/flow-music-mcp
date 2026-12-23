import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";

export const FLOW_MUSIC_URL = "https://www.flowmusic.app/session";
export const FLOW_MUSIC_ORIGIN = "https://www.flowmusic.app";

// Local staging only. Chrome owns its profile and user download settings.
export const DOWNLOAD_DIR = join(homedir(), ".flow-music-local", "downloads");

// Resolve local settings beside the build, independent of the client's workspace.
function outputRoot(): string {
  const local = new URL("../flow-music.local.json", import.meta.url);
  const configured = process.env.FLOW_MUSIC_OUTPUT_DIR ??
    (existsSync(local) ? JSON.parse(readFileSync(local, "utf8")).outputDir : undefined);
  if (configured === undefined) return join(homedir(), "flow-music-out");
  if (typeof configured !== "string" || !isAbsolute(configured)) {
    throw new Error("Set an absolute output directory for Flow Music.");
  }
  return resolve(configured);
}
export const OUTPUT_ROOT = outputRoot();

const CHROME_PATHS = [
  process.env.FLOW_MUSIC_CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  process.env.LOCALAPPDATA ? `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe` : undefined,
].filter((p): p is string => Boolean(p));

export function findChromeExecutable(): string | undefined {
  return CHROME_PATHS.find((p) => existsSync(p));
}

let connection: Promise<Browser> | undefined;

// Playwright's named Chrome endpoint discovers the running browser. It never
// launches a browser or takes a profile lock. A refused connection stays refused.
export async function connectExistingChrome(transport = chromium): Promise<Browser> {
  try {
    return await transport.connectOverCDP("chrome", { noDefaults: true, timeout: 45_000 });
  } catch {
    throw new Error("Chrome did not grant a connection. Check chrome://inspect/#remote-debugging in the running Chrome, then allow the connection when prompted. No browser was started.");
  }
}

export function requireFlowPage(page: Page): void {
  if (new URL(page.url()).origin !== FLOW_MUSIC_ORIGIN) {
    throw new Error("Open the signed-in Flow Music session before continuing.");
  }
}

// Prevents Flow Music from autoplaying newly finished tracks out loud.
// Installed both via addInitScript (future navigations) and evaluate (already-loaded page).
const NO_AUTOPLAY_SCRIPT = `(() => {
  if (location.origin !== "${FLOW_MUSIC_ORIGIN}" || window.__ffmNoAutoplayInstalled) return;
  window.__ffmNoAutoplayInstalled = true;
  window.__ffmNoAutoplay = true;

  const origPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (...args) {
    if (window.__ffmNoAutoplay) {
      try {
        this.muted = true;
        this.volume = 0;
        this.pause();
      } catch {}
      return Promise.resolve();
    }
    return origPlay.apply(this, args);
  };

  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (Ctx && Ctx.prototype && !Ctx.prototype.__ffmPatched) {
    Ctx.prototype.__ffmPatched = true;
    const origResume = Ctx.prototype.resume;
    Ctx.prototype.resume = function (...args) {
      if (window.__ffmNoAutoplay && !(typeof OfflineAudioContext !== "undefined" && this instanceof OfflineAudioContext)) {
        try { this.suspend(); } catch {}
        return Promise.resolve();
      }
      return origResume.apply(this, args);
    };
  }

  const silenceAll = () => {
    if (!window.__ffmNoAutoplay) return;
    document.querySelectorAll("audio, video").forEach((m) => {
      try {
        m.muted = true;
        m.volume = 0;
        if (!m.paused) m.pause();
      } catch {}
    });
  };
  silenceAll();
  document.addEventListener("play", (e) => {
    if (!window.__ffmNoAutoplay) return;
    const t = e.target;
    if (t && typeof t.pause === "function") {
      try {
        t.muted = true;
        t.volume = 0;
        t.pause();
      } catch {}
    }
  }, true);
})();`;

export async function installNoAutoplayGuard(page: Page): Promise<void> {
  await page.addInitScript(NO_AUTOPLAY_SCRIPT).catch(() => {});
  await page.evaluate(NO_AUTOPLAY_SCRIPT).catch(() => {});
  if (new URL(page.url()).origin !== FLOW_MUSIC_ORIGIN) return;
  // Pause an existing Flow player without interacting with other pages.
  await page
    .evaluate(() => {
      const pauseBtn = document.querySelector('button[aria-label^="Pause"]') as HTMLElement | null;
      if (pauseBtn && pauseBtn.getBoundingClientRect().width > 0) pauseBtn.click();
    })
    .catch(() => {});
}

function isFlowTab(page: Page): boolean {
  return !page.isClosed() && page.url().startsWith(FLOW_MUSIC_ORIGIN + "/");
}

export async function selectFlowTab(pages: Page[]): Promise<Page> {
  const tabs = pages.filter(isFlowTab);
  if (tabs.length === 1) return tabs[0];
  if (!tabs.length) throw new Error("Open Flow Music in your usual Chrome profile first. No new window was opened.");
  for (const tab of tabs) {
    if (await tab.evaluate(() => document.hasFocus()).catch(() => false)) return tab;
  }
  throw new Error("Multiple Flow Music tabs found. Focus the one you want to use.");
}

// Only a deliberate music_open request may create a tab. Reserve it for
// the next generation so that opening and composing use a single tab.
let preparedTab: Page | undefined;

export async function getMusicPage(openIfMissing = false): Promise<Page> {
  connection ??= connectExistingChrome().then(browser => {
    browser.once("disconnected", () => { connection = undefined; });
    return browser;
  }).catch(error => {
    connection = undefined;
    throw error;
  });
  const browser = await connection;
  const [context] = browser.contexts();
  if (!context) throw new Error("No running Chrome profile is available.");
  const pages = context.pages();
  if (openIfMissing && !pages.some(isFlowTab)) {
    if (!pages.some(p => !p.isClosed())) throw new Error("Open a regular Chrome window first.");
    const tab = await context.newPage();
    await tab.goto(FLOW_MUSIC_URL, { waitUntil: "domcontentloaded", timeout: 30_000 });
    return tab;
  }
  return selectFlowTab(pages);
}

export function isAttached(): boolean {
  return connection !== undefined;
}

export function prepareTab(page: Page): void {
  requireFlowPage(page);
  preparedTab = page;
}

export function takePreparedTab(page: Page): boolean {
  if (!preparedTab) return false;
  if (preparedTab !== page || !isFlowTab(page)) {
    throw new Error("The requested Flow Music tab changed. No new tab was opened.");
  }
  preparedTab = undefined;
  return true;
}

// Closing a Playwright connection to an attached browser disconnects the
// client. Never close the default context or the user's tab.
export async function closeBrowser(): Promise<void> {
  preparedTab = undefined;
  const browser = await connection?.catch(() => undefined);
  connection = undefined;
  await browser?.close().catch(() => {});
}

import { existsSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";

export const FLOW_MUSIC_URL = "https://www.flowmusic.app/session";
export const FLOW_MUSIC_ORIGIN = "https://www.flowmusic.app";

// This fork owns this profile. Never discover other MCP profiles or attach to a port.
const HOME_DIR = join(homedir(), ".flow-music-local");
export const PROFILE_DIR = join(HOME_DIR, "chrome-profile");
export const DOWNLOAD_DIR = join(HOME_DIR, "downloads");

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

export function chromeExecutable(): string {
  const found = findChromeExecutable();
  if (!found) {
    throw new Error(
      "Google Chrome not found. Install Google Chrome or set FLOW_MUSIC_CHROME_PATH to your Chrome executable.",
    );
  }
  return found;
}

let opening: Promise<BrowserContext> | undefined;
let cachedPage: Page | undefined;

async function launch(): Promise<BrowserContext> {
  for (const dir of [HOME_DIR, PROFILE_DIR, DOWNLOAD_DIR]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (lstatSync(dir).isSymbolicLink()) throw new Error("Expected a dedicated local directory: " + dir);
  }
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    executablePath: chromeExecutable(),
    headless: false,
    chromiumSandbox: true,
    acceptDownloads: true,
    downloadsPath: DOWNLOAD_DIR,
  });
  context.once("close", () => {
    opening = undefined;
    cachedPage = undefined;
  });
  return context;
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

export async function getMusicPage(): Promise<Page> {
  if (cachedPage && !cachedPage.isClosed()) return cachedPage;
  opening ??= launch().catch(error => {
    opening = undefined;
    throw error;
  });
  const context = await opening;
  const page = await context.newPage();
  await page.addInitScript(NO_AUTOPLAY_SCRIPT);
  await page.goto(FLOW_MUSIC_URL, { waitUntil: "domcontentloaded", timeout: 30_000 });
  cachedPage = page;
  return page;
}

export async function closeBrowser(): Promise<void> {
  const context = await opening?.catch(() => undefined);
  await context?.close();
}

import type { Page } from "playwright-core";
import {
  requireFlowPage,
  isAttached,
  prepareTab,
  FLOW_MUSIC_ORIGIN,
  FLOW_MUSIC_URL,
  getMusicPage,
} from "./chrome.js";
import { saveDownload } from "./files.js";
import { exportInChrome } from "./downloads.js";

export type AudioFormat = "wav" | "mp3" | "m4a" | "stems";

export interface MusicState {
  url: string;
  signedIn: boolean;
  sessionId?: string;
  account?: string;
  model?: string;
  interface?: "producer";
  sideChat?: boolean;
  hasDraft?: boolean;
  credits_remaining?: number;
  hint?: string;
}

export interface SongCard {
  id: string;
  title: string;
  url: string;
  duration?: string;
  snippet?: string;
  hasMoreBtn: boolean;
}

export interface SessionSnapshot {
  url: string;
  songs: SongCard[];
  busy: boolean;
  progresses: string[];
  errors: string[];
}

export function sessionIdFromUrl(url: string): string | undefined {
  return url.match(/\/session\/([0-9a-f-]{36})/i)?.[1];
}

export function formatLengthInput(length: string | number): string {
  if (typeof length === "string") return length.trim();
  const total = Math.max(10, Math.round(length));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export async function dismissOverlaysFast(page: Page): Promise<void> {
  await page
    .evaluate(() => {
      const cookie = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "OK, got it") as HTMLElement | undefined;
      if (cookie && cookie.getBoundingClientRect().width > 0) cookie.click();
    })
    .catch(() => {});

  for (let i = 0; i < 3; i++) {
    const hasOpen = await page
      .evaluate(() => {
        const hasMenu = Boolean(document.querySelector('[role="menu"], [data-radix-popper-content-wrapper], [role="dialog"]'));
        const bodyLocked = getComputedStyle(document.body).pointerEvents === "none";
        return hasMenu || bodyLocked;
      })
      .catch(() => false);
    if (!hasOpen) return;
    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(120);
  }
}

export async function readCreditsFast(page: Page): Promise<number | undefined> {
  await dismissOverlaysFast(page);
  const acct = page.getByRole("button", { name: "Settings menu" }).first();
  if (!(await acct.isVisible().catch(() => false))) return undefined;
  await acct.click({ timeout: 5000 });
  try {
    const menu = page.locator('[role="menu"]').first();
    await menu.waitFor({ state: "visible", timeout: 4000 });
    const text = await menu.innerText().catch(() => "");
    const m = text.match(/([\d,]+)\s+credits?/i);
    if (!m) return undefined;
    const n = Number(m[1].replace(/,/g, ""));
    return Number.isNaN(n) ? undefined : n;
  } finally {
    await dismissOverlaysFast(page);
  }
}

export async function getMusicState(detailed = false, openIfMissing?: boolean): Promise<MusicState> {
  const page = await getMusicPage(openIfMissing);
  if (new URL(page.url()).origin !== FLOW_MUSIC_ORIGIN) return { signedIn: false, url: FLOW_MUSIC_ORIGIN };
  // A fresh /session may still be redirecting when Chrome first connects.
  await page.locator('button[aria-label="Settings menu"]').or(page.getByRole("button", { name: /^(Log in|Sign up)$/i }))
    .first().waitFor({ timeout: 10000 }).catch(() => {});
  if (new URL(page.url()).origin !== FLOW_MUSIC_ORIGIN) return { signedIn: false, url: FLOW_MUSIC_ORIGIN };
  const url = page.url();
  const quick = await page
    .evaluate(() => {
      const loginBtn = [...document.querySelectorAll("button")].find(
        (b) => /^(Log in|Sign up)$/i.test((b.textContent ?? "").trim()) && b.getBoundingClientRect().width > 0,
      );
      const acctBtn = document.querySelector('button[aria-label="Settings menu"]') as HTMLElement | null;
      const modelBtn = [...document.querySelectorAll("label")]
        .find((l) => l.textContent?.trim() === "Model")
        ?.parentElement?.querySelector("button") as HTMLElement | null;
      return {
        producer: Boolean(document.querySelector('textarea[aria-label="Chat message"]')),
        hasLogin: Boolean(loginBtn),
        account: acctBtn?.innerText?.replace(/\s+/g, " ").trim() || undefined,
        model: modelBtn?.innerText?.replace(/\s+/g, " ").trim() || undefined,
      };
    })
    .catch(() => ({ producer: false, hasLogin: false, account: undefined, model: undefined }));

  const signedIn = !quick.hasLogin && !/accounts\.google\.com/i.test(url) && Boolean(quick.account);
  const sessionId = sessionIdFromUrl(url);
  const state: MusicState = {
    url,
    signedIn,
    sessionId,
    account: quick.account,
    model: quick.model,
    interface: quick.producer ? "producer" : undefined,
    sideChat: await page.getByRole("button", { name: "Side chat options", exact: true }).isVisible(),
    hasDraft: quick.producer ? Boolean(await page.getByRole("textbox", { name: "Chat message", exact: true }).inputValue({ timeout: 1500 }).catch(() => undefined)) : undefined,
  };
  if (!signedIn) {
    state.hint = "Sign in to Flow Music in your open Chrome tab.";
    return state;
  }
  if (openIfMissing !== undefined) prepareTab(page);
  if (detailed) {
    state.credits_remaining = await readCreditsFast(page).catch(() => undefined);
  }
  return state;
}

export async function snapshotSessionSongs(page: Page): Promise<SessionSnapshot> {
  requireFlowPage(page);
  return page.evaluate(() => {
    const byId = new Map<string, SongCard>();
    const links = [...document.querySelectorAll('a[href*="/song/"]')];
    for (const a of links) {
      const href = a.getAttribute("href") || "";
      const id = href.match(/\/song\/([0-9a-f-]{36})/i)?.[1];
      if (!id) continue;
      const title = (a.textContent || "").replace(/\s+/g, " ").trim();
      const card = a.closest("[data-song-id], article, li, div.group") || a.parentElement?.parentElement;
      const cardText = (card?.textContent || "").replace(/\s+/g, " ").trim();
      const rawDur = cardText.match(/\b(\d+:\d{2})\b(?!.*\b\d+:\d{2}\b)/)?.[1];
      const duration = rawDur && rawDur !== "0:00" ? rawDur : undefined;
      const moreBtn =
        (title ? document.querySelector(`button[aria-label="More options for ${CSS.escape(title)}"]`) : null) ||
        card?.querySelector('button[aria-label*="More options"]');
      const existing = byId.get(id);
      if (!existing) {
        byId.set(id, {
          id,
          title,
          url: new URL(href, location.origin).toString(),
          duration,
          hasMoreBtn: Boolean(moreBtn),
        });
      } else {
        if (!existing.title && title) existing.title = title;
        if (!existing.duration && duration) existing.duration = duration;
        if (!existing.hasMoreBtn && moreBtn) existing.hasMoreBtn = true;
      }
    }

    // Look for generation progress percentages / status indicators in the main conversation area
    const main = document.querySelector("main") || document.body;
    const mainText = (main as HTMLElement).innerText || "";
    const progresses = [...mainText.matchAll(/\b(\d{1,3}%)\b/g)].map((m) => m[1]);
    const busy = /\b(Generating|Creating)\b/i.test(mainText) || progresses.length > 0;

    // Detect real error toasts/banners (ignore Next.js route announcer <next-route-announcer> which uses role="alert")
    const errors: string[] = [];
    document
      .querySelectorAll('[data-sonner-toast][data-type="error"], .toast-error, [role="alert"]')
      .forEach((el) => {
        if (el.closest("next-route-announcer") || el.id === "__next-route-announcer__") return;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return;
        const t = (el.textContent || "").replace(/\s+/g, " ").trim();
        if (!t || /^google flow music$/i.test(t)) return;
        if (/(error|fail|unable|limit|polic|violat|blocked|couldn't|cannot|try again|invalid)/i.test(t) || el.matches('[data-type="error"], .toast-error')) {
          errors.push(t);
        }
      });

    return {
      url: location.href,
      songs: [...byId.values()],
      busy,
      progresses: [...new Set(progresses)],
      errors,
    };
  });
}

function formatMenuLabel(format: AudioFormat): RegExp {
  if (format === "wav") return /^WAV$/i;
  if (format === "mp3") return /^MP3$/i;
  if (format === "m4a") return /^M4A$/i;
  return /^Get stems$/i;
}

async function openMoreMenuForSong(page: Page, songIdOrTitle: string): Promise<void> {
  await dismissOverlaysFast(page);
  const clicked = await page.evaluate((needle) => {
    const isVisible = (el: Element) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const isUuid = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(needle);
    if (isUuid) {
      const links = [...document.querySelectorAll(`a[href*="/song/${needle}"]`)];
      for (const a of links) {
        let cur: Element | null = a;
        for (let depth = 0; depth < 6 && cur; depth++, cur = cur.parentElement) {
          const btn = cur.querySelector('button[aria-label*="More options"]') as HTMLElement | null;
          if (btn && isVisible(btn)) {
            btn.scrollIntoView({ block: "center" });
            return { found: true as const, aria: btn.getAttribute("aria-label") || "" };
          }
        }
      }
    }
    const lower = needle.toLowerCase();
    const btns = [...document.querySelectorAll('button[aria-label*="More options"]')] as HTMLElement[];
    const exact = btns.find((b) => isVisible(b) && (b.getAttribute("aria-label") || "").toLowerCase() === `more options for ${lower}`);
    const prefix =
      exact ||
      btns.find((b) => isVisible(b) && (b.getAttribute("aria-label") || "").toLowerCase().startsWith(`more options for ${lower}`));
    if (prefix) {
      prefix.scrollIntoView({ block: "center" });
      return { found: true as const, aria: prefix.getAttribute("aria-label") || "" };
    }
    return { found: false as const, aria: "" };
  }, songIdOrTitle);

  if (!clicked.found) {
    throw new Error(`Could not find "More options" button for song "${songIdOrTitle}".`);
  }

  const btn = page.locator(`button[aria-label="${clicked.aria.replace(/"/g, '\\"')}"]`).first();
  await btn.waitFor({ state: "visible", timeout: 5000 });
  requireFlowPage(page);
  if (!await btn.isEnabled()) throw new Error("The song menu is not available yet.");
  // Some Flow menus activate on pointer down, others on click.
  const menu = page.getByRole("menu").first();
  await btn.dispatchEvent("pointerdown", { button: 0, pointerType: "mouse", isPrimary: true });
  await menu.waitFor({ timeout: 700 }).catch(() => {});
  if (!await menu.isVisible()) await btn.dispatchEvent("click");
}

export async function downloadSongFast(
  page: Page,
  songIdOrTitle: string,
  targetStem: string,
  format: AudioFormat = "wav",
  onStarted?: () => void,
): Promise<string[]> {
  requireFlowPage(page);
  await openMoreMenuForSong(page, songIdOrTitle);
  const menu = page.getByRole("menuitem", { name: /^Download\b/i }).first();
  await menu.waitFor({ state: "visible", timeout: 5000 });
  await menu.dispatchEvent("keydown", { key: "ArrowRight", code: "ArrowRight" });
  const item = page.getByRole("menuitem", { name: formatMenuLabel(format) });
  if (!await item.waitFor({ state: "visible", timeout: 1500 }).then(() => true, () => false)) {
    await menu.dispatchEvent("pointermove", { pointerType: "mouse" });
  }
  await item.waitFor({ state: "visible", timeout: 3000 });
  requireFlowPage(page);
  if (!await item.isEnabled()) throw new Error("This format is not available yet.");
  const activate = () => item.dispatchEvent("click");
  if (isAttached()) {
    try {
      return [await exportInChrome(page, activate, targetStem, format)];
    } finally {
      await dismissOverlaysFast(page).catch(() => {});
    }
  }
  // An isolated browser context supplies its own Playwright temporary file.
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 45_000 }),
    activate(),
  ]);
  onStarted?.();
  try {
    return [await saveDownload(download, targetStem, format)];
  } finally {
    await dismissOverlaysFast(page).catch(() => {});
  }
}

export async function listSongsFast(page: Page, scope: "library" | "session" = "library"): Promise<SongCard[]> {
  requireFlowPage(page);
  await dismissOverlaysFast(page);
  if (scope === "library" && !/\/library\/my-songs/i.test(page.url())) {
    await page.goto(`${FLOW_MUSIC_ORIGIN}/library/my-songs`, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.waitForTimeout(1200);
  }
  const snap = await snapshotSessionSongs(page);
  return snap.songs;
}

export function isNewSideChat(page: Page): boolean {
  const url = new URL(page.url());
  return url.origin === FLOW_MUSIC_ORIGIN && url.pathname === "/session" && url.searchParams.get("side") === "1";
}

export async function newSessionFast(page: Page): Promise<{ url: string }> {
  // A plain /session redirects to the last conversation. Never type into it.
  const button = page.getByRole("button", { name: "Side chat options", exact: true });
  const chat = page.getByRole("textbox", { name: "Chat message", exact: true });
  if (!isNewSideChat(page)) {
    await page.goto(FLOW_MUSIC_URL + "?side=1", { waitUntil: "domcontentloaded", timeout: 30_000 });
  }
  await page.locator('button[aria-label="Settings menu"]').waitFor({ timeout: 20000 });
  requireFlowPage(page);
  await button.waitFor({ timeout: 2500 }).catch(() => {});
  if (!isNewSideChat(page) || !await button.isVisible()) {
    // Some accounts redirect to the last conversation even with ?side=1.
    const panel = page.getByRole("complementary", { name: "Chats", exact: true });
    const chats = page.getByRole("button", { name: "Chats", exact: true }).first();
    if (!await panel.isVisible() && await chats.isVisible()) {
      await chats.dispatchEvent("click");
      await panel.waitFor({ timeout: 8000 });
    }
    const container = await panel.isVisible() ? panel : page;
    const start = container.getByRole("button", { name: "New side chat", exact: true });
    await start.waitFor({ state: "visible", timeout: 8000 });
    requireFlowPage(page);
    if (!await start.isEnabled()) throw new Error("New side chat is unavailable.");
    await start.dispatchEvent("click");
  }
  await button.waitFor({ timeout: 12000 });
  await chat.waitFor({ timeout: 12000 });
  if (!isNewSideChat(page) || await chat.inputValue() || await page.locator('main a[href*="/song/"]').count()) {
    throw new Error("Expected an empty Flow side chat. No message sent.");
  }
  return { url: page.url() };
}

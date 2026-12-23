import { randomUUID } from "node:crypto";
import type { Download } from "playwright-core";
import { closeSync, constants, lstatSync, mkdirSync, openSync, readSync, rmSync } from "node:fs";
import { copyFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { DOWNLOAD_DIR, OUTPUT_ROOT } from "./chrome.js";
import type { AudioFormat } from "./driver.js";

export function extensionOf(file: string): string {
  const head = Buffer.alloc(16);
  const fd = openSync(file, "r");
  try {
    readSync(fd, head, 0, 16, 0);
  } finally {
    closeSync(fd);
  }
  const ascii0_4 = head.subarray(0, 4).toString("latin1");
  const ascii4_8 = head.subarray(4, 8).toString("latin1");
  const ascii8_12 = head.subarray(8, 12).toString("latin1");

  if (ascii0_4 === "RIFF" && ascii8_12 === "WAVE") return ".wav";
  if (ascii0_4 === "fLaC") return ".flac";
  if (ascii0_4 === "OggS") return ".ogg";
  if (ascii0_4.startsWith("ID3") || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0)) return ".mp3";
  if (ascii4_8 === "ftyp") {
    const brand = ascii8_12.toLowerCase();
    if (brand.startsWith("m4a") || brand.startsWith("mp42") || brand.startsWith("isom")) return ".m4a";
    return ".mp4";
  }
  if (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) return ".zip";
  return ".bin";
}

export function projectDir(project: string): string {
  const name = project.trim().replace(/[^\w.-]+/g, "_");
  if (!name || name.endsWith(".") || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) {
    throw new Error("Choose a project folder name without a trailing dot or reserved device name.");
  }
  const dir = resolve(OUTPUT_ROOT, name);
  if (dirname(dir) !== OUTPUT_ROOT || lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error("Project must be a real folder directly under the output directory.");
  }
  return dir;
}

// Copy just the event's file. Leave Chrome's own download and settings alone.
export async function saveDownload(download: Pick<Download, "saveAs">, targetStem: string, format: AudioFormat): Promise<string> {
  for (const dir of [dirname(DOWNLOAD_DIR), DOWNLOAD_DIR]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!lstatSync(dir).isDirectory()) throw new Error("Expected a private download directory.");
  }
  const staged = join(DOWNLOAD_DIR, randomUUID());
  try {
    await download.saveAs(staged);
    return await saveTrack(staged, targetStem, format);
  } finally {
    rmSync(staged, { force: true });
  }
}

// Keep stem archives intact.
export async function saveTrack(source: string, targetStem: string, format: AudioFormat): Promise<string> {
  const dir = dirname(targetStem);
  if (dirname(resolve(source)) !== DOWNLOAD_DIR || !lstatSync(source).isFile()) {
    throw new Error("Expected a file from the private download directory.");
  }
  if (dirname(dir) !== OUTPUT_ROOT || !lstatSync(dir).isDirectory()) {
    throw new Error("Invalid output project directory.");
  }
  const ext = extensionOf(source);
  const expected = format === "stems" ? ".zip" : "." + format;
  if (ext !== expected && !(format === "m4a" && ext === ".mp4")) {
    throw new Error("Flow returned an unexpected file type. No file saved.");
  }
  // Existing work can have the same title, even after a restart.
  for (let i = 0; ; i++) {
    const target = targetStem + (i ? "-" + i : "") + expected;
    try {
      await copyFile(source, target, constants.COPYFILE_EXCL);
      return target;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

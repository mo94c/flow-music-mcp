import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { OUTPUT_ROOT, FLOW_MUSIC_URL } from "./chrome.js";
import { getMusicState } from "./driver.js";

interface ClientTarget {
  id: string;
  label: string;
  configPath: string;
}

function knownClients(): ClientTarget[] {
  const home = homedir();
  const appData = process.env.APPDATA ?? join(home, "AppData", "Roaming");
  const claudeDesktop =
    process.platform === "darwin"
      ? join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json")
      : process.platform === "win32"
        ? join(appData, "Claude", "claude_desktop_config.json")
        : join(home, ".config", "Claude", "claude_desktop_config.json");

  return [
    { id: "claude-desktop", label: "Claude Desktop", configPath: claudeDesktop },
    { id: "cursor", label: "Cursor", configPath: join(home, ".cursor", "mcp.json") },
    { id: "antigravity", label: "Antigravity / Gemini", configPath: join(home, ".gemini", "config", "mcp_config.json") },
  ];
}

function serverEntry(): { command: string; args: string[] } {
  const distIndex = resolve(dirname(fileURLToPath(import.meta.url)), "index.js").replace(/\\/g, "/");
  return { command: "node", args: [distIndex] };
}

function installIntoJsonConfig(configPath: string, entry: { command: string; args: string[] }): void {
  mkdirSync(dirname(configPath), { recursive: true });
  let parsed: Record<string, unknown> = {};
  if (existsSync(configPath)) {
    const raw = readFileSync(configPath, "utf8").trim();
    if (raw) parsed = JSON.parse(raw) as Record<string, unknown>;
  }
  const servers = (parsed.mcpServers && typeof parsed.mcpServers === "object" ? parsed.mcpServers : {}) as Record<string, unknown>;
  if (Object.hasOwn(servers, "fast-flow-music")) {
    throw new Error("fast-flow-music is already configured. Review the existing entry before changing it.");
  }
  servers["fast-flow-music"] = entry;
  parsed.mcpServers = servers;
  writeFileSync(configPath, JSON.stringify(parsed, null, 2) + "\n", "utf8");
}

export async function runSetup(argv: string[]): Promise<void> {
  const checkOnly = argv.includes("--check");
  const installArgIdx = argv.indexOf("--install");
  const installTarget = installArgIdx >= 0 ? argv[installArgIdx + 1] : undefined;

  console.log("\n=== fast-flow-music-mcp setup ===\n");

  const nodeMajor = Number(process.versions.node.split(".")[0]);
  console.log(`[${nodeMajor >= 20 ? "OK" : "WARN"}] Node.js v${process.versions.node}`);

  console.log("[INFO] Browser: existing Chrome session only");
  console.log("[INFO] Output folder: " + OUTPUT_ROOT);
  if (!checkOnly) {
    const state = await getMusicState(false);
    if (!state.signedIn) throw new Error("Sign in at " + FLOW_MUSIC_URL + " in your existing tab and try again.");
    console.log("[OK] Flow Music is signed in.");
  }

  const entry = serverEntry();
  if (installTarget && !checkOnly) {
    const match = knownClients().find((c) => c.id === installTarget);
    if (!match) {
      console.error(`Unknown --install target "${installTarget}".`);
      process.exitCode = 1;
      return;
    }
    installIntoJsonConfig(match.configPath, entry);
    console.log(`\n[OK] Registered "fast-flow-music" in ${match.label}: ${match.configPath}`);
  }

  console.log("\n--- MCP Configuration Snippet ---");
  console.log(JSON.stringify({ mcpServers: { "fast-flow-music": entry } }, null, 2));
}

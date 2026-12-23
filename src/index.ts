#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { composeSchema, referenceSchema, remixSchema } from "./inputs.js";
import { closeBrowser } from "./chrome.js";
import { confirmInClient } from "./approval.js";
import { runCli } from "./cli.js";
import { FlowMusicManager } from "./queue.js";

// Unified entrypoint: subcommands run the CLI / setup wizard; no args starts the MCP stdio server.
const cliArgs = process.argv.slice(2);
if (cliArgs.length > 0 && cliArgs[0] !== "--stdio") {
  await runCli(cliArgs);
  process.exit(process.exitCode ?? 0);
}

const server = new McpServer({ name: "fast-flow-music-mcp", version: "0.1.0" });

const manager = new FlowMusicManager({ confirm: confirmInClient(server) });
server.server.onclose = () => { void closeBrowser(); };

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

async function reply(work: () => unknown): Promise<ToolResult> {
  try {
    const data = await work();
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  } catch (err) {
    return {
      content: [{ type: "text", text: JSON.stringify({ error: err instanceof Error ? err.message : String(err) }, null, 2) }],
      isError: true,
    };
  }
}

server.registerTool(
  "music_open",
  {
    title: "Open Flow Music in running Chrome",
    description: "Only on request, reuse an existing Flow Music tab or open one in the running Chrome profile. Never start a browser. Check sign-in without submitting a song.",
    inputSchema: {
      allow_new_tab: z.boolean().default(false).describe("Open one tab if none exists, only with permission. The next generation uses the selected Flow tab."),
    },
    annotations: { destructiveHint: false, openWorldHint: true },
  },
  ({ allow_new_tab }) => reply(() => manager.open(allow_new_tab)),
);

server.registerTool(
  "music_status",
  {
    title: "Flow Music session & queue status",
    description:
      "Check the Google Flow Music Chrome session (signed in, active session, account, model, optional credit balance) and concurrent job queue.",
    inputSchema: {
      detailed: z.boolean().default(false).describe("true opens the Settings menu briefly to read exact credits_remaining."),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  ({ detailed }) => reply(() => manager.status(detailed)),
);

server.registerTool(
  "music_generate",
  {
    title: "Request Flow Music tracks",
    description:
      "Review and approve a batch in the MCP client before submission. Audio references upload the full file unless both clip bounds are set. Producer receives Lyria 4, timing and seed as requests. No automatic retries. Use music_wait for results.",
    inputSchema: {
      project: z.string().min(1).describe("Output folder name under FLOW_MUSIC_OUTPUT_DIR (default ~/flow-music-out)."),
      tracks: z.array(z.union([referenceSchema, composeSchema])).min(1).max(50),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  ({ project, tracks }) => reply(() => manager.enqueue(project, tracks)),
);

server.registerTool(
  "music_remix",
  {
    title: "Remix existing Flow Music songs",
    description:
      "Create new songs from Flow song UUIDs. Cover uses strength (0 similar to 1 different, default 0.5). Replace or extend require start_seconds and end_seconds as absolute timeline positions. Producer interprets these as requests. Exact edit boundaries and strength are not guaranteed. Each batch requires user approval and may spend credits. Use music_wait for files.",
    inputSchema: {
      project: z.string().min(1).describe("Output folder name."),
      tracks: z.array(remixSchema).min(1).max(50),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  ({ project, tracks }) => reply(() => manager.enqueue(project, tracks)),
);

server.registerTool(
  "music_wait",
  {
    title: "Wait for Flow Music jobs",
    description:
      "Wait up to 40s for queued/active music jobs to finish, returning status, song URLs, downloaded file paths, and per-stage timings. Call again until finished is true.",
    inputSchema: {
      job_ids: z.array(z.string()).optional().describe("Specific job IDs to wait on (default: all jobs)."),
      timeout_seconds: z.number().int().min(1).max(40).default(40),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  ({ job_ids, timeout_seconds }) => reply(() => manager.wait(job_ids, timeout_seconds)),
);

server.registerTool(
  "music_cancel",
  {
    title: "Cancel a queued Flow Music job",
    description: "Cancel a queued job that has not been submitted yet.",
    inputSchema: { job_id: z.string().min(1) },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  ({ job_id }) => reply(() => manager.view(manager.cancel(job_id))),
);

server.registerTool(
  "music_retry",
  {
    title: "Retry failed or cancelled music jobs",
    description: "Request a new approval for specific failed or cancelled jobs. May incur a new charge.",
    inputSchema: { job_ids: z.array(z.string()).min(1) },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  ({ job_ids }) => reply(async () => ({ jobs: (await manager.retry(job_ids)).map((j) => manager.view(j)) })),
);

server.registerTool(
  "music_songs",
  {
    title: "List Flow Music songs",
    description: "List songs in your Flow Music library (/library/my-songs) or the active studio session.",
    inputSchema: {
      scope: z.enum(["library", "session"]).default("library"),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  ({ scope }) => reply(() => manager.listSongs(scope)),
);

server.registerTool(
  "music_download",
  {
    title: "Download existing Flow Music songs",
    description: "Download existing songs by song UUID or title prefix in WAV, MP3, M4A, or stems format. Stems require approval.",
    inputSchema: {
      project: z.string().min(1).describe("Output folder name."),
      songs: z.array(z.string().min(1)).min(1).max(30).describe("Song IDs or title prefixes from music_songs."),
      session_only: z.boolean().default(false).describe("Stay on this tab's current Flow page, even if the song cannot be found."),
      format: z.enum(["wav", "mp3", "m4a", "stems"]).default("wav"),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  ({ project, songs, format, session_only }) => reply(() => manager.downloadExisting(project, songs, format, session_only)),
);

server.registerTool(
  "music_new_session",
  {
    title: "Start a new Flow Music studio session",
    description: "Open a fresh Google Flow Music studio session with Producer chat ready.",
    inputSchema: {},
    annotations: { openWorldHint: true },
  },
  () => reply(() => manager.newSession()),
);

await server.connect(new StdioServerTransport());

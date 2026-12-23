import { createInterface } from "node:readline/promises";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { TrackInput } from "./inputs.js";

export type Confirm = (message: string) => Promise<boolean>;

// Never take approval from a tool argument. Only the host user or an interactive
// terminal can confirm, and the decision applies to a single operation.
export async function authorize(confirm: Confirm | undefined, action: string, items: unknown[]): Promise<void> {
  const details = JSON.stringify(items, null, 2).replace(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "");
  const message = [
    "Google Flow Music may spend credits. The site determines the final cost.",
    action,
    "Review the following data, including any local files to upload.",
    details,
  ].join("\n");
  if (!confirm || await confirm(message) !== true) {
    throw new Error("Approval required. Nothing submitted.");
  }
}

export function reviewTrack(project: string, track: TrackInput) {
  const upload = "audio_path" in track
    ? track.clip_start_seconds === undefined ? "entire file with metadata" : "selected excerpt"
    : undefined;
  return { project, upload, ...track };
}

export function confirmInClient(server: McpServer): Confirm {
  return async message => {
    const capabilities = server.server.getClientCapabilities()?.elicitation;
    if (!capabilities || (!capabilities.form && capabilities.url)) {
      throw new Error("This client cannot show approval forms. Use the interactive terminal instead.");
    }
    const result = await server.server.elicitInput({
      mode: "form",
      message,
      requestedSchema: {
        type: "object",
        properties: { approve: { type: "boolean", title: "Approve this request and any listed uploads", default: false } },
        required: ["approve"],
      },
    });
    return result.action === "accept" && result.content?.approve === true;
  };
}

export const confirmInTerminal: Confirm = async message => {
  if (!process.stdin.isTTY || !process.stderr.isTTY) return false;
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return await terminal.question(message + "\nType YES to approve this request: ") === "YES";
  } finally {
    terminal.close();
  }
};

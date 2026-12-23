# Flow Music MCP for local use

This unofficial fork of [maximhar/flow-music-mcp](https://github.com/maximhar/flow-music-mcp/tree/a38ac3bc379f7f6615d1e2b88cdc2c46042e4199) starts from commit `a38ac3b`. It connects to a running Chrome profile and uses its signed-in Google Flow Music session. It requests Lyria 4 in Producer chat. Check the finished song in Flow to confirm the actual model, length and edits.

## Getting started

Install Node.js 20 or newer and Google Chrome. FFmpeg is needed for local excerpts. From the repository directory, run the following commands.

```sh
npm ci --ignore-scripts
npm run build
node dist/index.js setup --check
```

The check prints the output folder and MCP configuration without connecting to Chrome or registering a server.

1. Open [Flow Music](https://www.flowmusic.app/session) in your usual Chrome profile and sign in there.
2. In Chrome 144 or newer, visit `chrome://inspect/#remote-debugging` and enable remote debugging if you trust this local MCP. This grants access across the profile. See [Chrome's instructions](https://developer.chrome.com/blog/chrome-devtools-mcp-debug-your-browser-session).
3. Use `music_status` in your MCP client and allow the connection when Chrome prompts. The connection is shared within the running server. Each new connection asks again. The optional CLI `login` command checks once and exits.
4. Use `music_open` to reserve the current Flow Music tab for the next track. To allow one new tab when none exists, pass `allow_new_tab: true`. Keep that tab open until the job finishes. Disable remote debugging when you finish using it.

For an MCP client, use `node` as the command and the absolute path to `dist/index.js` as its sole argument. The MCP client must support form elicitation to approve paid operations. The interactive CLI also supports generation.

## Local safeguards

- The server never launches Chrome, creates a profile or loops waiting for login. Use a single Flow Music tab or focus the one to use. Without a reserved tab, generation uses a temporary work tab in the same profile. Existing library and new session commands navigate the selected Flow Music tab.
- The server asks for approval before submitting a batch, uploading a reference, requesting a remix, retrying selected jobs or requesting stems. Review the entire batch and any file paths. The CLI asks you to type `YES` at a terminal. A missing or declined confirmation stops the operation.
- Automatic retries are disabled. The queue runs one generation at a time by default. Approval covers the listed requests. Google sets the cost and the server cannot enforce a numeric credit limit. If a submission is interrupted, check the session in Flow before spending credits again.
- Downloads come from the initiating tab. Chrome keeps the original download. When Chrome reports its completed path, the server checks the file format and saves a new copy under the chosen project. If the browser omits the path, check the original in Chrome. Existing names receive a numeric suffix. Stem archives stay zipped. The server never scans your regular Downloads folder.
- Output defaults to `~/flow-music-out`. To change it, create a Git-ignored `flow-music.local.json` in the repository root with an absolute path, for example `{"outputDir":"D:/Audio/Flow Music"}`. The `FLOW_MUSIC_OUTPUT_DIR` environment variable takes precedence. Choose a trusted local folder for your own audio, outside source control.

## Tools

| Tool | Purpose |
| --- | --- |
| `music_open` | Select a Flow Music tab for the next track. Opening a missing tab requires explicit opt-in. |
| `music_status` | Check the account, queue and optional credit balance. |
| `music_generate` | Request tracks from text or a local audio reference. |
| `music_remix` | Request a cover, extension or replacement on an existing Flow song. |
| `music_wait` | Get results and output paths in the same server process. |
| `music_cancel` | Cancel a queued request before submission. |
| `music_retry` | Ask to resubmit specific failed or cancelled jobs by ID. If a song was generated, use `music_download`. |
| `music_songs` | List the library or current session. |
| `music_download` | Save an existing song by ID or title prefix as WAV, MP3, M4A or a stems ZIP. Set `session_only` to stay on the current page. |
| `music_new_session` | Start a new Producer chat. |

## Audio references and remixes

Use `music_generate` with an absolute `audio_path` to attach music you have permission to upload to Flow Music. For a motif, provide both clip bounds in seconds. FFmpeg must be on PATH for clips. Only the excerpt is uploaded, as a temporary 48 kHz stereo WAV. The full source stays local. Without clip bounds the entire file goes to Flow, including any embedded metadata. Supported extensions are WAV, MP3, M4A, OGG, FLAC, AAC and WebM. The upload limit is 40 MB and clips can span up to 200 seconds.

```json
{
  "project": "theme",
  "tracks": [{
    "title": "Horizon",
    "audio_path": "C:/Music/theme.wav",
    "clip_start_seconds": 30.46,
    "clip_end_seconds": 60.78,
    "prompt": "Extend this phrase into a new orchestral score. Restate the melody on solo woodwinds after the opening.",
    "instrumental": true,
    "bpm": 63,
    "length": "2:42"
  }]
}
```

Text and reference jobs request Lyria 4 by default. Producer interprets the title, lyrics, tempo, instrumental mode, duration, seed and model as instructions. Older model names remain valid requests, but the model and seed cannot be pinned. Check the song page for the model used. Producer can rename a song or ask a follow-up question. Inspect `session_url` before retrying a failed job.

Use `music_remix` with an existing Flow `song_id` from `music_songs` or a completed job. Each track creates a new song and can consume credits. Example showing three **separate** jobs on the same source, with an illustrative UUID:

```json
{
  "project": "variations",
  "tracks": [
    {"song_id":"63afe335-b453-45f1-b231-c8f5deacff25","mode":"cover","strength":0.35,"prompt":"Keep the tune, change the orchestration to piano and horn."},
    {"song_id":"63afe335-b453-45f1-b231-c8f5deacff25","mode":"replace","start_seconds":10.1,"end_seconds":27.5,"prompt":"Give the melody to a bass clarinet."},
    {"song_id":"63afe335-b453-45f1-b231-c8f5deacff25","mode":"extend","start_seconds":145.2,"end_seconds":180,"prompt":"Develop a quiet coda."}
  ]
}
```

- **Cover** reinterprets the whole track. Strength runs from 0 (similar) to 1 (different) in 0.01 increments, default 0.5.
- **Replace** edits a single selection. **Extend** starts at a selected point and generates until the specified end, so the existing tail can change. Both times are absolute seconds in 0.1-second steps. Producer now receives these boundaries and cover strength in the prompt. Verify the resulting edit by ear because Flow no longer exposes the old timeline controls here.

## Local verification

`node --test test/reuse-chrome.test.mjs` checks connection behavior using mocks without touching Chrome. `node --test test/local-safety.test.mjs` after building checks the approval paths and local file handling. The browser check uses a temporary Chrome profile, an intercepted fixture page and a local audio blob. It does not sign in, submit music or verify the live Flow interface.

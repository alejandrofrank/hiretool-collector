# Hiretool candidate collector

Preview the AI conversations you used for **one** exercise. Nothing is sent by this program. You choose the transcripts, review the exact export, and decide whether to attach it to the private Hiretool submission. Sharing is optional.

## Run

Download this repository or clone it, then use Node.js 18 or newer. No packages, installation, sign-in or background service are needed. Run from a terminal in your exercise folder.

For **Claude Code**, let the collector look in the single local Claude folder that corresponds to this project:

```bash
node /path/to/collector.mjs --project . --claude-project --out ../hiretool-conversations.json
```

If Claude uses a different folder mapping, use `--folder /path/to/the/project-transcripts` or name the logs with `--file`. For **Codex**, select the rollout JSONL logs for the case. Repeat `--file` for several conversations. Do not select your whole Codex history.

```bash
node /path/to/collector.mjs --project . --file /path/to/rollout.jsonl --out ../hiretool-conversations.json
```

Use a new filename **outside** the project. Omit `--out` for preview only. To exclude older conversations in a reused checkout, pass `--since YYYY-MM-DD` (UTC); a chat is included only if its first visible turn is at or after that date. Read the terminal preview, then answer `y` to save a local copy. Open the JSON, remove anything you do not want to share, then attach **only the reviewed JSON** from your private assignment page. Do not attach raw logs or commit the export.

## Grok Build, T3 Code, and Antigravity

For **Grok Build**, pass the native `updates.jsonl` from the exercise’s [session folder](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/17-sessions.md) with `--file`. Keep its original `summary.json` beside it. The collector verifies the recorded directory and session ID. Forked and relocated sessions are refused for native import because they can include another workspace’s context. Markdown made with `/export` is not a native input.

For **T3 Code**, **Antigravity**, or a Grok Build Markdown export, copy only the turns relevant to the exercise into a JSON file like this:

```json
{
  "format": "hiretool-selected-excerpt-v1",
  "turns": [
    { "role": "user", "text": "Test what happens when the import is retried." },
    { "role": "assistant", "text": "The second run writes no duplicate rows." }
  ]
}
```

```bash
node /path/to/collector.mjs --project . --excerpt antigravity /path/to/reviewed-excerpt.json --out ../hiretool-conversations.json
```

Use `t3-code`, `antigravity`, or `grok-build` after `--excerpt`. The output labels these conversations **candidate-selected**. A copied excerpt cannot prove project scope and does not include agent relationships. T3 Code users with a matching Claude Code or Codex native transcript can use the native collector instead. See [T3 Code’s export limitations](https://github.com/pingdotgg/t3code/blob/main/docs/user/thread-migration.md) and [Antigravity’s conversation documentation](https://antigravity.google/docs/agent-side-panel).

## What appears in the export

- Visible user prompts and assistant replies in selected, supported local transcripts, with timestamps when present.
- Claude Code's recorded Agent/Task delegation prompts and roles. Detached subagent transcripts are excluded; their private turn history is not reconstructed.
- Codex parent/child agent relationships when the logs supply them and you choose both transcripts. A missing parent is shown as unknown. Only visible conversation events are exported, not protocol copies or instructions injected into the model.
- Local aliases rather than tool session IDs. Heuristic redactions for common credentials and home folder identifiers. These are **not** a guarantee; check the result yourself.

The command reads explicit transcript files, reviewed excerpts, or direct JSONL children of the one selected directory. For native logs it checks recorded working directories against the actual project and rejects unverified, mixed, or out-of-project paths. It does not recursively search home directories, read configuration, collect hidden reasoning or raw tool inputs/outputs (except the visible Claude delegation prompt described above), open source files, take screenshots, or use the network. A project match cannot prove that every sentence in a chat is relevant. You may remove turns or skip sharing entirely.

The version ships with tests for mixed workspaces, symlink boundaries, redaction, duplicate protocol records, agent links and local-only writes. Run `node --test collect.test.mjs`.

The transcript formats are version-dependent. See [Claude Code’s local session documentation](https://code.claude.com/docs/en/how-claude-code-works) and [Codex’s rollout storage tests](https://github.com/openai/codex/blob/main/codex-rs/app-server/tests/common/rollout.rs). Cursor, cloud-only chats and unsupported log formats are not automatically collected. This export cannot prove that it contains the whole history or that nothing was edited before sharing.

Licensed under MIT.

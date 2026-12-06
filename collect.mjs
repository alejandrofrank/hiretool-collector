import { lstat, open, realpath, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { homedir } from "node:os";

const fileLimit = 12 * 1024 * 1024;
const exportLimit = 3 * 1024 * 1024;
const fileCount = 40;

class Skipped extends Error {}
const list = value => Array.isArray(value) ? value : [];
const id = value => typeof value === "string" && /^[a-z0-9_-]{1,128}$/i.test(value) ? value : "";
const timestamp = value => typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : "";
const isWithin = (root, child) => {
  const relative = path.relative(root, child);
  return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
};
export async function projectRoot(input) {
  const root = await realpath(input);
  if (!(await stat(root)).isDirectory() || root === path.parse(root).root ||
      path.relative(await realpath(homedir()), root) === "") throw new Error("Choose one project directory, not your home or a drive root.");
  return root;
}
async function scope(root, values) {
  const paths = [...new Set(values.filter(value => value != null))];
  if (!paths.length) throw new Skipped("No project directory recorded");
  if (paths.length > 64) throw new Skipped("Too many working directories");
  for (const dir of paths) {
    if (typeof dir !== "string" || !path.isAbsolute(dir)) throw new Skipped("Unverified working directory");
    const lexical = path.resolve(dir);
    if (!isWithin(root, lexical)) throw new Skipped("Working directory outside the selected project");
    const checked = await realpath(lexical).catch(() => null);
    if (!checked || !isWithin(root, checked)) throw new Skipped("Unverified working directory");
  }
}
function redact(text, count) {
  const rules = [
    /-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?-----END [^-\r\n]*PRIVATE KEY-----/g,
    /\b(?:sk-(?:live_|test_|proj-|ant-)?[A-Za-z0-9_\-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{30,}|xox[baprs]-[A-Za-z0-9-]{12,}|re_[A-Za-z0-9_]{16,})\b/g,
    /\beyJ[A-Za-z0-9_\-]{7,}\.eyJ[A-Za-z0-9_\-]{7,}\.[A-Za-z0-9_\-]{8,}\b/g,
    /\bBearer\s+[A-Za-z0-9._~+\/-]{8,}={0,2}/gi,
    /https?:\/\/[^\s/@:]+:[^\s/@]+@[^\s"'<>]+/gi,
    /(?:\/assignment\/|[?&#](?:token|code|secret|api[_-]?key)=)[A-Za-z0-9_%.\-]{12,}/gi,
    /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|authorization|cookie)\b["']?\s*[:=]\s*(?:"[^"\r\n]+"|'[^'\r\n]+'|[^\s,;}]+)/gi,
    /(?:[A-Za-z]:[\\/](?:Users|Documents and Settings)[\\/]|\/(?:home|Users)\/)[^\s"'\x60\/\\]+/gi,
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,
  ];
  return rules.reduce((value, rule) => value.replace(rule, () => { count.n++; return "[redacted]"; }), text);
}
function text(content, type) {
  if (typeof content === "string") return content;
  return list(content).filter(block => block?.type === type && typeof block.text === "string").map(block => block.text).join("\n");
}
function visible(text) {
  return typeof text === "string" && text.trim() && !/^\s*<(?:local-command\b|command-name\b|system-reminder\b|user-prompt-submit-hook\b|environment_context\b)/i.test(text);
}

async function records(file) {
  const fileStat = await lstat(file);
  if (!fileStat.isFile() || fileStat.isSymbolicLink() || fileStat.nlink !== 1 || fileStat.size > fileLimit) throw new Skipped("Not a regular JSONL file within the size limit");
  const handle = await open(file, "r");
  try {
    const original = await handle.stat();
    if (original.ino !== fileStat.ino || original.dev !== fileStat.dev || original.nlink !== 1 || original.size !== fileStat.size) throw new Skipped("File changed before reading");
    const bytes = Buffer.alloc(original.size);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    const last = await handle.stat();
    if (bytesRead !== original.size || last.size !== original.size || last.mtimeMs !== original.mtimeMs) throw new Skipped("File changed during reading; close the chat and retry");
    return { entries: bytes.toString("utf8").replace(/^\uFEFF/, "").split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line)), bytesRead };
  } catch (error) {
    if (error instanceof SyntaxError) throw new Skipped("Invalid JSONL");
    throw error;
  } finally { await handle.close(); }
}

function claude(entries) {
  const messages = entries.filter(row => row?.type === "user" || row?.type === "assistant");
  const keys = [...new Set(messages.map(row => id(row.sessionId)).filter(Boolean))];
  if (keys.length !== 1 || messages.some(row => row.isSidechain || !id(row.sessionId))) throw new Skipped("Claude session identity unclear or a detached subagent log");
  if (messages.some(row => !row.isMeta && typeof row.cwd !== "string")) throw new Skipped("Claude turns are missing the working directory");
  return {
    tool: "Claude Code", key: keys[0], parent: "", directories: entries.map(row => row?.cwd),
    turns: messages.flatMap(row => {
      if (row.isMeta || row.isCompactSummary || row.isVisibleInTranscriptOnly || row.message?.role !== row.type) return [];
      const value = text(row.message.content, "text");
      return visible(value) ? [{ role: row.type, text: value, at: timestamp(row.timestamp) }] : [];
    }),
    delegations: messages.flatMap(row => row.type === "assistant" ? list(row.message?.content)
      .filter(block => block?.type === "tool_use" && ["Agent","Task"].includes(block.name))
      .map(block => ({
        role: typeof block.input?.subagent_type === "string" ? block.input.subagent_type.slice(0, 100) : "subagent",
        task: typeof block.input?.prompt === "string" ? block.input.prompt : "",
      })) : []),
  };
}
function codex(entries) {
  const metas = entries.filter(row => row?.type === "session_meta").map(row => row.payload?.meta ?? row.payload);
  const keys = [...new Set(metas.map(meta => id(meta?.id ?? meta?.session_id)).filter(Boolean))];
  if (keys.length !== 1 || !metas[0]?.cwd) throw new Skipped("Codex session identity unclear");
  const meta = metas[0];
  const parent = id(meta.parent_thread_id ?? meta.source?.subagent?.thread_spawn?.parent_thread_id);
  const turns = entries.flatMap(row => {
    if (row?.type !== "event_msg") return [];
    const payload = row.payload;
    const role = payload?.type === "user_message" ? "user" : payload?.type === "agent_message" ? "assistant" : "";
    const value = payload?.message;
    return role && visible(value) ? [{ role, text: value, at: timestamp(row.timestamp) }] : [];
  });
  return {
    tool: "Codex", key: keys[0], parent,
    role: typeof meta.agent_role === "string" ? meta.agent_role.slice(0, 100) : "",
    directories: [
      ...metas.flatMap(item => [item?.cwd, ...list(item?.runtime_workspace_roots)]),
      ...entries.filter(row => row?.type === "turn_context").flatMap(row => [row.payload?.cwd, ...list(row.payload?.workspace_roots)]),
    ],
    turns, delegations: [],
  };
}

export async function collect(input, { files = [], folder, since } = {}) {
  const root = await projectRoot(input);
  if (folder) {
    const requested = path.resolve(folder);
    const dir = await realpath(requested);
    if (path.relative(requested, dir) || !(await lstat(dir)).isDirectory()) throw new Error("Choose a regular transcript directory; linked folders are not supported.");
    const entries = await readdir(dir, { withFileTypes: true });
    files = [...files, ...entries.filter(entry => entry.isFile() && /\.jsonl$/i.test(entry.name)).map(entry => path.join(dir, entry.name))];
  }
  files = [...new Set(files.map(file => path.resolve(file)))].sort();
  if (!files.length || files.length > fileCount) throw new Error("Choose 1 to 40 JSONL transcripts. No files are discovered automatically.");
  const cutoff = since === undefined ? null : timestamp(since);
  if (since !== undefined && !cutoff) throw new Error("Use an ISO date or timestamp for --since.");
  const rejected = [];
  const selected = new Map();
  let total = 0;
  for (const file of files) {
    try {
      if (!/\.jsonl$/i.test(file) || path.relative(file, await realpath(file))) throw new Skipped("Expected an unlinked JSONL transcript");
      const { entries, bytesRead } = await records(file);
      total += bytesRead;
      if (total > 64 * 1024 * 1024) throw new Error("Too much input. Select a smaller set.");
      const session = entries.some(row => row?.type === "session_meta") ? codex(entries) : claude(entries);
      await scope(root, session.directories);
      if (!session.turns.length) throw new Skipped("No supported visible conversation turns");
      const first = session.turns[0].at;
      if (cutoff && (!first || first < cutoff)) throw new Skipped("This conversation started before the selected date, or has no timestamp");
      const key = session.tool + "/" + session.key;
      if (selected.has(key)) throw new Skipped("Duplicate session");
      selected.set(key, session);
    } catch (error) {
      if (error.message === "Too much input. Select a smaller set.") throw error;
      rejected.push({ file: path.basename(file), reason: error instanceof Skipped ? error.message : "Could not safely read the transcript" });
    }
  }
  const numbers = new Map([...selected.keys()].map((key, index) => [key, "session-" + (index + 1)]));
  const count = { n: 0 };
  const clean = value => redact(value, count);
  const sessions = [...selected].map(([key, session]) => ({
    id: numbers.get(key), tool: session.tool,
    ...(session.role ? { role: clean(session.role) } : {}),
    ...(session.parent ? { parent: numbers.get(session.tool + "/" + session.parent) ?? null } : {}),
    turns: session.turns.map(turn => ({ role: turn.role, text: clean(turn.text), ...(turn.at ? { at: turn.at } : {}) })),
    delegations: session.delegations.map((task, index) => ({ agent: "agent-" + (index + 1), role: clean(task.role), ...(task.task ? { task: clean(task.task) } : {}) })),
  }));
  const bundle = { format: "hiretool-project-conversations-v1", coverage: "selected-transcripts", sessions, redactions: count.n };
  const json = JSON.stringify(bundle, null, 2) + "\n";
  if (Buffer.byteLength(json) > exportLimit) throw new Error("Export exceeds 3 MiB. Choose fewer transcripts; nothing was saved.");
  return { root, json, bundle, rejected };
}

export async function saveExport(root, output, json) {
  const file = path.resolve(output);
  if (!file.endsWith(".json")) throw new Error("Choose a new .json filename.");
  const dir = await realpath(path.dirname(file));
  if (isWithin(root, dir)) throw new Error("Save outside the project so you cannot accidentally commit this file.");
  const handle = await open(path.join(dir, path.basename(file)), "wx", 0o600);
  try { await handle.writeFile(json, "utf8"); }
  finally { await handle.close(); }
}

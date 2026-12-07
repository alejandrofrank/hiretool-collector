#!/usr/bin/env node
import path from "node:path";
import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";
import { collect, projectRoot, saveExport } from "./collect.mjs";

const usage = [
  "Usage: node collector.mjs --project <directory> [--claude-project | --folder <transcript-directory> | --file <transcript.jsonl> ...]",
  "For a manually selected chat: --excerpt <t3-code|antigravity|grok-build> <reviewed-excerpt.json>",
  "Optional: --since <ISO date> --out <new JSON file outside the project>",
  "Without --out the command only previews. It never uploads.",
].join("\n");
function options(args) {
  const values = { files: [], excerpts: [] };
  while (args.length) {
    const flag = args.shift();
    if (flag === "--excerpt") {
      const tool = args.shift(), file = args.shift();
      if (!["t3-code", "antigravity", "grok-build"].includes(tool) || !file || file.startsWith("--")) throw new Error(usage);
      values.excerpts.push({ tool, file });
      continue;
    }
    if (flag === "--claude-project") {
      if (values.claude) throw new Error("Specify --claude-project once.");
      values.claude = true;
      continue;
    }
    const key = ({ "--project": "project", "--folder": "folder", "--since": "since", "--out": "out", "--file": "file" })[flag];
    const value = args.shift();
    if (!key || !value || value.startsWith("--")) throw new Error(usage);
    if (key === "file") values.files.push(value);
    else {
      if (values[key]) throw new Error("Specify " + flag + " once.");
      values[key] = value;
    }
  }
  if (!values.project || (values.claude && values.folder)) throw new Error(usage);
  return values;
}
async function main() {
  const args = process.argv.slice(2);
  if (!args.length || args.join(" ") === "--help") { console.log(usage); return; }
  const opts = options(args);
  if (opts.claude) {
    const root = await projectRoot(opts.project);
    const directory = root.replace(/[^a-zA-Z0-9-]/g, "-");
    opts.folder = path.join(homedir(), ".claude", "projects", directory);
  }
  const result = await collect(opts.project, opts);
  for (const item of result.rejected) console.error("Skipped " + JSON.stringify(item.file) + ": " + item.reason);
  if (!result.bundle.sessions.length) throw new Error("No matching conversations. Nothing was saved.");
  process.stdout.write(result.json);
  console.error("Preview: " + result.bundle.sessions.length + " conversation(s). Nothing has been uploaded.");
  if (!opts.out) return;
  if (!process.stdin.isTTY || !process.stderr.isTTY) throw new Error("Saving requires an interactive terminal after preview.");
  const confirmation = createInterface({ input: process.stdin, output: process.stderr });
  try {
    if ((await confirmation.question("Save this exact export locally? [y/N] ")).trim().toLowerCase() !== "y") {
      console.error("Not saved."); return;
    }
    await saveExport(result.root, opts.out, result.json);
    console.error("Saved. Inspect and edit the file before attaching it to your private assignment. Do not commit it.");
  } finally { confirmation.close(); }
}
main().catch(error => {
  // Filesystem errors can contain private paths. Do not echo those paths.
  console.error(error?.code ? "Could not read or write the selected path. Check that it exists and that the output is a new filename." : error.message);
  process.exitCode = 1;
});

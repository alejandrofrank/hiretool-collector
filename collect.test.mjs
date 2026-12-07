import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { collect, saveExport } from "./collect.mjs";

async function setup(t) {
  const temp = await realpath(await mkdtemp(join(tmpdir(), "collector-test-")));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const project = join(temp, "project"), other = join(temp, "project-other"), nested = join(project, "src");
  await Promise.all([mkdir(nested, { recursive: true }), mkdir(other)]);
  async function log(name, content) {
    const file = join(temp, name + ".jsonl");
    await writeFile(file, content.map(x => JSON.stringify(x)).join("\n"));
    return file;
  }
  return { temp, project, other, nested, log };
}
const at = "2026-01-03T12:00:00Z";
const claude = (cwd, role, content) => ({ type: role, timestamp: at, cwd, sessionId: "native-id", message: { role, content } });
const event = (type, message) => ({ type:"event_msg", timestamp:at, payload:{type, message} });
const meta = (cwd, id, fields={}) => ({ type:"session_meta", payload:{meta:{cwd,id,...fields}} });

test("exports Claude visible turns and delegated tasks, not tools, reasoning, metadata or common secrets", async t => {
  const { project, nested, log } = await setup(t);
  const a = await log("claude", [
    claude(project, "user", "Please test the importer."),
    claude(nested, "assistant", [
      { type:"thinking", thinking:"hidden thoughts" },
      { type:"tool_use", name:"Bash", input:{command:"hidden shell command"} },
      { type:"text", text:"I delegated the test. api_key=synthetic-secret" },
      { type:"tool_use", name:"Agent", input:{subagent_type:"test engineer",prompt:"Verify idempotency."} },
    ]),
    claude(project, "user", [{ type:"tool_result", content:"hidden tool stdout" }]),
  ]);
  const result = await collect(project,{files:[a],since:"2026-01-01"});
  assert.equal(result.bundle.sessions.length,1);
  assert.deepEqual(result.bundle.sessions[0].turns.map(turn=>turn.role),["user","assistant"]);
  assert.deepEqual(result.bundle.sessions[0].delegations,[{ agent:"agent-1", role:"test engineer", task:"Verify idempotency." }]);
  assert.match(result.json,/\[redacted\]/);
  for (const value of ["hidden", "synthetic-secret", project, "native-id"]) assert.ok(!result.json.includes(value));
});
test("rejects other and mixed scopes including path-prefix lookalikes", async t => {
  const { project, other, log } = await setup(t);
  const a=await log("other", [claude(other,"user","other project")]);
  const b=await log("mixed", [meta(project,"root"),event("user_message","must not export"),{type:"turn_context",payload:{cwd:other}}]);
  const c=await log("unknown", [claude(undefined,"user","no provenance")]);
  const d=await log("prior", [claude(project,"user","prior conversation")]);
  const result=await collect(project,{files:[a,b,c,d],since:"2026-02-01"});
  assert.equal(result.bundle.sessions.length,0);
  assert.equal(result.rejected.length,4);
  assert.doesNotMatch(result.json,/other project|must not export|no provenance|prior conversation/);
});
test("links selected Codex child to parent, without exporting source IDs or duplicate protocol copies", async t => {
  const { project, log } = await setup(t);
  const root=await log("1-root",[meta(project,"private-parent"),event("user_message","What breaks if retried twice?"),
    {type:"response_item",payload:{type:"message",role:"user",content:[{type:"input_text",text:"internal context excluded"}]}}]);
  const child=await log("2-child",[meta(project,"private-child",{parent_thread_id:"private-parent",agent_role:"reviewer"}),event("agent_message","A retry exposes a duplicate write.")]);
  const result=await collect(project,{files:[root,child]});
  assert.equal(result.bundle.sessions[0].turns.length,1);
  assert.equal(result.bundle.sessions[1].parent,"session-1");
  assert.equal(result.bundle.sessions[1].role,"reviewer");
  assert.doesNotMatch(result.json,/private-parent|private-child|internal context/);
  const alone=await collect(project,{files:[child]});
  assert.equal(alone.bundle.sessions[0].parent,null);
});
test("CLI previews without upload or saving; export refuses workspace writes and overwrite", async t => {
  const { temp, project, log }=await setup(t);
  const file=await log("ok",[claude(project,"user","Visible question")]);
  const output=execFileSync(process.execPath,[new URL("collector.mjs",import.meta.url).pathname.replace(/^\/(?=[A-Za-z]:)/,""),"--project",project,"--file",file],{encoding:"utf8"});
  assert.equal(JSON.parse(output).sessions[0].turns[0].text,"Visible question");
  const result=await collect(project,{files:[file]});
  await assert.rejects(saveExport(project,join(project,"private.json"),result.json),/outside/);
  const name=join(temp,"approved.json");
  await saveExport(project,name,result.json);
  assert.equal(await readFile(name,"utf8"),result.json);
  await assert.rejects(saveExport(project,name,result.json),{code:"EEXIST"});
});
test("does not follow a linked project directory or linked JSONL file", async t => {
  const { temp, project, other, log }=await setup(t);
  const link=join(project,"linked");
  await symlink(other,link,process.platform==="win32"?"junction":"dir");
  const file=await log("via-link",[claude(link,"user","this is outside")]);
  const result=await collect(project,{files:[file]});
  assert.equal(result.bundle.sessions.length,0);
  assert.equal(result.rejected.length,1);
  await assert.rejects(collect(project,{folder:link}),/linked folders/);
});

test("imports a matching Grok Build session and refuses mixed IDs and relocated or external sessions", async t => {
  const { temp, project, other, log } = await setup(t);
  const row = (sessionId, sessionUpdate, text) => ({
    timestamp: 1767441600, method: "session/update",
    params: { sessionId, update: { sessionUpdate, content: { type: "text", text } } },
  });
  const summary = join(temp, "summary.json");
  const data = { info: { id: "grok-test", cwd: project } };
  await writeFile(summary, JSON.stringify(data));
  const valid = [row("grok-test", "user_message_chunk", "Show the "), row("grok-test", "user_message_chunk", "test."),
    row("grok-test", "agent_thought_chunk", "not visible"), row("grok-test", "agent_message_chunk", "Passed.")];
  const updates = await log("updates", valid);
  const result = await collect(project, { files: [updates] });
  assert.equal(result.bundle.sessions[0].tool, "Grok Build");
  assert.deepEqual(result.bundle.sessions[0].turns.map(turn => turn.text), ["Show the test.", "Passed."]);
  assert.doesNotMatch(result.json, /not visible|grok-test/);
  await log("updates", [...valid, row("other-id", "user_message_chunk", "Private")]);
  assert.equal((await collect(project, { files: [updates] })).bundle.sessions.length, 0);
  await log("updates", valid);
  for (const bad of [{ ...data, cwd_generation: 1 }, { ...data, parent_session_id: "parent" }, { info: { ...data.info, cwd: other } }]) {
    await writeFile(summary, JSON.stringify(bad));
    assert.equal((await collect(project, { files: [updates] })).bundle.sessions.length, 0);
  }
});

test("labels T3 Code and Antigravity excerpts as candidate-selected and discards unapproved fields", async t => {
  const { temp, project } = await setup(t);
  const file = join(temp, "excerpt.json");
  const first = { role:"user", text:"Exercise prompt" };
  await writeFile(file, JSON.stringify({ format:"hiretool-selected-excerpt-v1", turns:[first], system:"not shared" }));
  const result = await collect(project, { excerpts:["t3-code", "antigravity"].map(tool => ({ tool, file })) });
  assert.deepEqual(result.bundle.sessions.map(({tool,scope}) => [tool,scope]), [
    ["T3 Code","candidate-selected"], ["Antigravity","candidate-selected"],
  ]);
  assert.doesNotMatch(result.json, /not shared|excerpt\.json/);
  const printed = execFileSync(process.execPath, [new URL("collector.mjs", import.meta.url).pathname.replace(/^\/(?=[A-Za-z]:)/,""),
    "--project", project, "--excerpt", "antigravity", file], { encoding:"utf8" });
  assert.equal(JSON.parse(printed).sessions[0].turns[0].text, first.text);
});

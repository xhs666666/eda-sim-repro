import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyHandoff } from "../verify-handoff.mjs";
import { compareLadder } from "../tools/ladder-bench.mjs";
import { reduceProject } from "../src/reduce.mjs";

const fixture = name => fileURLToPath(new URL("../evidence/" + name + "/", import.meta.url));
function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), "repro-min-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
test("all subsets preserve the original multi-metric verdict, even on historical handoffs", async () => {
  const { minimum } = await verifyHandoff(fixture("multi-criteria/adaptive"), { audit: true });
  assert.equal(minimum.total, 32);
  assert.equal(minimum.feasible, 2);
  assert.equal(minimum.minimumParts, 8);
  assert.deepEqual(minimum.best, [["R38"]]);
  assert.equal(minimum.gap, 0);
  const r41 = minimum.subsets.find(s => String(s.removed) === "R41");
  assert.ok(Math.abs(r41.maxDeviationDb - 0.027106996) < 1e-8);
  assert.deepEqual(r41.changed, ["shape"]);
  assert.equal(r41.feasible, false);
});
test("a verified handoff can still be larger than necessary", async () => {
  const { minimum } = await verifyHandoff(fixture("ladder-comparison/ladder-loads/topology"), { audit: true });
  assert.equal(minimum.gap, 2);
  assert.equal(minimum.feasible, 8);
  assert.deepEqual(minimum.best, [["R38","R41","R65"]]);
});
test("reject replay if a different measurement or prior result was supplied", async t => {
  const root = scratch(t), replyDirectory = join(root,"replies");
  cpSync(fixture("multi-criteria/adaptive"), replyDirectory, {recursive:true});
  const input = join(replyDirectory, "model-turn-2-input.txt");
  writeFileSync(input, readFileSync(input,"utf8").replace('"samples": 201','"samples": 101'));
  await assert.rejects(compareLadder({ mode:"replay", target:join(root,"replay"), replyDirectory, caseId:"ladder-criteria" }), /回放输入/);
});
test("a passing baseline cannot be labeled a reproduced failure", async t => {
  const {comparison} = await compareLadder({mode:"rules",target:join(scratch(t),"pass"),caseId:"ladder-loads",settings:{ minDb:-100 }});
  assert.ok(comparison.outcomes.every(o=>!o.reproduced && o.attempts===0));
});
test("new three-stage case independently rechecks all shunts and detects an edited minimum", async t => {
  const root = join(scratch(t),"run");
  const report = await reduceProject({ caseId:"ladder-three", audit:true, order:"R91" },root);
  assert.equal(report.minimum.total, 256);
  assert.equal(report.minimum.subsets.length, 256);
  assert.equal(report.baseline.parts.length, 14);
  assert.ok(report.minimum.gap > 0);
  assert.equal((await verifyHandoff(root)).minimum.minimumParts,report.minimum.minimumParts);
  report.minimum.minimumParts++;
  writeFileSync(join(root,"result.json"),JSON.stringify(report));
  await assert.rejects(verifyHandoff(root),/最小规模/);
});

test("workbench replays without live inference and exports independently auditable evidence", async t => {
  const { handle } = await import("../studio.mjs");
  const { unzipSync } = await import("fflate");
  const { Readable } = await import("node:stream");
  const root = scratch(t);
  const request = async (url, input) => {
    const req = Readable.from(input ? [JSON.stringify(input)] : []);
    req.method = input ? "POST" : "GET";
    req.url = url;
    req.headers = { host:"127.0.0.1:" + (process.env.REPRO_STUDIO_PORT ?? 4317), "content-type":"application/json" };
    const res = { writeHead(status) { this.status=status; }, end(data) { this.data=data; } };
    await handle(req,res);
    return res;
  };
  const invalid = await request("/api/run", {strategy:"replay", caseId:"ladder-three"});
  assert.equal(invalid.status,422);
  const response = await request("/api/run", {strategy:"replay", caseId:"ladder-criteria", audit:true});
  const result = JSON.parse(response.data);
  assert.equal(response.status,200,result.error);
  assert.equal(result.comparison.mode,"replay");
  assert.deepEqual(result.comparison.outcomes.map(o=>o.simulations),[4,4,2]);
  assert.deepEqual(result.comparison.modelBenefit,{ruleStrategy:"topology",partsSaved:0,simulationsSaved:2});
  assert.equal(result.minimum.minimumParts,8);
  const zip = await request("/api/results/" + result.id + "/evidence.zip");
  const entries = unzipSync(zip.data);
  assert.ok(entries["model-turn-2-input.txt"] && entries["model-turn-2-reply.json"]);
  for (const [name,bytes] of Object.entries(entries)) {
    mkdirSync(join(root,name,".."),{recursive:true});
    writeFileSync(join(root,name),bytes);
  }
  const verified = await verifyHandoff(root);
  assert.equal(verified.minimum.gap,0);
  assert.equal(verified.manifestFilesVerified,Object.keys(entries).length-1);
  const alternate = await request("/api/minimum/" + result.id,{});
  assert.equal(alternate.status,200,alternate.data);
  const next = JSON.parse(alternate.data);
  assert.notEqual(next.id,result.id);
  assert.equal(next.finalParts,8);
  const project = await request("/api/results/" + next.id + "/project.zip");
  assert.ok(unzipSync(project.data)["reproduction/trial-1.eprj3"]);
});

test("the minimum is a separate editable project, leaving the original strategy intact", async t => {
  const { exportMinimum } = await import("../src/export-minimum.mjs");
  const source = fixture("ladder-comparison/ladder-loads/topology");
  const old = readFileSync(join(source,"result.json"));
  const dest = join(scratch(t),"minimum");
  const { report, verified } = await exportMinimum(source,dest);
  assert.equal(report.finalPartCount,6);
  assert.equal(verified.minimum.gap,0);
  assert.equal(verified.handoff.passives,6);
  assert.equal(verified.handoff.failed,true);
  assert.ok(existsSync(join(dest,report.selected)));
  assert.deepEqual(readFileSync(join(source,"result.json")),old);
});

test("single-stage workshop examples also allow a checked minimum", async t => {
  const root = scratch(t);
  for (const id of ["mixed-branches","lost-measurement","remove-branch","keep-load","band-drift"]) {
    const report = await reduceProject({caseId:id,audit:true},join(root,id));
    assert.ok(report.minimum.total >= 2);
  }
});

test("replay cannot silently skip all model turns after a threshold change", async t => {
  await assert.rejects(compareLadder({mode:"replay",target:join(scratch(t),"pass"),caseId:"ladder-loads",settings:{ minDb:-100 }}),/回放输入/);
});

test("equal size designs prioritize joint margin, even when the first or smallest-gain entry loses",async()=>{
  const {rankMinima}=await import("../src/minimum.mjs");
  const measurement={toleranceDb:0.1,phaseToleranceDeg:0.2};
  const row=(ref,gain,phase)=>({feasible:true,removed:[ref],maxDeviationDb:gain,phase:{delta:phase}});
  const subsets=[row("R4",0.01,0.18),row("R3",0.05,0.08),row("R2",0.04,0.10),
    {...row("R1",0,0),feasible:false},{...row("R0",0,0),removed:[]}];
  const result=rankMinima({measurement,subsets,best:[["R4"],["R3"],["R2"]]});
  assert.deepEqual(result.map(r=>r.removed[0]),["R2","R3","R4"]);
  assert.deepEqual(result.map(r=>r.ratio),[0.5,0.5,0.9]);
  const zero=rankMinima({measurement:{toleranceDb:0,phaseToleranceDeg:0},subsets:[row("R1",0,0)],best:[["R1"]]});
  assert.equal(zero[0].ratio,0);
});

test("a relabeled nonminimum trial cannot masquerade as an exhaustive result without its audit",async t=>{
  const root=scratch(t);
  const {unzipSync}=await import("fflate");
  const files=unzipSync(readFileSync("evidence/import-091/series.zip"));
  for(const [name,bytes] of Object.entries(files)) {
    if(name==="manifest.json") continue;
    mkdirSync(join(root,name,".."),{recursive:true});
    writeFileSync(join(root,name),bytes);
  }
  const report=JSON.parse(readFileSync(join(root,"result.json")));
  report.planSource="exhaustive";
  delete report.steps;
  delete report.minimum;
  writeFileSync(join(root,"result.json"),JSON.stringify(report));
  await assert.rejects(verifyHandoff(root),/未达到最小规模/);
});

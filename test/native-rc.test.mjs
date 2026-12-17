import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { reduceProject } from "../src/reduce.mjs";
import { verifyHandoff } from "../verify-handoff.mjs";
import { readSweep } from "../src/sweep-check.mjs";
import { validateMeasurement } from "../src/acceptance.mjs";
import { exportMinimum } from "../src/export-minimum.mjs";

const sample = [
  "* LCEDA NGSPICE CIRCUIT: Synthetic RC",
  "VV_SIGNAL VIN GND PULSE(0 0 0 1n 1n 1 2) AC 1 0",
  "RR1 VIN VOUT 10k", "CC1 VOUT GND 100n", "RR2 VIN 0 2MEG", "RR3 VOUT GND 1k",
  ".ac DEC 200 1 10000", ".end", "",
].join("\n");
const settings = { input:"VIN", output:"VOUT", hz:1000, minDb:-18, toleranceDb:0.1 };
function setup(t) {
  const root = mkdtempSync(join(tmpdir(),"rc-native-"));
  t.after(()=>rmSync(root,{force:true,recursive:true}));
  const project = join(root,"input.cir");
  writeFileSync(project,sample);
  return {project,root,work:join(root,"run")};
}
test("DEC export survives reduction, handoff and a new minimum with original source", async t => {
  const {project,work,root} = setup(t);
  const report = await reduceProject({...settings,project,audit:true}, work);
  assert.equal(report.source.type,"spice-ac");
  assert.deepEqual(report.accepted,["R2"]);
  assert.equal(report.minimum.total,4);
  assert.equal(report.baseline.parts.find(p=>p.ref==="R2").value,"2000000");
  assert.equal(report.measurement.sweep.points,801);
  const rows = readSweep(work,"original");
  assert.equal(rows.length,801);
  assert.ok(Math.abs(rows[200][0]-10)<1e-8);
  assert.ok(Math.abs(report.original.db+22.05)<0.01);
  assert.equal((await verifyHandoff(work)).sourceVerified,true);
  const dest = join(root,"min");
  await exportMinimum(work,dest);
  assert.equal((await verifyHandoff(dest)).sourceVerified,true);
  assert.equal(readFileSync(project,"utf8"),sample);
  writeFileSync(join(work,"source.cir"),sample.replace("10k","12k"));
  await assert.rejects(verifyHandoff(work),/来源/);
});
test("linear export retains the native grid and forbids alternate sweep, model and missing nodes", async t => {
  const {project,work} = setup(t);
  writeFileSync(project,sample.replace("DEC 200 1 10000","LIN 101 100 2100"));
  const input={...settings,project};
  await assert.rejects(reduceProject({...input,sweep:{startHz:500,stopHz:1500,points:201}},work),/扫频/);
  await assert.rejects(reduceProject(input,work,undefined,async()=>{}),/模型/);
  await assert.rejects(reduceProject({...input,output:"LOST"},work),/端口|路径|测点/);
  assert.equal(existsSync(work),false);
  const report = await reduceProject(input,work);
  assert.equal(report.measurement.sweep.points,101);
  assert.equal(report.steps[0].sweep.samples,101);
});
test("raw decks cannot add commands, ambiguous devices, unsupported sources or change topology silently", async t => {
  const {project,work} = setup(t);
  for (const bad of [
    sample.replace(".end",".include extra.lib\n.end"),sample+"R4 VIN 0 1k",
    sample.replace("AC 1 0","AC 2 0"),sample.replace("CC1","LL1"),
    sample.replace("RR3","R2"),sample.replace("RR1","RR1A"),
    sample.replace("100n","0"),sample.replace("10k","10k;bad"),
    sample.replace("VIN GND PULSE","VIN VOUT PULSE"), sample.replace("DEC 200","DEC 900"),
    sample.replace("1 10000","1 9500"),sample.replace("RR3 VOUT","RR3 UNKNOWN"),
  ]) {
    writeFileSync(project,bad);
    await assert.rejects(reduceProject({...settings,project},work));
    assert.equal(existsSync(work),false);
  }
});
test("decade checks require exact frequencies and a consistent sample count", () => {
  const sweep={scale:"dec",pointsPerDecade:20,startHz:1,stopHz:10000,points:81};
  assert.equal(validateMeasurement({...settings,sweep}).length,1);
  assert.throws(()=>validateMeasurement({...settings,hz:1001,sweep}));
  assert.throws(()=>validateMeasurement({...settings,sweep:{...sweep,points:80}}));
  assert.throws(()=>validateMeasurement({...settings,sweep:{...sweep,scale:"log"}}));
});

test("native CSV comparison checks phase, gain and every frequency independently", async () => {
  const { compareNativeCsv } = await import("../src/native-wave.mjs");
  const points = [{frequencyHz:1,gainDb:-5,phaseDeg:179},{frequencyHz:10,gainDb:-8,phaseDeg:-170}];
  const csv = ["dataset,trace,x,y", ...["VIN","VOUT"].flatMap(net=>["gain","phase"].flatMap(field=>
    points.map(p=>'1,"v('+net+') '+field+'",'+p.frequencyHz+','+(net==="VIN"?0:field==="gain"?p.gainDb:p.phaseDeg))))].join("\n");
  const compare = text=>compareNativeCsv(text,points,settings);
  assert.equal(compare(csv).passed,true);
  assert.equal(compare(csv.replace(",-170",",190")).passed,true);
  assert.equal(compare(csv.replace(",-170",",-171")).passed,false);
  assert.equal(compare(csv.replace(",-8",",-7")).passed,false);
  assert.throws(()=>compare(csv.replace(",10,-8",",12,-8")));
  assert.throws(()=>compare(csv.split("\n").slice(0,-1).join("\n")));
  assert.throws(()=>compare(csv.replace(",1,-5",",1,")));
});

test("host requires the same project, simulation page and export before a single explicit push", async () => {
  const { runOnPage } = await import("../tools/native-session.mjs");
  const target={projectUuid:"a".repeat(32),documentUuid:"b".repeat(16)};
  const doc={uuid:target.documentUuid,parentProjectUuid:target.projectUuid,documentType:8};
  let current=doc, sent=[], onExport=()=>{}, netlist=sample;
  const eda={
    dmt_SelectControl:{getCurrentDocumentInfo:async()=>current},
    sch_ManufactureData:{getSimulationNetlistFile:async()=>{onExport();return {text:async()=>netlist};}},
    sch_SimulationEngine:{pushData:(...args)=>sent.push(args)},
  };
  const result=await runOnPage(eda,{...target,action:"capture"});
  assert.equal(result.netlist,sample);
  const payload={...target,action:"push",netlist:sample,points:Array.from({length:21},(_,i)=>({frequencyHz:i+1,gainDb:-1,phaseDeg:0}))};
  current={...doc,documentType:1};
  await assert.rejects(runOnPage(eda,payload));
  current={...doc,parentProjectUuid:"d".repeat(32)};
  await assert.rejects(runOnPage(eda,payload));
  current=doc;
  onExport=()=>{current={...doc,uuid:"c".repeat(16)};};
  await assert.rejects(runOnPage(eda,payload));
  current=doc;
  onExport=()=>{};
  netlist=sample+"\n";
  await assert.rejects(runOnPage(eda,payload));
  netlist=sample;
  assert.equal(sent.length,0);
  const receipt=await runOnPage(eda,payload);
  assert.equal(receipt.displayVerified,false);
  assert.equal(sent.length,1);
  assert.equal(sent[0][0],"SIMULATION_RESULT");
});

test("push uses recomputed baseline points and never retries an uncertain event", async t => {
  const {sessionCommand}=await import("../tools/native-session.mjs");
  const {root,work}=setup(t);
  const capture=join(root,"page");
  const args=["cli","session","a".repeat(32),"b".repeat(16),capture];
  await sessionCommand(["capture",...args],async()=>({netlist:sample}));
  const result=await reduceProject({...settings,project:join(capture,"export.cir")},work);
  assert.deepEqual(result.accepted,["R2"]);
  let attempts=0;
  const send=async (_cli,_session,request)=>{
    attempts++;
    assert.equal(request.points.length,801);
    assert.equal(request.netlist,sample);
    assert.ok(Math.abs(request.points[600].gainDb-result.original.db)<1e-8);
    throw new Error("uncertain");
  };
  await assert.rejects(sessionCommand(["push",args[0],"new",...args.slice(2),work],send),/会话/);
  assert.equal(attempts,0);
  await assert.rejects(sessionCommand(["push",...args,work],send),/uncertain/);
  await assert.rejects(sessionCommand(["push",...args,work],send),/EEXIST/);
  assert.equal(attempts,1);
});

test("a dropped source declaration cannot silently downgrade verification", async t => {
  const {work,project}=setup(t);
  const report=await reduceProject({...settings,project},work);
  report.source={type:"sample"};
  writeFileSync(join(work,"result.json"),JSON.stringify(report));
  await assert.rejects(verifyHandoff(work),/来源/);
});

test("working directory for local netlist input stays outside the public examples", async t => {
  const {handle}=await import("../studio.mjs");
  const {Readable}=await import("node:stream");
  const {unzipSync}=await import("fflate");
  const {project}=setup(t);
  const request=async (url,input)=>{
    const req=Readable.from(input?[JSON.stringify(input)]:[]);
    req.method=input?"POST":"GET";
    req.headers={host:"127.0.0.1:"+(process.env.REPRO_STUDIO_PORT??4317),"content-type":"application/json"};
    req.url=url;
    const res={writeHead(status){this.status=status;},end(bytes){this.data=bytes;}};
    await handle(req,res);
    return res;
  };
  assert.equal((await request("/api/run",{...settings,project,strategy:"model"})).status,422);
  const run=await request("/api/run",{...settings,project});
  assert.equal(run.status,200,run.data);
  const result=JSON.parse(run.data);
  const files=unzipSync((await request("/api/results/"+result.id+"/evidence.zip")).data);
  assert.equal(Buffer.from(files["source.cir"]).toString(),sample);
  assert.ok(JSON.parse(Buffer.from(files["manifest.json"])).entries.some(e=>e.path==="source.cir"));
});

test("CLI compares a real solver run to an independent analytic RC transfer on every log point", t=>{
  const {root}=setup(t);
  const project=join(root,"calculated.cir");
  writeFileSync(project,"* Analytical check\nRR1 in n0 4700\nCC1 n0 GND 470n\nV1 in 0 AC 1\n.ac dec 200 1 10000\n.end\n");
  const csv=join(root,"reference.csv");
  const rows=["trace,x,y"];
  for (let i=0;i<=800;i++) {
    const f=10**(i/200), w=2*Math.PI*f*4700*470e-9;
    rows.push('"v(in) gain",'+f+',0','"v(in) phase",'+f+',0',
      '"v(n0) gain",'+f+','+(-10*Math.log10(1+w*w)),
      '"v(n0) phase",'+f+','+(-Math.atan(w)*180/Math.PI));
  }
  writeFileSync(csv,rows.join("\n"));
  const run=label=>spawnSync(process.execPath,["tools/import-ac.mjs",project,"examples/native-rc/filter.json",join(root,label),csv],{encoding:"utf8",cwd:fileURLToPath(new URL("..",import.meta.url))});
  const first=run("valid");
  assert.equal(first.status,0,first.stderr);
  const summary=JSON.parse(first.stdout);
  assert.equal(summary.comparison.passed,true);
  assert.equal(summary.comparison.samples,801);
  assert.equal(summary.baseline.failed,false);
  rows[rows.length-1]='"v(n0) phase",10000,0';
  writeFileSync(csv,rows.join("\n"));
  const changed=run("different");
  assert.equal(changed.status,1,changed.stderr);
  assert.equal(JSON.parse(changed.stdout).comparison.passed,false);
});

test("desktop readback targets the selected minimum even without step history",async()=>{
  const {readbackTargets}=await import("../src/eda-targets.mjs");
  const baseline={project:"original/original.eprj3"},selected="trial-1/trial-1.eprj3";
  assert.deepEqual(readbackTargets({baseline,selected,planSource:"exhaustive"},true).map(([name])=>name),["original","trial-1"]);
  assert.deepEqual(readbackTargets({baseline,selected:baseline.project},true).map(([name])=>name),["original"]);
  assert.throws(()=>readbackTargets({baseline,selected:"../other.eprj3"},true));
});

import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {tmpdir} from "node:os";
import {reduceProject} from "../src/reduce.mjs";
import {verifyHandoff} from "../verify-handoff.mjs";
import {exportMinimum} from "../src/export-minimum.mjs";
import {readSweep,compareSweeps} from "../src/sweep-check.mjs";

const project=resolve("examples/native-rc/phase-guard.cir");
const settings={project,input:"DRIVE",output:"SENSE",hz:1000,minDb:-18,toleranceDb:0.1,phaseToleranceDeg:0.2};
function temp(t) {
  const path=mkdtempSync(join(tmpdir(),"phase-import-"));
  t.after(()=>rmSync(path,{recursive:true,force:true}));
  return path;
}

test("a gain-only near miss is rejected by both trial and independent phase enumeration",async t=>{
  const root=temp(t), dir=join(root,"run");
  const r=await reduceProject({...settings,audit:true},dir);
  assert.deepEqual(r.accepted,["R12"]);
  const load=r.steps.find(s=>s.ref==="R30");
  assert.ok(load.sweep.passed && load.phase.delta>0.2 && load.phase.delta<0.3);
  assert.match(load.reason,/相位/);
  assert.equal(r.minimum.feasible,2);
  assert.deepEqual(r.minimum.best,[["R12"]]);
  assert.equal(readSweep(dir,"original")[0].length,3);
  const exported=await exportMinimum(dir,join(root,"exported"));
  assert.equal(exported.verified.phase.delta,0);
  const wave=join(dir,"trial-2-waveform.csv");
  const original=readFileSync(wave,"utf8");
  writeFileSync(wave,original.replace(/(\n1,[^,]+,)[^\n]+/,(_,prefix)=>prefix+"99.1"));
  await assert.rejects(verifyHandoff(dir),/相位|曲线|复算/);
  writeFileSync(wave,original);
  const changed=structuredClone(r);
  assert.equal(changed.minimum.strategy,undefined);
  changed.minimum.feasible++;
  writeFileSync(join(dir,"result.json"),JSON.stringify(changed));
  await assert.rejects(verifyHandoff(dir),/最小规模记录/);
  r.steps[1].phase.delta=0;
  writeFileSync(join(dir,"result.json"),JSON.stringify(r));
  await assert.rejects(verifyHandoff(dir),/相位|复算/);
});
test("phase comparisons wrap at 180 degrees and reject missing columns",()=>{
  const before=[[1,0,179.95],[2,0,0]], after=[[1,0,-179.95],[2,0,0]];
  const r=compareSweeps(before,after,0.1,0.2);
  assert.ok(Math.abs(r.phase.delta-0.1)<1e-9);
  assert.throws(()=>compareSweeps(before,[[1,0],[2,0]],0.1,0.2));
});

import {Readable} from "node:stream";
import {handle} from "../studio.mjs";
import {unzipSync} from "fflate";
const host="127.0.0.1:"+(process.env.REPRO_STUDIO_PORT??4317);
async function request(url,body) {
  const req=Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]);
  Object.assign(req,{url,method:body?"POST":"GET",headers:{host,origin:"http://"+host,"content-type":"application/json"}});
  const res={writeHead(code){this.code=code},end(data){this.data=data}};
  await handle(req,res);
  return res;
}
const upload={name:"相位测试.cir",base64:readFileSync(project).toString("base64")};
test("file inspection infers both ports and preserves bytes without model or path fallback",async t=>{
  const inspected=await request("/api/inspect",{upload});
  assert.equal(inspected.code,200,inspected.data);
  const info=JSON.parse(inspected.data);
  assert.deepEqual([info.input,info.output,info.hz,info.sweep.points],["DRIVE","SENSE",1000,201]);
  for(const extra of [{strategy:"model"},{project},{caseId:"decision-080"},{strategy:"replay"}])
    assert.equal((await request("/api/run",{upload,...extra})).code,422);
  const {project:ignored,...measurement}=settings;
  const run=await request("/api/run",{upload,...measurement,strategy:"sensitivity",audit:true});
  assert.equal(run.code,200,run.data);
  const r=JSON.parse(run.data);
  t.after(()=>rmSync(new URL("../runs/studio/"+r.id,import.meta.url),{recursive:true,force:true}));
  assert.deepEqual(r.steps.map(s=>s.ranking.length),[2,1]);
  assert.equal(r.steps[0].ranking[1].ok,false);
  const files=unzipSync((await request("/api/results/"+r.id+"/evidence.zip")).data);
  assert.deepEqual(Buffer.from(files["source.cir"]),readFileSync(project));
  assert.equal(Buffer.from(files["trial-2-waveform.csv"]).toString().split("\n")[0],"frequency_hz,gain_db,phase_deg");
});
test("inspection rejects malformed files, nonpassive directives and excessively large payloads",async()=>{
  for(const file of [{...upload,name:"../test.cir"},{...upload,base64:"!!!!"},
    {...upload,base64:Buffer.alloc(65537).toString("base64")},
    {...upload,base64:Buffer.from("* invalid\n.include inputs\n.end").toString("base64")}])
    assert.equal((await request("/api/inspect",{upload:file})).code,422);
});

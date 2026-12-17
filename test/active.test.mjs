import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { analyze, verifyTrace, vendorTemplate, verifyProject } from "../src/active.mjs";

const trace = () => JSON.parse(readFileSync(new URL("../evidence/active-070/trace-0.json",import.meta.url)));
test("Reject missing samples, mixed configurations, diagnostics and unverified models",()=>{
  for (const alter of [
    t=>t.traces[0].points.pop(), t=>t.traces[1].points[4][0]+=1,
    t=>t.traces[2].points[22][1]=null, t=>t.errors.push("solver error"),
    t=>t.modelSha256="other", t=>t.compatMode="default", t=>t.mask=1,
    t=>t.traces[0].points[3][1]+=0.001, t=>t.warnings=[]
  ]) {
    const t=trace(); alter(t);
    assert.throws(()=>verifyTrace(t,0));
  }
  assert.throws(()=>vendorTemplate(4));
  assert.throws(()=>vendorTemplate(-1));
});
test("Sallen-Key replay keeps the load and feedback, and checks both saved projects",async()=>{
  const dir=join(mkdtempSync(join(tmpdir(),"active-")),"run");
  const result=await analyze(dir);
  assert.equal(result.status,"review_required");
  assert.equal(result.combinations.length,4);
  assert.deepEqual(result.selected.removed,["R3"]);
  assert.equal(result.combinations[0].ideal.failed,false);
  assert.equal(result.combinations[0].vendor.failed,true);
  assert.equal(result.combinations[2].accepted,false);
  assert.equal(result.combinations[0].samples,201);
  assert.equal(verifyProject(dir,"original",0).pins,22);
  assert.equal(verifyProject(dir,"selected",1).pins,20);
  await assert.rejects(()=>analyze(dir));
  const file=join(dir,"selected/sch/Schematic1/P1.esch2");
  const s=readFileSync(file,"utf8");
  writeFileSync(file,s.replaceAll("24000","23000"));
  assert.throws(()=>verifyProject(dir,"selected",1));
});

test("Studio active replay ships both editable projects, pinned receipts and independently repeatable AC results",async t=>{
  const {handle}=await import("../studio.mjs");
  const {Readable}=await import("node:stream");
  const {unzipSync}=await import("fflate");
  const {mkdirSync,rmSync}=await import("node:fs");
  const {dirname}=await import("node:path");
  const {verifyHandoff}=await import("../verify-handoff.mjs");
  const request=async(url,input)=>{
    const req=Readable.from(input?[JSON.stringify(input)]:[]);
    req.method=input?"POST":"GET";
    req.headers={host:"127.0.0.1:"+(process.env.REPRO_STUDIO_PORT??4317),"content-type":"application/json"};
    req.url=url;
    const res={writeHead(status){this.status=status;},end(data){this.data=data;}};
    await handle(req,res);
    return res;
  };
  const sample={caseId:"active-070"};
  for(const extra of [{strategy:"model"},{project:"foo.cir"},{hz:50},{order:"R5"}]){
    assert.equal((await request("/api/run",{...sample,...extra})).status,422);
  }
  const response=await request("/api/run",sample);
  assert.equal(response.status,200,String(response.data));
  const result=JSON.parse(response.data);
  const url="/api/results/"+result.id+"/";
  const selected=unzipSync((await request(url+"project.zip")).data);
  assert.ok(selected["selected/selected.eprj3"]);
  const files=unzipSync((await request(url+"evidence.zip")).data);
  const dir=mkdtempSync(join(tmpdir(),"active-zip-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  for (const [name,bytes] of Object.entries(files)) {
    const path=join(dir,name);
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,bytes);
  }
  const verified=await verifyHandoff(dir);
  assert.ok(verified.verified);
  assert.equal(verified.status,"review_required");
  assert.equal(verified.warnings.length,3);
  assert.equal(verified.manifestFilesVerified,Object.keys(files).length-1);
  assert.equal(result.combinations[2].warningsMatch,false);
  assert.equal(result.combinations[1].vendor.maxPhaseDeg,0);
  assert.ok(result.combinations[2].vendor.maxPhaseDeg>150);
  assert.equal(result.combinations[2].vendor.failed,false);
  assert.equal(result.combinations[3].accepted,false);
  assert.deepEqual(result.handoff.ercWarnings.map(w=>w.id),["W002"]);
  assert.equal(result.handoff.layoutScore,100);
  assert.deepEqual(selected["selected/sch/Schematic1/P1.esch2"],files["selected/sch/Schematic1/P1.esch2"]);
  writeFileSync(join(dir,"trace-0.json"),files["trace-2.json"]);
  await assert.rejects(()=>verifyHandoff(dir),/清单/);
  rmSync(join(dir,"manifest.json"));
  await assert.rejects(()=>verifyHandoff(dir),/Unverified/);
  writeFileSync(join(dir,"trace-0.json"),files["trace-0.json"]);
  const report=JSON.parse(Buffer.from(files["result.json"]));
  report.status="passed";
  writeFileSync(join(dir,"result.json"),JSON.stringify(report));
  await assert.rejects(()=>verifyHandoff(dir),/comparison/);
});

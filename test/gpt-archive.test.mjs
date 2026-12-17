import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync,readFileSync,writeFileSync,mkdirSync} from "node:fs";
import {dirname,join} from "node:path";
import {tmpdir} from "node:os";
import {Readable} from "node:stream";
import {unzipSync} from "fflate";
import {loadTrial} from "../gpt-archive.mjs";
import {handle} from "../studio.mjs";
import {verifyHandoff,buildEvidenceManifest} from "../verify-handoff.mjs";

function temporary(t) {
  const dir=mkdtempSync(join(tmpdir(),"sim-replay-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}
async function request(url,input) {
  const req=Readable.from(input?[JSON.stringify(input)]:[]);
  req.method=input?"POST":"GET";
  req.headers={host:"127.0.0.1:"+(process.env.REPRO_STUDIO_PORT??4317),"content-type":"application/json"};
  req.url=url;
  const res={writeHead(status){this.status=status},end(data){this.data=data}};
  await handle(req,res);
  return res;
}
test("GPT archive pins the historical prompt, model, answer and decisions",()=>{
  const trial=loadTrial();
  assert.equal(trial.model.vendor,"OpenAI");
  for(const file of ["prompt.txt","gpt/model.json","gpt/reply.json","gpt/benchmark.json"])
    assert.throws(()=>loadTrial(path=>path===file?"changed":readFileSync(join("evidence/model-benchmark",path))),/不一致/);
});
test("Recorded model plans cannot be mixed with live calls, uploads or user overrides",async()=>{
  for(const extra of [{strategy:"model"},{caseId:"gpt-D"},{project:"ignored"},{order:"R1"},{hz:888},{upload:{}}])
    assert.equal((await request("/api/run",{caseId:"gpt-A",...extra})).status,422);
});
for(const label of ["A","B","C"]) test("Rerun recorded "+label+" and verify exported evidence",async t=>{
  const response=await request("/api/run",{caseId:"gpt-"+label});
  assert.equal(response.status,200,String(response.data));
  const result=JSON.parse(response.data);
  const trial=loadTrial();
  assert.equal(result.model.liveCalls,0);
  assert.equal(result.model.label,label);
  assert.equal(result.model.reason,trial.plans[label].reason);
  assert.deepEqual(result.steps.map(s=>s.ref),trial.plans[label].order);
  const step=result.steps.at(-1);
  if(label==="A") {
    assert.deepEqual(result.accepted,["R2"]);
    assert.equal(result.steps.find(s=>s.ref==="R3").decision,"rejected");
    assert.equal(result.current.db.toFixed(4),"-22.0542");
  } else if(label==="B") {
    assert.equal(step.sweep.atHz,500);
    assert.equal(step.sweep.maxDeviationDb.toFixed(4),"0.3001");
    assert.equal(step.decision,"rejected");
  } else {
    assert.equal(step.decision,"protected");
    assert.equal(result.simulations,1);
    assert.equal(step.waveform,undefined);
  }
  const url="/api/results/"+result.id+"/";
  const files=unzipSync((await request(url+"evidence.zip")).data);
  const dest=temporary(t);
  for(const [name,data] of Object.entries(files)) {
    const file=join(dest,name);
    mkdirSync(dirname(file),{recursive:true});
    writeFileSync(file,data);
  }
  assert.deepEqual(JSON.parse(readFileSync(join(dest,"model-reply.json"))),trial.plans);
  assert.deepEqual(JSON.parse(readFileSync(join(dest,"model.json"))),trial.model);
  assert.deepEqual(JSON.parse(readFileSync(join(dest,"benchmark.json"))),trial.benchmark);
  assert.equal((await verifyHandoff(dest)).verified,true);
  const project=unzipSync((await request(url+"project.zip")).data);
  assert.ok(Object.values(project).some(data=>Buffer.from(data).equals(files[result.selected])));
  writeFileSync(join(dest,"model-reply.json"),"{}");
  await assert.rejects(verifyHandoff(dest));
  delete files["manifest.json"];
  files["model-reply.json"]=Buffer.from("{}");
  writeFileSync(join(dest,"manifest.json"),buildEvidenceManifest(files));
  await assert.rejects(verifyHandoff(dest),/GPT 原始存档/);
});

test("One DeepSeek review sends a fixed exercise and verifies a different order",async t=>{
  const {reviewSample}=await import("../src/deepseek-review.mjs");
  const dest=join(temporary(t),"run");
  let count=0;
  const result=await reviewSample("A",dest,"test-token",async(url,opts)=>{
    count++;
    assert.equal(url,"https://api.deepseek.com/chat/completions");
    assert.equal(opts.redirect,"error");
    assert.equal(opts.headers.authorization,"Bearer test-token");
    const request=JSON.parse(opts.body);
    assert.equal(JSON.parse(request.messages[1].content).label,"A");
    assert.equal(request.model,"deepseek-flash");
    assert.ok(!opts.body.includes("test-token"));
    const content=JSON.stringify({order:["R3","R2"],reason:"mock order"});
    return {ok:true,json:async()=>({model:"deepseek-flash",choices:[{message:{content}}]})};
  });
  assert.equal(count,1);
  assert.deepEqual(result.historical.order,["R2","R3"]);
  assert.deepEqual(result.steps.map(s=>s.ref),["R3","R2"]);
  assert.deepEqual(result.accepted,["R2"]);
  assert.ok(!JSON.stringify(result).includes("test-token"));
  writeFileSync(join(dest,"model-reply.json"),"{}");
  await assert.rejects(verifyHandoff(dest),/DeepSeek/);
});
test("DeepSeek never receives an override or a cross-origin request and never retries",async t=>{
  const {reviewSample}=await import("../src/deepseek-review.mjs");
  const dest=join(temporary(t),"run");
  const body={caseId:"gpt-A",strategy:"deepseek"};
  assert.equal((await request("/api/run",body)).status,403);
  assert.equal((await request("/api/run",{...body,order:"R2"})).status,422);
  let count=0;
  const fail=async()=>{count++;throw Error("key-secret")};
  await assert.rejects(reviewSample("D",dest,"key-secret",fail));
  await assert.rejects(reviewSample("A",dest,"",fail));
  assert.equal(count,0);
  await assert.rejects(reviewSample("A",dest,"key-secret",fail),error=>!error.message.includes("key-secret"));
  assert.equal(count,1);
});

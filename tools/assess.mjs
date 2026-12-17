// A reproducibility check, never an assertion of live model identity.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {reduceProject} from "../src/reduce.mjs";
import {exportMinimum} from "../src/export-minimum.mjs";
import {verifyHandoff} from "../verify-handoff.mjs";
import {analyze} from "../src/branch-search.mjs";
import {compareSweeps,readSweep} from "../src/sweep-check.mjs";
const read=path=>JSON.parse(readFileSync(path,"utf8"));
const hash=path=>createHash("sha256").update(readFileSync(path)).digest("hex");
const bench=(...args)=>execFileSync(process.execPath,["tools/contest-bench.mjs",...args]);
const root="evidence/model-benchmark";
assert.deepEqual(bench("prompt"),readFileSync(join(root,"prompt.txt")));
mkdirSync("runs",{recursive:true});
const out=mkdtempSync(join("runs","assess-"));
console.log("复验目录",out);
const replay=[];
for(const key of ["gpt"]) {
  const src=join(root,key), dest=join(out,key);
  const archive=read(join(src,"benchmark.json"));
  const reply=join(src,"reply.json");
  bench("run",reply,dest);
  const current=read(join(dest,"benchmark.json"));
  assert.deepEqual(current.results,archive.results);
  assert.ok(current.passed && current.results.length===3);
  for(const {label} of current.results) {
    const stored=read(join(src,label,"result.json")), fresh=read(join(dest,label,"result.json"));
    assert.deepEqual(fresh.measurement,stored.measurement);
    assert.deepEqual(fresh.baseline.parts,stored.baseline.parts);
    assert.deepEqual(fresh.accepted,stored.accepted);
    assert.equal(fresh.selected,stored.selected);
    for(const [i,trial] of fresh.steps.entries()) {
      const old=stored.steps[i];
      assert.equal(trial.decision,old.decision);
      assert.equal(trial.ref,old.ref);
      if(trial.sweep) {
        assert.ok(Math.abs(trial.db-old.db)<1e-8);
        assert.ok(Math.abs(trial.sweep.maxDeviationDb-old.sweep.maxDeviationDb)<1e-8);
      }
    }
    assert.equal((await verifyHandoff(join(dest,label))).verified,true);
  }
  const identity=read(join(src,"model.json"));
  replay.push({mode:"historical-replay",identity,replySha256:hash(reply),
    historicalBuild:archive.buildSha256,...current});
  console.log(identity.model,"历史提议重放，工程复验 3/3");
}
const project="examples/native-rc/bandpass.cir";
const settings={project,input:"IN",output:"OUT",hz:1000,minDb:-9,toleranceDb:0.1,phaseToleranceDeg:0.2,
  checks:[{id:"lower",kind:"gain",label:"低频抑制",hz:10,maxDb:-7},{id:"center",kind:"gain",label:"通带增益",hz:100,minDb:-3},
          {id:"upper",kind:"gain",label:"高频抑制",hz:10000,maxDb:-45}]};
const trial=join(out,"trial"),compact=join(out,"compact");
const run=await reduceProject({...settings,strategy:"sensitivity",audit:true},trial);
const {report}=await exportMinimum(trial,compact);
const verified=await verifyHandoff(compact);
assert.equal(verified.sourceVerified,true);
assert.deepEqual([run.baseline.parts.length,run.finalPartCount,verified.handoff.passives],[16,13,11]);
const {minimum}=verified;
assert.deepEqual([minimum.total,minimum.feasible,minimum.samples,minimum.gap],[256,32,301,0]);
const {base,branches,search}=analyze(minimum,report.accepted,false);
assert.deepEqual(search,run.minimum.strategy);
const counter=minimum.subsets[base ^ (1<<minimum.refs.indexOf("R42"))];
assert.deepEqual(counter.changed,["lower"]);
assert.equal(counter.feasible,false);
const other=join(out,"three");
const three=await reduceProject({project:"examples/native-rc/three-stage.cir",input:"VIN",output:"VOUT",
  hz:1000,minDb:-30,toleranceDb:0.1,phaseToleranceDeg:0.2,strategy:"sensitivity",audit:true,
  checks:[{id:"low",kind:"gain",label:"低频",hz:100,minDb:-4.88}]},other);
const second=await verifyHandoff(other);
assert.deepEqual([second.minimum.total,second.minimum.feasible,second.minimum.minimumParts],[256,32,10]);
const secondary={total:second.minimum.total,feasible:second.minimum.feasible,minimumParts:second.minimum.minimumParts};
// Exercise the .eprj3 input path using the same public circuit, its original
// sweep settings and the removal order already verified by the exhaustive audit.
const importedProject=join(trial,run.baseline.project);
const inputSha256=hash(importedProject);
const eprj3Dir=join(out,"eprj3-roundtrip");
const roundtrip=await reduceProject({
  ...run.measurement,project:importedProject,order:report.accepted.join(" "),budget:report.accepted.length,
},eprj3Dir);
const roundtripVerified=await verifyHandoff(eprj3Dir);
assert.equal(roundtrip.source.type,"imported");
assert.equal(roundtrip.source.stamp.project,inputSha256);
assert.equal(hash(importedProject),inputSha256);
assert.deepEqual(roundtrip.accepted,report.accepted);
assert.equal(roundtripVerified.verified,true);
const states=checks=>checks.map(({id,status})=>[id,status]);
assert.deepEqual(states(roundtripVerified.handoffChecks),states(verified.handoffChecks));
const originalMatch=compareSweeps(readSweep(trial,"original"),readSweep(eprj3Dir,"original"),1e-8,1e-7);
const selectedSweep=roundtrip.selected.split("/")[0];
const selectedMatch=compareSweeps(readSweep(compact,report.selected.split("/")[0]),readSweep(eprj3Dir,selectedSweep),1e-8,1e-7);
assert.ok(originalMatch.passed && selectedMatch.passed);
const eprj3Roundtrip={
  input:join("trial",run.baseline.project),
  output:join("eprj3-roundtrip",roundtrip.selected),
  source:roundtrip.source.stamp,
  verified:roundtripVerified.verified,
  parts:[roundtrip.baseline.parts.length,roundtripVerified.handoff.passives],
  originalMatch,selectedMatch,
};
const summary={version:read("package.json").version,liveCalls:0,promptSha256:hash(join(root,"prompt.txt")),
  replay,eprj3Roundtrip,sourceSha256:hash(project),project:report.selected,baseline:verified.baseline,handoff:verified.handoff,
  verified:verified.verified,checks:verified.handoffChecks,sweep:verified.sweep,branches,counter,secondary,
  total:minimum.total,feasible:minimum.feasible,batches:minimum.batches};
writeFileSync(join(out,"summary.json"),JSON.stringify(summary,null,2)+"\n");
console.log("三级低通",secondary);
console.log("嘉立创 .eprj3 导入与交接复验", eprj3Roundtrip.parts.join(" → "), "件");
console.log("复验通过 · 16 → 13 → 11 件 · R42 拒删 · 32/256 组合格 · 在线请求 0 次",out);

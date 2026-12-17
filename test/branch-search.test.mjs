import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {unzipSync} from "fflate";
import {analyze,search} from "../src/branch-search.mjs";

function fixture(name) {
  return JSON.parse(Buffer.from(unzipSync(readFileSync("evidence/"+name+"/compact.zip"))["result.json"]));
}
test("bandpass comparisons share probes, keep the return out and expose the 10 Hz regression",()=>{
  const {minimum,accepted}=fixture("mixed-0100");
  const {base,branches,search:result}=analyze(minimum,accepted);
  assert.deepEqual(branches.filter(b=>b.kind==="required").map(b=>b.ref),["R22","R32","R42"]);
  assert.ok(!branches.some(b=>b.ref==="R1"));
  assert.equal(branches.filter(b=>b.kind==="free").length,5);
  const r42=minimum.subsets[base^(1<<minimum.refs.indexOf("R42"))];
  assert.deepEqual(r42.changed,["lower"]);
  assert.equal(r42.checks[1].status,"fail");
  assert.equal(result.unique,11);
  assert.deepEqual(result.models.map(m=>m.queries),[9,11,11]);
  for(const model of result.models) assert.deepEqual(model.removed,accepted);
});
test("a conditional branch is not classified as mandatory for tied minima",()=>{
  const {minimum,accepted}=fixture("import-091");
  const a=analyze(minimum,accepted);
  assert.equal(a.branches.find(b=>b.ref==="R32").kind,"conditional");
  assert.deepEqual(a.search.models.map(m=>m.rounds.find(t=>t.feasible).round),[3,1,1]);
  assert.notEqual(a.search.models[1].rounds[1].score,a.search.models[2].rounds[1].score);
  minimum.strategy=structuredClone(a.search);
  minimum.strategy.models[0].rounds[0].feasible=true;
  assert.throws(()=>analyze(minimum,accepted),/提议记录/);
  minimum.subsets.pop();
  assert.throws(()=>analyze(minimum,accepted),/不完整/);
});
test("initial acquisition sees only singleton masks and refuses unrelated results",()=>{
  const {minimum:m}=fixture("mixed-0100");
  const s=search(m.refs,m.measurement);
  const first=s.next().value;
  assert.deepEqual(first,[1,2,4,8,16,32,64,128]);
  const inputs=first.map(i=>m.subsets[i]);
  assert.deepEqual(s.next(inputs).value,[87]);
  assert.throws(()=>s.next([m.subsets[0]]),/不符/);
  const alternate=search(m.refs,m.measurement);
  alternate.next();
  const failed=inputs.map(r=>({...r,feasible:false}));
  assert.notDeepEqual(alternate.next(failed).value,[87]);
  assert.throws(()=>search(["R1","R1"],m.measurement).next(),/无效/);
});
test("zero tolerance and no shunts have finite, auditable results",()=>{
  const m={toleranceDb:0,phaseToleranceDeg:0};
  assert.equal(search([],m).next().value.unique,0);
  const s=search(["R2"],m);
  s.next();
  const out=s.next([{removed:["R2"],feasible:false,maxDeviationDb:1,phase:{delta:0}}]).value;
  for(const model of out.models) assert.deepEqual(model.removed,[]);
});

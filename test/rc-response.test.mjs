import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {readUpload,readNative} from "../src/native-rc.mjs";
import {bandEdges,checkResponse,matrixSweep} from "../src/rc-response.mjs";
import {stageMap} from "../src/ladder.mjs";
import {networkFor} from "../src/network.mjs";
import {reduceProject} from "../src/reduce.mjs";
import {readProject} from "../src/project-source.mjs";
import {verifyHandoff} from "../verify-handoff.mjs";

const project=resolve("examples/native-rc/bandpass.cir");
const source=readFileSync(project,"utf8");
const settings={input:"IN",output:"OUT",hz:1000,minDb:-9,toleranceDb:0.1,phaseToleranceDeg:0.2};
const inspect=text=>readUpload({name:"filter.cir",base64:Buffer.from(text).toString("base64")});
const near=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-9,actual+" vs "+expected);

test("recognizes a shuffled four-stage chain, reversed pins, and a fixed high-pass return",()=>{
  const {spec,parts}=inspect(source.split("\n").reverse().filter(s=>/^[RC]/.test(s))
    .reduce((s,line)=>s+line+"\n","* shuffled\nVin IN 0 AC 1\n")+".ac DEC 60 1 100000\n.end");
  assert.deepEqual(stageMap(spec.ladder).map(s=>[s.series,s.ground]),[["C1","R1"],["R2","C2"],["R3","C3"],["R4","C4"]]);
  assert.equal(spec.others.length,8);
  assert.ok(!spec.others.some(p=>p.id==="R1"));
  const data={measurement:settings,baseline:{parts},steps:[]};
  assert.ok(networkFor(data).nodes[1].branches[0].fixed);
  for(const ref of ["R1","C1","C2"]) assert.throws(()=>networkFor({...data,steps:[{ref,decision:"accepted"}]}),/可断开/);
});

test("ambiguous returns, bypasses, a fifth section and excess candidates fail closed",()=>{
  const small=source.replace("R42 OUT 0 330k\n","");
  for(const bad of [source.replace("R1 0 HP 47k",""),small.replace("R1 0 HP 47k","R1 0 HP 47k\nR9 HP 0 1meg"),
    small.replace("R1 0 HP 47k","C9 HP 0 47n"),small.replace("R41 OUT 0","R41 OUT HP"),
    source.replace("C1 HP IN","R7 HP IN").replace("R1 0 HP 47k","C1 HP 0 10n\nR1 0 HP 47k"),
    "* five\nV1 IN 0 AC 1\n"+Array.from({length:5},(_,i)=>"R"+i+" "+(i?"N"+i:"IN")+" N"+(i+1)+" 10k\nC"+i+" N"+(i+1)+" 0 10n").join("\n")+"\n.ac DEC 60 1 100000\n.end"])
    assert.throws(()=>inspect(bad));
});

test("matrix solver matches the high-pass corner and includes interstage loading",()=>{
  const circuit=body=>inspect("* RC\nV1 IN 0 AC 1\n"+body+"\n.ac DEC 60 1 100000\n.end").spec.ladder;
  const hp=circuit("C1 IN OUT 1u\nR1 OUT 0 1k");
  const fc=1/(2*Math.PI*1e-3);
  const [,db,phase]=matrixSweep(hp,[fc])[0];
  near(db,-10*Math.log10(2));near(phase,45);
  const cascade=circuit("C1 IN M 1u\nR1 M 0 1k\nR2 M OUT 1k\nC2 OUT 0 1u");
  // Equal R and C: H(s) = sRC / (1 + 3sRC + (sRC)^2).
  const [,mid,angle]=matrixSweep(cascade,[fc])[0];
  near(mid,-20*Math.log10(3));near(angle,0);
  const {parts,spec}=readNative(project,settings);
  const rows=matrixSweep(spec.ladder,[1,10,100,1000,10000]);
  checkResponse(parts,settings,rows);
  rows[1][2]+=0.01;
  assert.throws(()=>checkResponse(parts,settings,rows),/矩阵/);
});

test("band edges use a local bracket and never extrapolate beyond the sampled range",()=>{
  const rows=[[1,-6],[10,0],[100,-6]];
  near(bandEdges(rows,true).lowerHz,Math.sqrt(10));
  near(bandEdges(rows,true).upperHz,Math.sqrt(1000));
  near(bandEdges(rows,false).widthHz,49.5);
  assert.equal(bandEdges(rows.slice(1),true).lowerHz,null);
  assert.equal(bandEdges(rows.slice(0,2),true).widthHz,null);
});

test("filtered project round trip protects C1 and R1 and recomputes the response certificate",async t=>{
  const root=mkdtempSync(join(tmpdir(),"rc-mixed-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const run=join(root,"run");
  const r=await reduceProject({...settings,project,order:"C1 R1 R42 R11",budget:4},run);
  assert.deepEqual(r.steps.map(s=>s.decision),["protected","protected","rejected","accepted"]);
  assert.deepEqual(r.accepted,["R11"]);
  assert.equal(r.baseline.pinCount,34);
  const saved=readProject(join(run,r.selected),settings);
  assert.equal(saved.spec.ladder.returns[0].ref,"R1");
  assert.equal(r.original.response.samples,301);
  assert.ok(r.original.response.gainErrorDb<1e-8 && r.original.response.phaseErrorDeg<1e-7);
  assert.ok((await verifyHandoff(run)).verified);
  r.steps[2].response.band.upperHz+=5;
  writeFileSync(join(run,"result.json"),JSON.stringify(r));
  await assert.rejects(verifyHandoff(run),/通带/);
});

test("a pure high-pass can be verified even when every component is protected",async t=>{
  const root=mkdtempSync(join(tmpdir(),"rc-hp-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const net="* HP\nVin IN 0 AC 1\nR1 0 OUT 1k\nC1 IN OUT 10n\n.ac DEC 60 1 100000\n.end";
  const upload={name:"high-pass.cir",base64:Buffer.from(net).toString("base64")};
  const result=await reduceProject({...settings,upload,strategy:"sensitivity",audit:true},join(root,"run"));
  assert.equal(result.minimum.total,1);
  assert.equal(result.finalPartCount,2);
  assert.deepEqual(result.steps,[]);
  assert.equal(result.original.response.band.upperHz,null);
  assert.equal(result.original.response.band.widthHz,null);
});

test("four low-pass stages support a linear sweep without claiming a lower cutoff",async t=>{
  const root=mkdtempSync(join(tmpdir(),"rc-lp-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const net=source.replace("C1 HP IN 220n","R1 HP IN 4.7k").replace("R1 0 HP 47k","C1 0 HP 47n")
    .replace("DEC 60 1 100000","LIN 201 10 2010");
  const upload={name:"four-low.cir",base64:Buffer.from(net).toString("base64")};
  const result=await reduceProject({...settings,upload,budget:1},join(root,"run"));
  const response=result.original.response;
  assert.deepEqual(response.stages.map(s=>s.type),["low","low","low","low"]);
  assert.equal(response.band.lowerHz,null);
  assert.ok(response.band.upperHz>10 && response.band.upperHz<1000);
  assert.ok((await verifyHandoff(join(root,"run"))).verified);
});

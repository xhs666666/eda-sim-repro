import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {unzipSync} from "fflate";
import {readNative} from "../src/native-rc.mjs";
import {cases} from "../src/cases.mjs";
import {designFor} from "../src/active-project.mjs";
import {networkFor} from "../src/network.mjs";

function passive(name,steps=[]) {
  const {ladder,measurement}=cases[name];
  return {measurement,baseline:{parts:[...ladder.capacitors,...ladder.resistors,...ladder.backbone].reverse()},steps};
}

test("readback orders stages by pin connectivity even when ground or output is pin one",()=>{
  const network=networkFor(passive("ladder-three"));
  assert.deepEqual(network.nodes.map(n=>n.net),["VIN","S1","S2","VOUT"]);
  assert.deepEqual(network.series.map(p=>p.ref),["R11","R12","R13"]);
  assert.equal(network.nodes[1].branches.find(p=>p.ref==="R22").label,"2.2 MΩ");
  assert.equal(network.nodes[2].branches.find(p=>p.ref==="C2").label,"100 nF");
  assert.equal(network.nodes.flatMap(n=>n.branches).length,11);
});

test("imported AC branch states never carry a rejected or protected removal forward",()=>{
  const measurement={input:"VIN",output:"VOUT"};
  const {parts}=readNative("examples/native-rc/loaded.cir",measurement);
  const steps=[{ref:"R3",decision:"rejected"},{ref:"R2",decision:"accepted"},{ref:"R1",decision:"protected"}];
  const net=networkFor({baseline:{parts},measurement,steps});
  assert.deepEqual(net.open,[["R3"],["R2"],["R2"]]);
  assert.equal(net.nodes[0].branches[0].label,"2 MΩ");
  assert.equal(net.nodes[1].branches[0].label,"100 nF");
  assert.deepEqual(networkFor({baseline:{parts:parts.filter(p=>p.ref!=="R2")},measurement,steps:[]}).nodes[0].branches,[]);
  assert.throws(()=>networkFor({baseline:{parts},measurement,steps:[{ref:"R1",decision:"accepted"}]}));
});

test("an active filter uses independent masks and checks the whole feedback path",()=>{
  const {parts}=designFor("fixture",0);
  const nets=new Map();
  for(const part of parts) for(const [num,name] of Object.entries(part.pins)) {
    if(!nets.has(name)) nets.set(name,{name,pins:[]});
    nets.get(name).pins.push({ref:part.id,num});
  }
  const report={format:"active-070",baseline:{nets:[...nets.values()],opamp:"OPAx333",
    parts:parts.filter(p=>/^[RC]/.test(p.id)).map(p=>({ref:p.id,value:p.value}))},
    combinations:[[],["R3"],["R4"],["R3","R4"]].map(removed=>({removed}))};
  const net=networkFor(report);
  assert.deepEqual(net.open,[["R3"],["R4"],["R3","R4"]]);
  assert.equal(net.parts.C1.label,"100 nF");
  nets.get("VOUT").pins=nets.get("VOUT").pins.filter(p=>p.ref!=="U1"||p.num!=="4");
  assert.throws(()=>networkFor(report),/反馈/);
});

test("dual evidence maps each sibling to its own attempted removal list",()=>{
  const zip=unzipSync(readFileSync("evidence/decision-082/dual-rc-review.zip"));
  const report=JSON.parse(Buffer.from(zip["result.json"]));
  const net=networkFor(report);
  assert.deepEqual(net.open[0],["R11"]);
  assert.deepEqual(net.open[1],["R41"]);
  assert.deepEqual(net.open[8],["R11","R12","R21","R31","R41"]);
});

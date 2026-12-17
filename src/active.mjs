import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { buildProject, designFor, sha, verifyProject } from "./active-project.mjs";
import { solveAC } from "../repro.mjs";
import { transferPoints } from "./native-wave.mjs";
import { compareSweeps } from "./sweep-check.mjs";

export { verifyProject };
const measurement = {
  input:"in", output:"out", hz:1000, minDb:-45, toleranceDb:0.1, toleranceDeg:1,
  sweep:{startHz:1, stopHz:10000, pointsPerDecade:50, points:201, scale:"dec"},
};
const masks = [0,1,2,3];
const traceHashes = [
  "2a82a1a31dab627bc70b76c8bacdc2242fefdd92a94e14b8834ecd96321e598c",
  "013a0aa981c135a529fb43e6d228bde8673705434515d2ba1deba19237d57efc",
  "5181f672f21051fd1762e62802d96478ba318894f8ddc448699688c957de8178",
  "7d2ae1c848c291790fccf8b45396f1a144212fca47881c28e46185c06bc9317f",
];
const modelSha256 = "dc9b0b6e43c49621b585a8fb774f1d429b01fbae2d1cacf460791298180836b6";
const wrap = deg => ((deg+180)%360+360)%360-180;
const removed = mask => ["R3","R4"].filter((_,i)=>mask & (1<<i));
const csv = points => ["frequency_hz,gain_db", ...points.map(p=>[p.frequencyHz,p.gainDb].join(","))].join("\n")+"\n";
const gain = points => points.map(p=>[p.frequencyHz,p.gainDb]);

function deck(mask, ideal) {
  const {parts} = designFor("original",mask);
  const net = name => ({VIN:"in",VOUT:"out",GND:"0",VCC:"vcc",N1:"n1",N2:"n2"})[name];
  const amp = parts.find(p=>p.id==="U1");
  const ports = [3,4,5,2,1].map(num=>net(amp.pins[num]));
  if (ports[4]!==ports[1]) throw Error("Expected direct feedback");
  return [
    "Sallen-Key AC","VIN in 0 DC 1.65 AC 1","VCC vcc 0 DC 3.3",
    ...parts.filter(p=>/^[RC]/.test(p.id)).map(p=>
      [p.id,net(p.pins[1]),net(p.pins[2]),p.value.replace(/nF$/,"n")].join(" ")),
    ...(ideal ? ["Ebuf "+ports[4]+" 0 "+ports[0]+" 0 1"] : [
      "XU1 "+ports.join(" ")+" OPAx333",".temp 27",".options method=gear itl1=1000 itl2=1000","* INSERT_MODEL",
    ]),
    ".ac dec 50 1 10000",".save v(in) v(out)",".end","",
  ].join("\n");
}

export const vendorTemplate = mask => deck(mask,false);

function checkGrid(points) {
  if (points.length!==201 || points.some(({frequencyHz,gainDb,phaseDeg},i)=>
    ![frequencyHz,gainDb,phaseDeg].every(Number.isFinite) || Math.abs(frequencyHz/10**(i/50)-1)>1e-9)) {
    throw Error("Incomplete or invalid Sallen-Key AC grid");
  }
  return points;
}

// Pin the entire receipt, including the warning list and runtime, independently of the ZIP.
export function verifyTrace(trace,mask) {
  const template=vendorTemplate(mask);
  if (trace.mask!==mask || trace.compatMode!=="psa" || trace.modelSha256!==modelSha256 ||
      trace.templateSha256!==sha(template) || trace.errors.length || !trace.runtime.runtimeVerified ||
      sha(JSON.stringify(trace)+"\n")!==traceHashes[mask]) throw Error("Unverified OPAx333 trace "+mask);
  const vector = key => trace.traces.find(t=>t.name===key).points;
  const input=vector("v(in) gain"), phase=vector("v(in) phase"), output=vector("v(out) phase");
  return checkGrid(vector("v(out) gain").map(([frequencyHz,db],i)=>{
    if ([input,phase,output].some(v=>v.length!==201 || v[i][0]!==frequencyHz)) throw Error("Mismatched vectors");
    return {frequencyHz,gainDb:db-input[i][1],phaseDeg:wrap(output[i][1]-phase[i][1])};
  }));
}

// H(s) = 1 / [1 + (2R + s R² C1)(1/R4 + s C2)] for an ideal unity buffer.
async function solveIdeal(mask) {
  const points=checkGrid(transferPoints(await solveAC(deck(mask,true)),measurement));
  const r=24000, g=mask&2 ? 0 : 1e-6;
  for (const p of points) {
    const w=2*Math.PI*p.frequencyHz;
    const x=1+2*r*g-w*w*r*r*100e-9*47e-9;
    const y=w*(2*r*47e-9+r*r*100e-9*g);
    if (Math.abs(p.gainDb+20*Math.log10(Math.hypot(x,y)))>1e-7 ||
        Math.abs(wrap(p.phaseDeg+180*Math.atan2(y,x)/Math.PI))>1e-6) throw Error("Ideal AC solution disagrees with transfer function");
  }
  return points;
}

function assess(points,baseline) {
  const sweep=compareSweeps(gain(baseline),gain(points),measurement.toleranceDb);
  const deviations=points.map((p,i)=>Math.abs(wrap(p.phaseDeg-baseline[i].phaseDeg)));
  const maxPhaseDeg=Math.max(...deviations);
  const db=points[150].gainDb;
  return {db,failed:db<measurement.minDb,phaseDeg:points[150].phaseDeg,sweep,
    maxPhaseDeg,phaseAtHz:points[deviations.indexOf(maxPhaseDeg)].frequencyHz,
    withinTolerance:sweep.passed && maxPhaseDeg<=measurement.toleranceDeg};
}

async function evaluate(readTrace) {
  const combinations=[], files={};
  let baseVendor,baseIdeal,baseWarnings;
  for (const mask of masks) {
    const name="trace-"+mask+".json", bytes=readTrace(name);
    const trace=JSON.parse(bytes), points=verifyTrace(trace,mask);
    const idealPoints=await solveIdeal(mask);
    baseVendor ??= points;
    baseIdeal ??= idealPoints;
    baseWarnings ??= trace.warnings;
    const vendor=assess(points,baseVendor), ideal=assess(idealPoints,baseIdeal);
    const warningsMatch=isDeepStrictEqual(trace.warnings,baseWarnings);
    const accepted=vendor.failed && baseVendor[150].gainDb<measurement.minDb &&
      ideal.failed===(baseIdeal[150].gainDb<measurement.minDb) && warningsMatch &&
      vendor.withinTolerance && ideal.withinTolerance;
    const waveform=(mask ? "trial-"+mask : "original")+"-waveform.csv";
    files[waveform]=csv(points);
    files[name]=bytes;
    files["ideal-"+mask+".cir"]=deck(mask,true);
    files["ideal-"+mask+".csv"]=["frequency_hz,gain_db,phase_deg",
      ...idealPoints.map(p=>[p.frequencyHz,p.gainDb,p.phaseDeg].join(","))].join("\n")+"\n";
    files["vendor-"+mask+".template"]=vendorTemplate(mask);
    combinations.push({mask,removed:removed(mask),samples:points.length,ideal,vendor,waveform,
      modelSha256,traceSha256:traceHashes[mask],deckSha256:trace.deckSha256,
      warnings:trace.warnings,warningsMatch,accepted});
  }
  const selected=combinations.filter(c=>c.accepted).sort((a,b)=>b.removed.length-a.removed.length)[0];
  if (!selected || !combinations[0].accepted) throw Error("No reproducible baseline");
  return {combinations,selected,files};
}

function reportFor(evaluation,baseline,handoff) {
  return {format:"active-070", status:"review_required", measurement,baseline,handoff,
    vendorMode:"archived-psa",idealMode:"ngspice-ac-and-analytic",combinations:evaluation.combinations,
    selected:{mask:evaluation.selected.mask,removed:evaluation.selected.removed,project:handoff.project}};
}

export async function analyze(directory) {
  const dir=resolve(directory);
  mkdirSync(dirname(dir),{recursive:true});
  mkdirSync(dir);
  const evaluation=await evaluate(name=>readFileSync(new URL("../evidence/active-070/"+name,import.meta.url)));
  const baseline=buildProject(dir,"original",0);
  const handoff=buildProject(dir,"selected",evaluation.selected.mask);
  const report=reportFor(evaluation,baseline,handoff);
  for (const [name,bytes] of Object.entries(evaluation.files)) writeFileSync(join(dir,name),bytes);
  writeFileSync(join(dir,"result.json"),JSON.stringify(report,null,2)+"\n");
  return report;
}

export async function verifyActive(dir,report,requireFile) {
  const evaluation=await evaluate(name=>readFileSync(requireFile(name)));
  for (const [name,bytes] of Object.entries(evaluation.files)) {
    if (!readFileSync(requireFile(name)).equals(Buffer.from(bytes))) throw Error("Active evidence changed: "+name);
  }
  const check = (name,mask) => {
    requireFile(name+"/"+name+".eprj3");
    requireFile(name+"/sch/Schematic1/P1.esch2");
    const receipt=verifyProject(dir,name,mask);
    if (!isDeepStrictEqual(receipt,JSON.parse(readFileSync(requireFile(name+"-readback.json"))))) {
      throw Error("Active project readback changed");
    }
    return receipt;
  };
  const expected=reportFor(evaluation,check("original",0),check("selected",evaluation.selected.mask));
  if (!isDeepStrictEqual(expected,report)) throw Error("Active comparison or selection changed");
  return {verified:true,status:expected.status,selected:expected.selected,combinations:4,
    vendorMode:expected.vendorMode,warnings:expected.combinations[0].warnings};
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  if (process.argv.length!==3) throw Error("Usage: node src/active.mjs NEW_DIRECTORY");
  const report=await analyze(process.argv[2]);
  console.log(JSON.stringify({status:report.status,selected:report.selected,
    combinations:report.combinations.map(c=>({removed:c.removed,idealDb:c.ideal.db,vendorDb:c.vendor.db,
      maxDeviationDb:c.vendor.sweep.maxDeviationDb,maxPhaseDeg:c.vendor.maxPhaseDeg,accepted:c.accepted,warnings:c.warnings}))},null,2));
}

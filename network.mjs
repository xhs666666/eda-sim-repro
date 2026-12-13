import { analyze } from "./branch-search.mjs";
import { isDeepStrictEqual } from "node:util";
import { compareSweeps,parseSweep } from "./sweep-check.mjs";
import { rankMinima } from "./minimum.mjs";
import { identifyLadder, fixedShunts, stageMap } from "./ladder.mjs";
import { passiveValue } from "./project-source.mjs";
import { designFor } from "./active-project.mjs";

// A presentation model only. Original values in the handoff stay unmodified.
function component({ref,value}) {
  const unit=ref.startsWith("C")?"F":"Ω";
  const amount=passiveValue(value,unit);
  const scales=[[1e9,"G"],[1e6,"M"],[1e3,"k"],[1,""],[1e-3,"m"],[1e-6,"µ"],[1e-9,"n"],[1e-12,"p"]];
  const [factor,prefix]=scales.find(([scale])=>amount>=scale*(1-1e-12))??[1,""];
  const label=Number((amount/factor).toPrecision(6))+" "+prefix+unit;
  return {ref,label,value};
}

function activeNetwork({baseline,combinations}) {
  // Only draw this particular Sallen-Key layout after matching its input, rails and feedback.
  const template=designFor("reference",0).parts;
  const expected=template.flatMap(p=>Object.entries(p.pins).map(([num,net])=>[p.id,num,net]));
  const actual=baseline.nets.flatMap(n=>n.pins.map(pin=>[pin.ref,String(pin.num),n.name]));
  const parts=Object.fromEntries(baseline.parts.map(p=>[p.ref,component(p)]));
  if(!isDeepStrictEqual(expected.sort(),actual.sort()) || baseline.opamp!=="OPAx333" ||
      template.some(p=>/^[RC]/.test(p.id)&&parts[p.id]?.value!==p.value))
    throw Error("运放反馈、供电或元件与固定样板不匹配");
  return {kind:"active",parts,open:combinations.slice(1).map(c=>c.removed)};
}

function rcNetwork(report) {
  const dual=report.format==="decision-080";
  const ladder=dual ? report.ladder : identifyLadder([
    ...report.baseline.parts,{ref:"J1",pins:[report.measurement.input]},{ref:"J2",pins:[report.measurement.output]}
  ],report.measurement).ladder;
  const {levels,backbone,resistors}=ladder;
  const fixed=fixedShunts(ladder);
  const nodes=levels.map(net=>({
    net,branches:[...fixed,...resistors].filter(p=>p.pins.includes(net)).map(p=>({...component(p),fixed:fixed.includes(p)}))
  }));
  const adopted=[];
  const open=dual ? report.history.flatMap(row=>row.trials.map(trial=>trial.removed)) :
    report.steps.map(step=>{
      if(report.planSource==="exhaustive") return [...report.accepted];
      if(step.decision==="protected") return [...adopted];
      const attempted=[...adopted,step.ref];
      if(step.decision==="accepted") adopted.push(step.ref);
      return attempted;
    });
  return {kind:"rc",stages:stageMap(ladder),series:backbone.map(component),nodes,open};
}

export function networkFor(report) {
  const active=report.format==="active-070";
  const net=active ? activeNetwork(report) : rcNetwork(report);
  const removable=new Set(active?["R3","R4"]:net.nodes.flatMap(n=>n.branches)
    .filter(p=>!p.fixed && p.ref.startsWith("R")).map(p=>p.ref));
  for(const refs of net.open) {
    if(new Set(refs).size!==refs.length || refs.some(ref=>!removable.has(ref)))
      throw Error("试删记录与可断开的支路不一致");
  }
  if(report.minimum?.refs.length && report.measurement?.phaseToleranceDeg!==undefined) {
    if(report.minimum.refs.length!==removable.size || report.minimum.refs.some(ref=>!removable.has(ref)))
      throw Error("候选集合与工程不一致");
    net.analysis=analyze(report.minimum,report.accepted,false);
  }
  return net;
}

// The joint removal is one independently simulated design, never an extra
// greedy trial. Build the plotted deviations from the CSV the user receives.
export function minimumView(report,read) {
  const {measurement:m,accepted,minimum,current}=report;
  if(report.planSource!=="exhaustive" || minimum?.gap!==0) throw Error("缺少最小规模复验");
  const steps=[];
  if(accepted.length) {
    const waveform="trial-1-waveform.csv";
    const {phase,gainPassed,...sweep}=compareSweeps(parseSweep(read("original-waveform.csv")),
      parseSweep(read(waveform)),m.toleranceDb,m.phaseToleranceDeg);
    if(!sweep.passed) throw Error("最小方案的实测波形超出容差");
    if(phase) sweep.passed=gainPassed;
    steps.push({ref:"联合删减",decision:"accepted",db:current.db,checks:current.checks,
      sweep,phase,waveform,response:current.response,reason:"独立重建并复验，删去 "+accepted.join("、")});
  }
  const view={...report,steps,choices:rankMinima(minimum)};
  return {...view,network:networkFor(view)};
}

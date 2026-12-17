import { search, deleted } from "./branch-search.mjs";
import { solveAC } from "../repro.mjs";
import { evaluateAcceptance, compareAcceptance, sweepSettings, acCommand } from "./acceptance.mjs";
import { compareSweeps } from "./sweep-check.mjs";

// A batch shares only the ideal voltage source and ground. Internal nets and
// element names use numeric indices, never spelling derived from user labels.
export async function batch(spec, measurement, sets) {
  const { levels, backbone, capacitors, returns=[], resistors } = spec.ladder;
  const { points } = sweepSettings(measurement);
  const deck = ["RC subset verification", "Vin source 0 DC 0 AC 1"];
  const outputs = sets.map((removed, i) => {
    const node = n => n === "GND" ? "0" : n === levels[0] ? "source" : "b" + i + "n" + levels.indexOf(n);
    for (const part of [...backbone, ...capacitors, ...returns, ...resistors]) {
      if (!removed.includes(part.ref)) {
        deck.push([part.ref + "b" + i, ...part.pins.map(node), part.value].join(" "));
      }
    }
    return "v(" + node(measurement.output) + ")";
  });
  deck.push(acCommand(measurement), ".save v(source) " + outputs.join(" "), ".end", "");
  const result = await solveAC(deck.join("\n"));
  const vectors = new Map(result.data.map(v => [v.name.toLowerCase(),v.values]));
  const get = name => {
    const values = vectors.get(name);
    if (values?.length !== points) throw new Error("组合复算缺少完整波形 " + name);
    return values;
  };
  const freqs = get("frequency"), input = get("v(source)");
  const magnitude = v => Math.hypot(v.real,v.img);
  return outputs.map(name => get(name).map((sample,i) => {
    const row=[freqs[i].real,20*Math.log10(magnitude(sample)/magnitude(input[i]))];
    if(measurement.phaseToleranceDeg!==undefined) {
      const degrees=(Math.atan2(sample.img,sample.real)-Math.atan2(input[i].img,input[i].real))*180/Math.PI;
      row.push(((degrees+180)%360+360)%360-180);
    }
    return row;
  }));
}

export async function auditMinimum(project, measurement, removed, original, selected, learn=false) {
  const {spec, parts} = project;
  const refs = spec.ladder.resistors.map(p => p.ref).sort();
  const before = evaluateAcceptance(original,measurement);
  if (!before.failed || before.checks?.some(c => c.status === "invalid")) {
    throw new Error("只有已确认超差且参考有效的基线才能核对最小规模");
  }
  if (refs.length > 8 || new Set(removed).size !== removed.length || removed.some(r=>!refs.includes(r))) {
    throw new Error("候选超出旁路核对范围");
  }
  const total = 2 ** refs.length;
  const subsets = [];
  const chosen = [...removed].sort().join(",");
  const batchSize = 16;
  let batches=0, strategy;
  async function measure(masks) {
    batches++;
    const sets=masks.map(mask=>deleted(refs,mask));
    const waves = await batch(spec,measurement,sets);
    for (const [i,drop] of sets.entries()) {
      const rows = waves[i];
      const sweep = compareSweeps(original,rows,measurement.toleranceDb,measurement.phaseToleranceDeg);
      const after = evaluateAcceptance(rows,measurement);
      const acceptance = compareAcceptance(before,after);
      const feasible = acceptance.passed && sweep.passed;
      const witness = !drop.length ? original : drop.join(",") === chosen ? selected : null;
      if (witness && (!feasible || !compareSweeps(witness,rows,1e-8,sweep.phase?1e-8:undefined).passed)) {
        throw new Error("组合复算与单独复算不符，无法确认最小规模");
      }
      subsets[masks[i]]={
        removed:drop, feasible, db:after.db, maxDeviationDb:sweep.maxDeviationDb,
        ...(sweep.phase?{phase:sweep.phase}:{}),
        atHz:sweep.atHz, changed:acceptance.changes.map(c=>c.id),
        ...(after.checks ? { checks:after.checks.map(({id,status,db})=>({id,status,db})) } : {}),
      };
    }
    return masks.map(mask=>subsets[mask]);
  }
  if(learn && refs.length && measurement.phaseToleranceDeg!==undefined) {
    const engine=search(refs,measurement);
    let step=engine.next();
    while(!step.done) step=engine.next(await measure(step.value));
    strategy=step.value;
  }
  const pending=Array.from({length:total},(_,i)=>i).filter(mask=>!subsets[mask]);
  for(let start=0;start<pending.length;start+=batchSize) await measure(pending.slice(start,start+batchSize));
  if (!project.unchanged()) throw new Error("组合复算期间工程发生变化");
  const valid = subsets.filter(c=>c.feasible);
  const maximum = Math.max(...valid.map(c=>c.removed.length));
  return {
    format:"rc-shunt-minimum/1", source:project.stamp, measurement, refs,
    total, batches, ...(strategy?{strategy}:{}), feasible:valid.length, samples:original.length,
    minimumParts:parts.length-maximum, gap:maximum-removed.length,
    best:valid.filter(c=>c.removed.length===maximum).map(c=>c.removed), subsets,
  };
}

// A local look-ahead uses the same accepted circuit for every candidate in one round.
// Rank feasible changes first, then minimize the larger fraction of either tolerance.
export async function screenBranches(spec,measurement,baseline,adopted,remaining) {
  const refs=[...remaining].sort();
  const ladder={...spec.ladder};
  for(const key of ["backbone","resistors","capacitors"]) {
    ladder[key]=[...ladder[key]].sort((a,b)=>a.ref.localeCompare(b.ref,"en"));
  }
  const waves=await batch({ladder},measurement,refs.map(ref=>[...adopted,ref]));
  const before=evaluateAcceptance(baseline,measurement);
  const fraction=(value,limit)=>limit?value/limit:value?Infinity:0;
  const candidates=waves.map((rows,i)=>{
    const s=compareSweeps(baseline,rows,measurement.toleranceDb,measurement.phaseToleranceDeg);
    const ok=s.passed && compareAcceptance(before,evaluateAcceptance(rows,measurement)).passed;
    const ratio=Math.max(fraction(s.maxDeviationDb,s.toleranceDb),fraction(s.phase.delta,s.phase.limit));
    return {ref:refs[i],ok,db:Number(s.maxDeviationDb.toFixed(8)),deg:Number(s.phase.delta.toFixed(8)),
      ratio:Number.isFinite(ratio)?Number(ratio.toFixed(8)):null};
  });
  return candidates.sort((a,b)=>Number(b.ok)-Number(a.ok)||
    (a.ratio??Infinity)-(b.ratio??Infinity)||a.ref.localeCompare(b.ref,"en"));
}

// Compare equal-size feasible designs on the same scale. Ignore machine noise
// in the ratios before using the sorted component names as a final tie-break.
export function rankMinima({measurement,subsets,best}) {
  const count=best[0].length;
  const fraction=(delta,limit)=>limit===0 ? (delta===0?0:Infinity) : delta/limit;
  const choices=subsets.filter(row=>row.feasible && row.removed.length===count).map(row=>{
    const gain=fraction(row.maxDeviationDb,measurement.toleranceDb);
    const phase=measurement.phaseToleranceDeg===undefined ? 0 : fraction(row.phase.delta,measurement.phaseToleranceDeg);
    const ratio=Math.max(gain,phase);
    if(!Number.isFinite(ratio)||ratio>1||ratio<0) throw Error("最小方案超出验收条件");
    return {removed:row.removed,ratio:Number(ratio.toFixed(10))};
  });
  return choices.sort((a,b)=>a.ratio-b.ratio||a.removed.join(",").localeCompare(b.removed.join(","),"en"));
}

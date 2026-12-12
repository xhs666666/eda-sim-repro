import { solveAC } from "./repro.mjs";
import { evaluateAcceptance, compareAcceptance, sweepSettings } from "./acceptance.mjs";
import { compareSweeps } from "./sweep-check.mjs";

// A batch shares only the ideal voltage source and ground. Internal nets and
// element names use numeric indices, never spelling derived from user labels.
async function batch(spec, measurement, sets) {
  const { levels, backbone, capacitors, resistors } = spec.ladder;
  const { startHz, stopHz, points } = sweepSettings(measurement);
  const deck = ["RC subset verification", "Vin source 0 DC 0 AC 1"];
  const outputs = sets.map((removed, i) => {
    const node = n => n === "GND" ? "0" : n === levels[0] ? "source" : "b" + i + "n" + levels.indexOf(n);
    for (const part of [...backbone, ...capacitors, ...resistors]) {
      if (!removed.includes(part.ref)) {
        deck.push([part.ref + "b" + i, ...part.pins.map(node), part.value].join(" "));
      }
    }
    return "v(" + node(measurement.output) + ")";
  });
  deck.push([".ac lin",points,startHz,stopHz].join(" "), ".save v(source) " + outputs.join(" "), ".end", "");
  const result = await solveAC(deck.join("\n"));
  const vectors = new Map(result.data.map(v => [v.name.toLowerCase(),v.values]));
  const get = name => {
    const values = vectors.get(name);
    if (values?.length !== points) throw new Error("组合复算缺少完整波形 " + name);
    return values;
  };
  const freqs = get("frequency"), input = get("v(source)");
  const magnitude = v => Math.hypot(v.real,v.img);
  return outputs.map(name => get(name).map((sample,i) =>
    [freqs[i].real,20 * Math.log10(magnitude(sample) / magnitude(input[i]))]));
}

export async function auditMinimum(project, measurement, removed, original, selected) {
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
  for (let offset = 0; offset < total; offset += batchSize) {
    const sets = Array.from({ length:Math.min(batchSize,total-offset) }, (_,i) =>
      refs.filter((_,bit) => (offset+i) & (1 << bit)));
    const waves = await batch(spec,measurement,sets);
    for (const [i,drop] of sets.entries()) {
      const rows = waves[i];
      const sweep = compareSweeps(original,rows,measurement.toleranceDb);
      const after = evaluateAcceptance(rows,measurement);
      const acceptance = compareAcceptance(before,after);
      const feasible = acceptance.passed && sweep.passed;
      const witness = !drop.length ? original : drop.join(",") === chosen ? selected : null;
      if (witness && (!feasible || !compareSweeps(witness,rows,1e-8).passed)) {
        throw new Error("组合复算与单独复算不符，无法确认最小规模");
      }
      subsets.push({
        removed:drop, feasible, db:after.db, maxDeviationDb:sweep.maxDeviationDb,
        atHz:sweep.atHz, changed:acceptance.changes.map(c=>c.id),
        ...(after.checks ? { checks:after.checks.map(({id,status,db})=>({id,status,db})) } : {}),
      });
    }
  }
  if (!project.unchanged()) throw new Error("组合复算期间工程发生变化");
  const valid = subsets.filter(c=>c.feasible);
  const maximum = Math.max(...valid.map(c=>c.removed.length));
  return {
    format:"rc-shunt-minimum/1", source:project.stamp, measurement, refs,
    total, batches:Math.ceil(total/batchSize), feasible:valid.length, samples:original.length,
    minimumParts:parts.length-maximum, gap:maximum-removed.length,
    best:valid.filter(c=>c.removed.length===maximum).map(c=>c.removed), subsets,
  };
}

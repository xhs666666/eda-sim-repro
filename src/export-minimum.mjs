import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { rankMinima } from "./minimum.mjs";
import { readProject } from "./project-source.mjs";
import { buildCircuit, simulate } from "../repro.mjs";
import { verifyHandoff } from "../verify-handoff.mjs";
import { compareSweeps, readSweep, phaseHeader } from "./sweep-check.mjs";

export async function exportMinimum(source, target) {
  const {minimum,source:origin} = await verifyHandoff(source, {audit:true});
  if (!minimum) throw new Error("原工程没有可复现的超差");
  const {measurement} = minimum;
  const {removed:accepted}=rankMinima(minimum)[0];
  const input = readProject(join(source,"original","original.eprj3"),measurement);
  if (input.stamp.schematic !== minimum.source.schematic || input.stamp.project !== minimum.source.project) {
    throw new Error("核验后的基线已变化");
  }
  mkdirSync(target);
  const baseline = buildCircuit(input.spec,target,"original");
  const original = await simulate(baseline,measurement,target,"original");
  const candidate = accepted.length ? buildCircuit(input.spec,target,"trial-1",accepted) : baseline;
  const current = accepted.length ? await simulate(candidate,measurement,target,"trial-1") : original;
  if (!input.unchanged() || !compareSweeps(readSweep(source,"original"),readSweep(target,"original"),1e-8,measurement.phaseToleranceDeg===undefined?undefined:1e-8).passed) {
    throw new Error("重建基线与原始工程不一致");
  }
  if (origin) copyFileSync(join(source,"source.cir"),join(target,"source.cir"));
  const report = {
    ...(measurement.phaseToleranceDeg===undefined?{}:{waveformHeader:phaseHeader}),
    planSource:"exhaustive", selectionRule:"lowest-peak-ratio", source:origin ?? input.stamp, measurement, baseline, original, current,
    accepted, selected:candidate.project, finalPartCount:candidate.parts.length,
  };
  const save = () => writeFileSync(join(target,"result.json"), JSON.stringify(report,null,2)+"\n");
  save();
  const verified = await verifyHandoff(target,{audit:true});
  if (!verified.minimum || verified.minimum.gap !== 0 || verified.minimum.minimumParts !== minimum.minimumParts) {
    throw new Error("重建工程未达到最小规模");
  }
  report.minimum = verified.minimum;
  save();
  return {report,verified};
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.length !== 4) throw new Error("用法 node src/export-minimum.mjs 证据目录 新目录");
  const {report} = await exportMinimum(process.argv[2],process.argv[3]);
  console.log("最小方案", join(process.argv[3],report.selected), "保留件数",report.finalPartCount);
}

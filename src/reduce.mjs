import { fixedShunts } from "./ladder.mjs";
import { screenBranches } from "./minimum.mjs";
import { readNative, readUpload, matchNative } from "./native-rc.mjs";
import { verifyHandoff } from "../verify-handoff.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cases } from "./cases.mjs";
import { buildCircuit, simulate } from "../repro.mjs";
import { readProject } from "./project-source.mjs";
import { circuitRoles } from "./schematic.mjs";
import { checkSavedSweeps, phaseHeader, readSweep } from "./sweep-check.mjs";
import { compareAcceptance, validateMeasurement } from "./acceptance.mjs";

function getMeasurement(body, fallback) {
  const value = {
    input: body.input?.trim() || fallback.input,
    output: body.output?.trim() || fallback.output,
    hz: body.hz ?? fallback.hz, minDb: body.minDb ?? fallback.minDb,
    toleranceDb: body.toleranceDb ?? fallback.toleranceDb,
  };
  for (const key of ["checks", "sweep","phaseToleranceDeg"]) {
    const setting = body[key] !== undefined ? body[key] : fallback[key];
    if (setting !== undefined) value[key] = setting;
  }
  return value;
}

export async function reduceProject(body, work, propose, choose) {
  const path=typeof body.project==="string" && body.project.trim();
  const upload=Object.hasOwn(body,"upload");
  if(upload && (body.project!==undefined || body.caseId!==undefined)) throw Error("只能指定一个工程来源");
  const custom=upload||path;
  const sample = Object.hasOwn(cases, body.caseId) ? cases[body.caseId] : cases["mixed-branches"];
  const measurement = getMeasurement(body, custom ? cases["mixed-branches"].measurement : sample.measurement);
  const native = upload || path && /\.cir$/i.test(path);
  if ((custom && propose) || (native && choose)) throw new Error("本地工程不发给模型");
  const imported=upload ? readUpload(body.upload,measurement) : path ? (native?readNative:readProject)(path,measurement) : null;
  if (native) measurement.sweep=imported.sweep;
  validateMeasurement(measurement);
  if (!imported && [measurement.input, measurement.output].join(",") !== "VIN,VOUT") {
    throw new Error("自建案例使用 VIN 和 VOUT；使用其他网络名时，请载入实际工程");
  }
  const spec = imported?.spec ?? sample;
  const role = circuitRoles(spec);
  const branches = spec.others ?? [spec.other].filter(Boolean);
  const plan = body.order?.trim().split(/[,，\s]+/).filter(Boolean) ?? [];
  if ((propose || choose) && plan.length) {
    throw new Error("模型运行不能同时指定手工顺序，请使用公开样板");
  }
  const screening=body.strategy==="sensitivity";
  if(screening && (!imported || plan.length || propose || choose || measurement.phaseToleranceDeg===undefined))
    throw Error("幅相预筛仅用于启用相位验收且未指定顺序的本地工程");
  const protectedRefs = spec.ladder
    ? new Set([...spec.ladder.backbone, ...fixedShunts(spec.ladder)].map(part => part.ref))
    : new Set([role.resistor, role.capacitor]);
  const byInput = (a, b) => Number(b.from === role.input) - Number(a.from === role.input);
  const tieBreak = (a, b) => a.id.localeCompare(b.id, "en", { numeric: true });
  const branchOrder = [...branches].sort((a, b) => byInput(a, b) ||
    (body.strategy === "heuristic" ? b.value - a.value || tieBreak(a, b) : spec.ladder ? tieBreak(a, b) : 0));
  const defaultOrder = body.caseId === "lost-measurement" && !custom
    ? [role.resistor] : branchOrder.map(part => part.id);
  const budget = body.budget ?? (spec.ladder?.levels.length > 2 ? 3 : 6);
  if (!Number.isInteger(budget) || budget < 1 || budget > 6) throw new Error("试删预算须为 1 至 6 次");
  const allowed = new Set([...protectedRefs, ...branches.map(part => part.id)]);
  function validateOrder(order) {
    if (order.length > 6 || new Set(order).size !== order.length || order.some(ref => !allowed.has(ref))) {
      throw new Error("试删计划含重复或无法识别的位号（每次最多六步）");
    }
  }
  validateOrder(plan);

  mkdirSync(work);
  const baseline = buildCircuit(spec, work, "original");
  if (native) {
    matchNative(imported,baseline);
    writeFileSync(join(work,"source.cir"),imported.bytes);
  }
  const original = await simulate(baseline, measurement, work, "original");
  if (original.checks?.some(check => check.status === "invalid")) {
    throw new Error("原工程含失效的参考增益，无法建立可复现的验收基线");
  }
  const model = propose && original.failed
    ? await propose({ measurement, originalDb: original.db, parts: baseline.parts }, work)
    : null;
  const order = model?.order ?? (plan.length ? plan : defaultOrder.slice(0, budget));
  validateOrder(order);
  const steps = [], accepted = [], modelTurns = [];
  let selected = baseline.project, current = original;
  if (original.failed) {
    const baseRows=screening?readSweep(work,"original"):null;
    const remaining = new Set(branches.map(part => part.id));
    const count = Math.min(budget, choose ? remaining.size : order.length);
    for (let index = 0; index < count; index++) {
      let ref = order[index], ranking;
      if(screening) {
        ranking=await screenBranches(spec,measurement,baseRows,accepted,remaining);
        ref=ranking[0].ref;
        remaining.delete(ref);
      }
      if (choose) {
        const proposal = await choose({
          measurement, baselineDb: original.db, currentDb: current.db,
          topology: baseline.parts.filter(part => !accepted.includes(part.ref)),
          remaining: [...remaining].sort(),
          remainingBudget: budget - index,
          ...(original.checks ? { baselineChecks: original.checks, currentChecks: current.checks } : {}),
          previous: steps.map(({ ref, decision, db, sweep, acceptance }) => ({ ref, decision, db, sweep, acceptance })),
        }, work, index + 1);
        if (typeof proposal?.reason !== "string" || (proposal.ref !== "" && !remaining.has(proposal.ref))) {
          throw new Error("模型返回了超出候选范围的位号");
        }
        modelTurns.push(proposal);
        ref = proposal.ref;
        if (!ref) break;
        remaining.delete(ref);
      }
      if (protectedRefs.has(ref)) {
        steps.push({ ref, decision: "protected", reason: "触及主信号通路或受测滤波器，保留当前工程" });
        continue;
      }
      const name = `trial-${index + 1}`;
      const circuit = buildCircuit(spec, work, name, [...accepted, ref]);
      const result = await simulate(circuit, measurement, work, name);
      const delta = result.db - original.db;
      const {phase,gainPassed,...sweep}=checkSavedSweeps(work,name,measurement.toleranceDb,measurement.phaseToleranceDeg);
      if(phase) sweep.passed=gainPassed;
      const acceptance = compareAcceptance(original, result);
      const retained = acceptance.passed && sweep.passed && (!phase||phase.passed);
      if (retained) {
        accepted.push(ref);
        selected = circuit.project;
        current = result;
      }
      steps.push({
        ...(ranking?{ranking}:{}), ...(result.response?{response:result.response}:{}),
        ref, decision: retained ? "accepted" : "rejected", db: result.db, delta, sweep, ...(phase?{phase}:{}),
        ...(result.checks ? { checks: result.checks, acceptance } : {}),
        reason: retained ? "验收结果保留，整段扫频都在容差内" :
          phase && !phase.passed ? "最大相位差 "+phase.delta.toFixed(4)+"° 超过 "+phase.limit+"°"+(sweep.passed?"":"，增益也超差") :
          acceptance.changes.length ? "验收状态变化：" + acceptance.changes.map(check => check.label).join("、") :
            result.failed ? "仍然超限，但扫频曲线变化超过容差" : "原有超限消失，保留该支路",
        project: circuit.project, waveform: `${name}-waveform.csv`,
      });
    }
  }
  if (imported && !imported.unchanged()) throw new Error("导入后来源工程发生变化，请重新读取");
  const report = {
    title: imported?.title ?? sample.title,
    source: imported ? { type: native ? "spice-ac" : "imported", stamp: imported.stamp } : { type: "sample" },
    planSource: screening?"sensitivity":modelTurns.length ? "adaptive" : model ? "model" : plan.length ? "provided" :
      body.strategy === "heuristic" ? "heuristic" : "topology",
    ...(model ? { model } : {}),
    ...(modelTurns.length ? { modelTurns } : {}),
    ...(measurement.phaseToleranceDeg===undefined?{}:{waveformHeader:phaseHeader}),
    measurement, baseline, original, current, selected, steps, accepted,
    budget, simulations: 1 + steps.filter(step => step.project).length,
    finalPartCount: baseline.parts.length - accepted.length,
  };
  writeFileSync(join(work, "result.json"), JSON.stringify(report, null, 2) + "\n");
  if (body.audit === true && original.failed) {
    report.minimum = (await verifyHandoff(work, {audit:true})).minimum;
    writeFileSync(join(work, "result.json"), JSON.stringify(report, null, 2) + "\n");
  }
  return report;
}

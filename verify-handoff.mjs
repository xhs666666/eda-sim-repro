import {verifyRecording,verifySecondOpinion} from "./gpt-archive.mjs";
import { checkResponse } from "./src/rc-response.mjs";
import { transferPoints } from "./src/native-wave.mjs";
import { readNative, matchNative } from "./src/native-rc.mjs";
import { auditMinimum, screenBranches, rankMinima } from "./src/minimum.mjs";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { passiveValue, readProject } from "./src/project-source.mjs";
import { simulate } from "./repro.mjs";
import { compareSweeps, readSweep, phaseHeader } from "./src/sweep-check.mjs";
import { compareAcceptance, validateMeasurement } from "./src/acceptance.mjs";

const manifestName = "manifest.json";
const format = "jlc-sim-repro/evidence-v1";
const projectPattern = /^(original|trial(?:-[1-6])?)\/\1\.eprj3$/;
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

export function buildEvidenceManifest(files) {
  return Buffer.from(JSON.stringify({
    format,
    entries: Object.keys(files).sort().map(path => ({
      path, bytes: files[path].length, sha256: digest(files[path]),
    })),
  }, null, 2) + "\n");
}

function inside(root, path) {
  if (typeof path !== "string" || !path.split("/").every(piece =>
    /^[A-Za-z0-9_.-]+$/.test(piece) && piece !== "." && piece !== "..")) {
    throw new Error("证据文件路径无效");
  }
  const file = join(root, path);
  if (realpathSync(file) !== file || !lstatSync(file).isFile()) {
    throw new Error("证据文件必须是交接目录中的普通文件");
  }
  return file;
}

function verifyManifest(root) {
  let manifestFile;
  try {
    manifestFile = inside(root, manifestName);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
  if (manifest.format !== format || !Array.isArray(manifest.entries) || !manifest.entries.length) {
    throw new Error("不支持的证据清单格式");
  }
  const paths = new Set();
  for (const { path, bytes, sha256 } of manifest.entries) {
    if (path === manifestName || paths.has(path)) throw new Error("证据清单含重复文件");
    paths.add(path);
    const content = readFileSync(inside(root, path));
    if (content.length !== bytes || digest(content) !== sha256) throw new Error("文件内容与清单不一致：" + path);
  }
  return paths;
}

const sortPins = pins => pins.sort(([a], [b]) => a.localeCompare(b, "en"));
const pinsFor = components => sortPins(components.flatMap(part =>
  part.pins.map((node, index) => [part.ref + "." + (index + 1), node])));
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function verifySavedProject(project, measurement, requireFile, allowSelected = false) {
  const name = allowSelected && project === "selected/selected.eprj3" ? "selected" : project.match(projectPattern)?.[1];
  if (!name) throw new Error("无法定位交接工程");
  const path = requireFile(project);
  const receipt = JSON.parse(readFileSync(requireFile(name + "-readback.json"), "utf8"));
  const imported = readProject(path, measurement);
  const parts = imported.components.filter(part => !part.ref.startsWith("J"));
  const expectedPins = sortPins(receipt.nets.flatMap(net =>
    net.pins.map(pin => [pin.ref + "." + pin.num, net.name])));
  if (receipt.project !== project || imported.stamp.schematic !== receipt.schematicSha256 ||
      !equal(pinsFor(imported.components), expectedPins) || expectedPins.length !== receipt.pinCount) {
    throw new Error(name + " 的已保存原理图或逐脚连接与回读记录不一致");
  }
  const expectedValues = new Map(receipt.parts.map(part => [
    part.ref, passiveValue(part.value, part.ref.startsWith("R") ? "Ω" : "F"),
  ]));
  if (expectedValues.size !== parts.length || parts.some(part => Number(part.value) !== expectedValues.get(part.ref))) {
    throw new Error(name + " 的阻容参数与回读记录不一致");
  }
  return { ...imported, parts, name };
}

export async function verifyHandoff(directory, { audit = false, wave = false } = {}) {
  const root = realpathSync(directory);
  const listed = verifyManifest(root);
  const requireFile = path => {
    if (listed && !listed.has(path)) throw new Error("证据清单缺少：" + path);
    return inside(root, path);
  };
  const report = JSON.parse(readFileSync(requireFile("result.json"), "utf8"));
  if (report.model?.mode==="deepseek-live" || listed?.has("gpt-history.json")) verifySecondOpinion(report,requireFile);
  if (report.model?.mode==="recorded" || listed?.has("benchmark.json")) verifyRecording(report,requireFile);
  if (report.format==="decision-080") {
    if (!listed) throw Error("缺少决策证据清单");
    const {verifyDecision}=await import("./decision-080/evidence.mjs");
    return {...await verifyDecision(requireFile,verifySavedProject,audit),manifestFilesVerified:listed.size};
  }
  if (report.format==="active-070") {
    const {verifyActive}=await import("./src/active.mjs");
    return {...await verifyActive(root,report,requireFile), manifestFilesVerified:listed?.size??null};
  }
  const { measurement } = report;
  validateMeasurement(measurement);
  if (report.baseline?.project !== "original/original.eprj3" || typeof report.selected !== "string") {
    throw new Error("交接记录缺少原始工程或选中工程");
  }
  const phaseLimit=measurement.phaseToleranceDeg;
  const phaseEnabled=phaseLimit!==undefined;
  if(phaseEnabled!==(report.waveformHeader===phaseHeader)) throw Error("相位配置与波形记录不一致");
  const baseline = verifySavedProject(report.baseline.project, measurement, requireFile);
  if (baseline.stamp.schematic !== report.baseline.schematicSha256 ||
      pinsFor(baseline.components).length !== report.baseline.pinCount) {
    throw new Error("原始工程与运行报告的基线身份不一致");
  }
  const hasNative = report.source?.type==="spice-ac";
  if (hasNative) {
    const source=readNative(requireFile("source.cir"),measurement);
    if (!measurement.sweep || source.stamp.sha256!==report.source.stamp?.sha256) throw new Error("来源网表摘要不一致");
    matchNative(source,baseline);
  } else if (listed?.has("source.cir") || existsSync(join(root,"source.cir"))) throw new Error("缺少来源网表记录");
  const selected = report.selected === report.baseline.project
    ? baseline : verifySavedProject(report.selected, measurement, requireFile);
  const knownShunts = new Set(baseline.spec.others.map(part => part.id));
  const removed = report.accepted ?? (selected === baseline ? [] : [report.trial]);
  if (!Array.isArray(removed) || new Set(removed).size !== removed.length ||
      removed.some(ref => !knownShunts.has(ref)) || (selected === baseline && removed.length)) {
    throw new Error("交接记录的删减位号无效");
  }
  const remaining = baseline.components.filter(part => !removed.includes(part.ref));
  const actualValues = new Map(selected.parts.map(part => [part.ref, part.value]));
  if (!equal(pinsFor(remaining), pinsFor(selected.components)) ||
      remaining.some(part => part.value !== undefined && actualValues.get(part.ref) !== part.value) ||
      (report.finalPartCount !== undefined && report.finalPartCount !== selected.parts.length)) {
    throw new Error("选中工程与声明的删减范围不一致");
  }

  const work = mkdtempSync(join(tmpdir(), "jlc-handoff-"));
  try {
    const measure = async (saved, archived, label) => {
      const waveform = saved.name + "-waveform.csv";
      requireFile(waveform);
      const evaluated = await simulate({ parts: saved.parts }, measurement, work, label);
      const rows = readSweep(work, label);
      const archivedRows=readSweep(root,saved.name);
      if((archivedRows[0]?.length===3)!==phaseEnabled) throw Error("相位列与验收条件不一致");
      const archivedSweep=compareSweeps(archivedRows,rows,1e-8,phaseEnabled?1e-8:undefined);
      if (!archivedSweep.passed || !archived || !compareAcceptance(evaluated, archived).passed ||
          evaluated.checks?.some((check, index) => !Number.isFinite(archived.checks[index].db) ||
            Math.abs(check.db - archived.checks[index].db) > 1e-8) ||
          !Number.isFinite(archived.db) || Math.abs(evaluated.db - archived.db) > 1e-8) {
        throw new Error(saved.name + " 的复算读数或曲线与随附记录不一致");
      }
      const response=checkResponse(saved.parts,measurement,archivedRows);
      if(!equal(response,archived.response)) throw Error(saved.name+" 的传输矩阵或通带记录不符");
      if (!saved.unchanged()) throw new Error(saved.name + " 的工程在复核中发生变化");
      return { evaluated, rows, archivedRows };
    };
    const before = await measure(baseline, report.original, "original");
    const after = selected === baseline ? before : await measure(selected, report.current ?? report.reproduced, "selected");
    const sweep=compareSweeps(before.rows,after.rows,measurement.toleranceDb,phaseLimit);
    // Rebuild every attempted removal, including rejected siblings, from the checked baseline.
    if(phaseEnabled && report.planSource!=="exhaustive") {
      const adopted=[],visited=new Set(),remainingRefs=new Set(knownShunts);
      if(!Array.isArray(report.steps)||report.steps.length>6) throw Error("缺少逐次相位复算记录");
      for(const [i,step] of report.steps.entries()) {
        if(visited.has(step.ref)) throw Error("试删位号重复");
        if(report.planSource==="sensitivity") {
          const ranking=await screenBranches(baseline.spec,measurement,before.rows,adopted,remainingRefs);
          if(!equal(ranking,step.ranking)||ranking[0]?.ref!==step.ref) throw Error("幅相预筛复算不一致");
          remainingRefs.delete(step.ref);
        } else if(step.ranking) throw Error("预筛记录与策略不符");
        visited.add(step.ref);
        if(step.decision==="protected" && baseline.parts.some(p=>p.ref===step.ref)&&!knownShunts.has(step.ref)) continue;
        const name="trial-"+(i+1);
        if(!knownShunts.has(step.ref)||step.waveform!==name+"-waveform.csv" || step.project!==name+"/"+name+".eprj3")
          throw Error("试删记录与工程不符");
        const trial=verifySavedProject(step.project,measurement,requireFile);
        const expected=baseline.components.filter(p=>!adopted.includes(p.ref)&&p.ref!==step.ref);
        if(!equal(pinsFor(expected),pinsFor(trial.components)) ||
           trial.parts.some(p=>!expected.some(q=>q.ref===p.ref&&q.value===p.value))) throw Error("试删工程复算范围不符");
        const result=await measure(trial,{...step,failed:step.db<measurement.minDb||!!step.checks?.some(c=>c.status!=="pass")},name);
        // Saved sweeps must reproduce the exact peaks. Fresh solves can differ in the last digits.
        const fresh=compareSweeps(before.rows,result.rows,measurement.toleranceDb,phaseLimit);
        const {phase,gainPassed,...gain}=compareSweeps(before.archivedRows,result.archivedRows,measurement.toleranceDb,phaseLimit);
        const ok=fresh.passed && compareAcceptance(before.evaluated,result.evaluated).passed;
        gain.passed=gainPassed;
        if(fresh.gainPassed!==gainPassed || fresh.phase.passed!==phase.passed ||
          !equal(phase,step.phase)||!equal(gain,step.sweep)||step.decision!==(ok?"accepted":"rejected"))
          throw Error("逐次幅相复算与试删判定不一致");
        if(ok) adopted.push(step.ref);
      }
      if(!equal(adopted,removed)) throw Error("复算采纳记录不符");
    }
    if (!sweep.passed || !compareAcceptance(before.evaluated, after.evaluated).passed) {
      throw new Error("选中工程无法在给定容差内复现原验收结果");
    }
    const exhaustive=report.planSource==="exhaustive";
    const minimum = (audit || exhaustive || Object.hasOwn(report,"minimum")) && before.evaluated.failed
      ? await auditMinimum(baseline, measurement, removed, before.rows, after.rows,
          phaseEnabled && Object.hasOwn(report.minimum??{},"strategy")) : undefined;
    if(exhaustive && (!minimum || minimum.gap!==0 || report.steps!==undefined))
      throw Error("独立枚举工程未达到最小规模或混入试删记录");
    if (report.selectionRule!==undefined && (!exhaustive || report.selectionRule!=="lowest-peak-ratio" ||
        !equal(removed,rankMinima(minimum)[0].removed))) throw Error("最小方案与容差占比排序不一致");
    if (Object.hasOwn(report,"minimum") && !equal(minimum,report.minimum)) {
      throw new Error("最小规模记录与重新枚举结果不一致");
    }
    return {
      ...(minimum ? { minimum } : {}),
      ...(wave && hasNative ? {points:transferPoints(JSON.parse(readFileSync(join(work,"original-waveform.json"),"utf8")),measurement)} : {}),
      ...(hasNative ? {sourceVerified:true,source:report.source} : {}),
      verified: true, manifestFilesVerified: listed?.size ?? null, selected: report.selected, removed, measurement,
      baseline: { db: before.evaluated.db, failed: before.evaluated.failed, passives: baseline.parts.length },
      handoff: { db: after.evaluated.db, failed: after.evaluated.failed, passives: selected.parts.length },
      ...(before.evaluated.checks ? { baselineChecks: before.evaluated.checks, handoffChecks: after.evaluated.checks } : {}),
      sweep, ...(sweep.phase?{phase:sweep.phase}:{}),
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    if (process.argv.length !== 3 && !(process.argv.length === 4 && process.argv[3] === "--audit")) throw new Error("用法：node " + basename(process.argv[1]) + " <解压后的证据目录> [--audit]");
    console.log(JSON.stringify(await verifyHandoff(process.argv[2], {audit:process.argv[3] === "--audit"}), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

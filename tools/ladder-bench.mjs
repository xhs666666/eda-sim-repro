import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { cases } from "../src/cases.mjs";
import { readProject } from "../src/project-source.mjs";
import { reduceProject } from "../src/reduce.mjs";
import { buildCircuit, simulate } from "../repro.mjs";
import { proposeNext } from "../src/studio-model.mjs";
import { compareSweeps, readSweep } from "../src/sweep-check.mjs";
import { compareAcceptance } from "../src/acceptance.mjs";

export function archivedCase(caseId) {
  const roots = new Map([
    ["ladder-sense", "ladder-comparison/ladder-sense"],
    ["ladder-loads", "ladder-comparison/ladder-loads"],
    ["ladder-criteria", "multi-criteria"],
  ]);
  if (!roots.has(caseId)) throw new Error("这个案例没有已保存的 AI 记录");
  return fileURLToPath(new URL("../evidence/" + roots.get(caseId) + "/adaptive/", import.meta.url));
}

function recordedTurn(replyDirectory, data, dir, turn) {
  const prefix = "model-turn-" + turn;
  const load = suffix => readFileSync(join(replyDirectory, prefix + suffix), "utf8");
  const input = load("-input.txt"), reply = load("-reply.json");
  const start = input.indexOf("\n{");
  if (start < 0 || !isDeepStrictEqual(JSON.parse(input.slice(start)), JSON.parse(JSON.stringify(data)))) {
    throw new Error("回放输入与当前工程、验收条件或上轮读数不一致。请恢复案例默认参数。");
  }
  const choice = JSON.parse(reply);
  writeFileSync(join(dir, prefix + "-input.txt"), input);
  writeFileSync(join(dir, prefix + "-reply.json"), reply);
  return {ref:choice.ref, reason:choice.reason, name:"历史 AI 回放"};
}

export async function compareLadder({ mode, target, replyDirectory, caseId = "ladder-loads", settings = {} }) {
  const root = resolve(target);
  const spec = cases[caseId];
  if (!Object.hasOwn(cases, caseId) || !spec.ladder) throw new Error("Choose a supported ladder benchmark");
  mkdirSync(dirname(root), { recursive: true });
  mkdirSync(root);
  const fixture = buildCircuit(spec, root, "fixture");
  const project = join(root, fixture.project);
  const input = { ...spec.measurement, ...settings, project, budget: 3 };
  const policies = [["topology", undefined], ["heuristic", undefined]];
  if (mode === "live") policies.push(["adaptive", proposeNext]);
  if (mode === "replay") policies.push(["adaptive", (data,dir,turn) =>
    recordedTurn(replyDirectory ?? archivedCase(caseId), data, dir, turn)]);
  const outcomes = [], reports = [];
  let source;
  for (const [strategy, choose] of policies) {
    const folder = join(root, strategy);
    const report = await reduceProject({ ...input, strategy, audit:settings.audit === true && strategy === policies.at(-1)[0] }, folder, undefined, choose);
    if (mode === "replay" && !report.original.failed) {
      throw new Error("回放输入的基线已达标，请恢复样板默认验收条件");
    }
    const identity = JSON.stringify({ stamp: report.source.stamp, deck: report.original.deckSha256 });
    if (source && source !== identity) throw new Error("The compared runs do not share the same baseline");
    source = identity;
    const { spec: handoff } = readProject(join(folder, report.selected), report.measurement);
    const parts = [...handoff.ladder.backbone, ...handoff.ladder.capacitors, ...handoff.ladder.resistors];
    const restored = await simulate({ parts }, report.measurement, folder, "handoff");
    const fingerprint = compareSweeps(
      readSweep(folder, "original"), readSweep(folder, "handoff"),
      report.measurement.toleranceDb, report.measurement.phaseToleranceDeg,
    );
    const acceptance = compareAcceptance(report.original, restored);
    const consistent = acceptance.passed && fingerprint.passed &&
      parts.length === report.finalPartCount && Math.abs(restored.db - report.current.db) < 1e-9;
    const reproduced = consistent && report.original.failed;
    if (!consistent) throw new Error("The selected engineering handoff cannot reproduce the original failure");
    outcomes.push({
      strategy, accepted: report.accepted, initialParts: report.baseline.parts.length, finalParts: parts.length,
      attempts: report.steps.length, simulations: report.simulations, originalDb: report.original.db,
      finalDb: restored.db, maxDeviationDb: fingerprint.maxDeviationDb, worstFrequencyHz: fingerprint.atHz, reproduced,
      ...(fingerprint.phase ? { phase: fingerprint.phase } : {}),
      trials: report.steps.map(({ ref, decision, sweep, acceptance }) => ({
        ref, decision, maxDeviationDb: sweep?.maxDeviationDb,
        ...(acceptance ? { changedChecks: acceptance.changes } : {}),
      })),
      ...(restored.checks ? { beforeChecks: report.original.checks, handoffChecks: restored.checks } : {}),
      ...(report.modelTurns ? { model: report.modelTurns[0].name } : {}),
    });
    reports.push(report);
  }
  const minimum = reports.at(-1).minimum;
  if (minimum) {
    for (const outcome of outcomes) {
      const removed = [...outcome.accepted].sort().join(",");
      if (!minimum.subsets.some(s => s.feasible && s.removed.join(",") === removed)) {
        throw new Error("对照策略未通过组合复算");
      }
      outcome.gap = outcome.finalParts - minimum.minimumParts;
    }
  }
  const model = outcomes.find(outcome => outcome.strategy === "adaptive");
  const bestRule = outcomes.filter(outcome => outcome.strategy !== "adaptive").sort((a, b) =>
    a.finalParts - b.finalParts || a.simulations - b.simulations)[0];
  const modelBenefit = model?.reproduced && bestRule.reproduced ? {
    ruleStrategy: bestRule.strategy,
    partsSaved: bestRule.finalParts - model.finalParts,
    simulationsSaved: bestRule.simulations - model.simulations,
  } : null;
  const comparison = { mode, caseId, modelBenefit, source: JSON.parse(source), measurement: reports[0].measurement, trialBudget: input.budget, outcomes,
    ...(minimum ? { audit:{total:minimum.total, feasible:minimum.feasible, minimumParts:minimum.minimumParts, best:minimum.best} } : {}),
  };
  writeFileSync(join(root, "comparison.json"), JSON.stringify(comparison, null, 2) + "\n");
  return { comparison, report: { ...reports.at(-1), title: spec.title } };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [mode, target, third, fourth] = process.argv.slice(2);
  const [replyDirectory, caseId] = mode === "replay" ? [third, fourth] : [undefined, third];
  if (!["rules", "live", "replay"].includes(mode) || !target || (mode === "replay" && !replyDirectory)) {
    throw new Error("Usage: node tools/ladder-bench.mjs rules|live NEW_FOLDER [CASE] | replay NEW_FOLDER REPLY_DIRECTORY [CASE]");
  }
  const { comparison } = await compareLadder({ mode, target, replyDirectory, caseId });
  console.log(JSON.stringify(comparison, null, 2));
}

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { cases } from "./cases.mjs";
import { readProject } from "./project-source.mjs";
import { reduceProject } from "./reduce.mjs";
import { buildCircuit, simulate } from "./repro.mjs";
import { proposeNext } from "./studio-model.mjs";
import { compareSweeps, readSweep } from "./sweep-check.mjs";
import { compareAcceptance } from "./acceptance.mjs";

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
  if (mode === "replay") policies.push(["adaptive", async (_data, _dir, turn) => ({
    ...JSON.parse(readFileSync(join(replyDirectory, "model-turn-" + turn + "-reply.json"), "utf8")),
    name: "recorded replay",
  })]);
  const outcomes = [], reports = [];
  let source;
  for (const [strategy, choose] of policies) {
    const folder = join(root, strategy);
    const report = await reduceProject({ ...input, strategy }, folder, undefined, choose);
    const identity = JSON.stringify({ stamp: report.source.stamp, deck: report.original.deckSha256 });
    if (source && source !== identity) throw new Error("The compared runs do not share the same baseline");
    source = identity;
    const { spec: handoff } = readProject(join(folder, report.selected), report.measurement);
    const parts = [...handoff.ladder.backbone, ...handoff.ladder.capacitors, ...handoff.ladder.resistors];
    const restored = await simulate({ parts }, report.measurement, folder, "handoff");
    const fingerprint = compareSweeps(readSweep(folder, "original"), readSweep(folder, "handoff"), report.measurement.toleranceDb);
    const acceptance = compareAcceptance(report.original, restored);
    const reproduced = acceptance.passed && fingerprint.passed &&
      parts.length === report.finalPartCount && Math.abs(restored.db - report.current.db) < 1e-9;
    if (!reproduced) throw new Error("The selected engineering handoff cannot reproduce the original failure");
    outcomes.push({
      strategy, accepted: report.accepted, initialParts: report.baseline.parts.length, finalParts: parts.length,
      attempts: report.steps.length, simulations: report.simulations, originalDb: report.original.db,
      finalDb: restored.db, maxDeviationDb: fingerprint.maxDeviationDb, worstFrequencyHz: fingerprint.atHz, reproduced,
      trials: report.steps.map(({ ref, decision, sweep, acceptance }) => ({
        ref, decision, maxDeviationDb: sweep?.maxDeviationDb,
        ...(acceptance ? { changedChecks: acceptance.changes } : {}),
      })),
      ...(restored.checks ? { beforeChecks: report.original.checks, handoffChecks: restored.checks } : {}),
      ...(report.modelTurns ? { model: report.modelTurns[0].name } : {}),
    });
    reports.push(report);
  }
  const comparison = { mode, caseId, source: JSON.parse(source), measurement: reports[0].measurement, trialBudget: input.budget, outcomes };
  writeFileSync(join(root, "comparison.json"), JSON.stringify(comparison, null, 2) + "\n");
  return { comparison, report: { ...reports.at(-1), title: spec.title } };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [mode, target, third, fourth] = process.argv.slice(2);
  const [replyDirectory, caseId] = mode === "replay" ? [third, fourth] : [undefined, third];
  if (!["rules", "live", "replay"].includes(mode) || !target || (mode === "replay" && !replyDirectory)) {
    throw new Error("Usage: node ladder-bench.mjs rules|live NEW_FOLDER [CASE] | replay NEW_FOLDER REPLY_DIRECTORY [CASE]");
  }
  const { comparison } = await compareLadder({ mode, target, replyDirectory, caseId });
  console.log(JSON.stringify(comparison, null, 2));
}

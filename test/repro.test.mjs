import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { buildCircuit } from "../repro.mjs";
import { reduceProject } from "../src/reduce.mjs";
import { compareSweeps } from "../src/sweep-check.mjs";
import { buildEvidenceManifest, verifyHandoff } from "../verify-handoff.mjs";
import { compareAcceptance, evaluateAcceptance, validateMeasurement } from "../src/acceptance.mjs";
import { cases } from "../src/cases.mjs";
import { readProject } from "../src/project-source.mjs";

const entry = fileURLToPath(new URL("../repro.mjs", import.meta.url));
const trials = [
  { id: "remove-branch", ref: "R2", decision: "accepted", gain: -22.0116, trial: -22.0116 },
  { id: "keep-load", ref: "R2", decision: "rejected", gain: -22.0542, trial: -16.0722 },
  { id: "lost-measurement", ref: "R1", decision: "unsupported", gain: -22.0116 },
  { id: "band-drift", ref: "R2", decision: "rejected", gain: -16.1549, trial: -16.0722 },
];

for (const { id, ref, decision, gain, trial } of trials) {
  test(id, () => {
    const temp = mkdtempSync(join(tmpdir(), "jlc-repro-test-"));
    try {
      const output = join(temp, "run");
      execFileSync(process.execPath, [entry, "run", id, "--try", ref, "--out", output], { timeout: 30000 });
      const result = JSON.parse(readFileSync(join(output, "result.json"), "utf8"));
      assert.equal(result.decision, decision);
      assert.match(result.original.engine, /ngspice-/);
      assert.equal(result.original.failed, true);
      assert.ok(Math.abs(result.original.db - gain) < 0.01);
      assert.ok(existsSync(join(output, result.selected)));
      if (trial === undefined) {
        assert.equal(result.reproduced, undefined);
        assert.ok(!existsSync(join(output, "trial")));
      } else {
        assert.ok(Math.abs(result.reproduced.db - trial) < 0.01);
        assert.ok(!result.candidate.parts.some(part => part.ref === ref));
      }
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
}

test("imports a new project with different endpoints and follows a multi-step plan", async () => {
  const temp = mkdtempSync(join(tmpdir(), "jlc-repro-import-"));
  try {
    const source = buildCircuit({
      core: { input: "SENSE_IN", output: "FILTER_OUT", inputRef: "J7", outputRef: "J8", resistor: "R7", capacitor: "C9" },
      mainResistance: 10000,
      capacitance: "100nF",
      others: [{ id: "R12", from: "SENSE_IN", value: 12000 }, { id: "R20", from: "FILTER_OUT", value: 1000 }],
    }, temp, "input");
    const project = join(temp, source.project);
    const original = readFileSync(project);
    const result = await reduceProject({
      project, input: "SENSE_IN", output: "FILTER_OUT", order: "R20,R12,R7",
    }, join(temp, "reduced"));
    assert.equal(result.source.type, "imported");
    assert.equal(result.planSource, "provided");
    assert.deepEqual(result.steps.map(step => step.decision), ["rejected", "accepted", "protected"]);
    assert.deepEqual(result.accepted, ["R12"]);
    assert.equal(result.finalPartCount, 3);
    assert.equal(result.steps[1].sweep.samples, 201);
    assert.ok(result.steps[1].sweep.passed);
    assert.equal(result.current.failed, true);
    assert.ok(Math.abs(result.original.db - result.current.db) < 0.01);
    assert.deepEqual(readFileSync(project), original);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("rejects in-band drift even when the acceptance point matches", () => {
  const result = compareSweeps([[500, -18], [1000, -22], [1500, -25]],
    [[500, -17], [1000, -22], [1500, -25]], 0.1);
  assert.equal(result.passed, false);
  assert.equal(result.maxDeviationDb, 1);
  assert.equal(result.atHz, 500);
});

test("uses each measured result and rejects cumulative drift against the original ladder", async () => {
  const temp = mkdtempSync(join(tmpdir(), "jlc-ladder-feedback-"));
  try {
    const fixture = cases["ladder-loads"];
    const original = buildCircuit(fixture, temp, "source");
    const project = join(temp, original.project);
    const { spec } = readProject(project, fixture.measurement);
    assert.deepEqual(spec.ladder.levels, ["VIN", "FILTER_MID", "VOUT"]);
    const probe = spec.ladder.capacitors.find(part => part.ref === "C14");
    assert.deepEqual(probe.pins, ["GND","VOUT"]);
    const fixtureBytes = readFileSync(project);
    const plan = ["R41", "R65", "R38"];
    const seen = [];
    const result = await reduceProject({
      project, ...fixture.measurement, toleranceDb: 0.05, budget: 3,
    }, join(temp, "review"), undefined, async (state, _dir, turn) => {
      seen.push(state);
      assert.equal(state.remainingBudget, 4 - turn);
      assert.equal(state.previous.length, turn - 1);
      assert.ok(state.remaining.includes(plan[turn - 1]));
      return { ref: plan[turn - 1], reason: "test controller" };
    });
    assert.equal(result.planSource, "adaptive");
    assert.deepEqual(result.steps.map(step => step.decision), ["accepted", "rejected", "accepted"]);
    assert.equal(seen[1].previous[0].sweep.samples, 201);
    assert.ok(!seen[1].topology.some(part => part.ref === "R41"));
    assert.ok(seen[2].topology.some(part => part.ref === "R65"));
    assert.equal(result.simulations, 4);
    assert.ok(result.steps[1].sweep.maxDeviationDb > 0.05);
    assert.deepEqual(readFileSync(project), fixtureBytes);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("rejects a model proposal to remove a protected main resistor", async () => {
  const temp = mkdtempSync(join(tmpdir(), "jlc-ladder-guard-"));
  try {
    const output = join(temp, "invalid");
    await assert.rejects(reduceProject({ caseId: "ladder-sense" }, output, undefined, async () => ({
      ref: "R32", reason: "proof that no protected edit may be requested",
    })), /超出候选范围/);
    assert.equal(existsSync(join(output, "trial-1")), false);
    assert.equal(existsSync(join(output, "result.json")), false);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("independently verifies the handoff and detects altered archived measurements", async () => {
  const temp = mkdtempSync(join(tmpdir(), "jlc-handoff-test-"));
  try {
    const source = fileURLToPath(new URL("../evidence/ladder-comparison/ladder-sense/adaptive/", import.meta.url));
    cpSync(source, temp, { recursive: true });
    const manifest = join(temp, "manifest.json");
    const seal = () => {
      const entries = readdirSync(temp, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile() && entry.name !== "manifest.json");
      const files = Object.fromEntries(entries.map(entry => {
        const path = join(entry.parentPath, entry.name);
        return [relative(temp, path).replaceAll("\\", "/"), readFileSync(path)];
      }));
      writeFileSync(manifest, buildEvidenceManifest(files));
    };
    seal();
    const result = await verifyHandoff(temp);
    assert.equal(result.verified, true);
    assert.ok(result.manifestFilesVerified > 5);
    assert.equal(result.baseline.passives, 9);
    assert.equal(result.handoff.passives, 6);
    assert.equal(result.sweep.samples, 201);

    const waveform = join(temp, "trial-3-waveform.csv");
    const rows = readFileSync(waveform, "utf8").split("\n");
    const [frequency, gain] = rows[1].split(",");
    rows[1] = frequency + "," + (Number(gain) + 0.01);
    writeFileSync(waveform, rows.join("\n"));
    await assert.rejects(verifyHandoff(temp), /内容与清单不一致/);
    seal();
    await assert.rejects(verifyHandoff(temp), /复算读数或曲线与随附记录不一致/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("rejects a new failed metric even when the original failure and sweep tolerance survive", async () => {
  const temp = mkdtempSync(join(tmpdir(), "jlc-multicriteria-"));
  try {
    const out = join(temp, "run");
    const report = await reduceProject({ caseId: "ladder-criteria", order: "R41,R38" }, out);
    const [rejected, kept] = report.steps;
    assert.deepEqual(report.original.checks.map(check => check.status), ["fail", "pass", "pass"]);
    assert.equal(rejected.sweep.passed, true);
    assert.equal(rejected.checks[0].status, "fail");
    assert.equal(rejected.decision, "rejected");
    assert.deepEqual(rejected.acceptance.changes.map(check => [check.id, check.before, check.after]),
      [["shape", "pass", "fail"]]);
    assert.equal(kept.decision, "accepted");
    assert.deepEqual(report.accepted, ["R38"]);
    const verified = await verifyHandoff(out);
    assert.deepEqual(verified.handoffChecks.map(check => check.status), ["fail", "pass", "pass"]);

    report.current.checks[2].status = "fail";
    writeFileSync(join(out, "result.json"), JSON.stringify(report));
    await assert.rejects(verifyHandoff(out), /记录不一致/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("invalidates a relative metric if the absolute reference fails", () => {
  const measurement = cases["ladder-criteria"].measurement;
  const original = evaluateAcceptance([[500,-19.2],[1000,-26],[1500,-30.8]], measurement);
  const candidate = evaluateAcceptance([[500,-20.2],[1000,-26],[1500,-31.8]], measurement);
  assert.equal(candidate.checks[2].status, "invalid");
  assert.deepEqual(compareAcceptance(original, candidate).changes.map(check => check.after), ["fail", "invalid"]);
  assert.throws(() => validateMeasurement({
    ...measurement, hz: 1001, sweep: { startHz: 500, stopHz: 1500, points: 201 },
  }), /主验收频率不在扫频采样点上/);
});

test("samples a custom sweep and retains explicit check thresholds in the evidence", async () => {
  const temp = mkdtempSync(join(tmpdir(), "jlc-custom-sweep-"));
  try {
    const report = await reduceProject({
      caseId: "ladder-criteria", sweep: { startHz: 100, stopHz: 2100, points: 101 }, order: "R38",
    }, join(temp,"run"));
    assert.equal(report.steps[0].sweep.samples, 101);
    assert.equal(report.steps[0].decision, "accepted");
    assert.deepEqual(report.current.checks.map(check => check.status), ["fail","pass","pass"]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

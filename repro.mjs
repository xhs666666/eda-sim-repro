import { checkResponse } from "./src/rc-response.mjs";
import { transferPoints } from "./src/native-wave.mjs";
import { phaseHeader } from "./src/sweep-check.mjs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Simulation } from "eecircuit-engine";
import { cases } from "./src/cases.mjs";
import { connectDesign, schematicDesign } from "./src/schematic.mjs";
import { checkSavedSweeps } from "./src/sweep-check.mjs";
import { ladderDesign, wireLadder } from "./src/ladder.mjs";
import { evaluateAcceptance, sweepSettings, acCommand } from "./src/acceptance.mjs";

const require = createRequire(import.meta.url);
const authoring = dirname(require.resolve("easyeda-eprj3-skill/package.json"));
const projectRoot = dirname(fileURLToPath(import.meta.url));
const hash = value => createHash("sha256").update(value).digest("hex");
const json = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + "\n");

export function officialScript(script, args) {
  try {
    return execFileSync(process.execPath, [join(authoring, "scripts", script), ...args], { encoding: "utf8", timeout: 20000 });
  } catch (error) {
    throw new Error(`Official project tool failed (${script}): ${[error.stdout, error.stderr].filter(Boolean).join("\n") || error.message}`);
  }
}

export function storedParts(contents) {
  const attributes = new Map(), devices = new Map();
  let document;
  for (const line of contents.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const separator = line.indexOf("||");
    if (separator < 0) throw new Error("Unsupported .esch2 record");
    const header = JSON.parse(line.slice(0, separator));
    const payload = line.slice(separator + 2).replace(/\|$/, "");
    if (!payload) continue; // Deleted record in a generated stream.
    const body = JSON.parse(payload);
    if (header.type === "DOCHEAD") document = body;
    if (document?.docType === "DEVICE" && header.type === "META") {
      devices.set(document.uuid, body.attributes?.Value ?? body.title);
    }
    if (document?.docType === "SCH_PAGE" && header.type === "ATTR" && body.parentId) {
      const attrs = attributes.get(body.parentId) ?? {};
      attrs[body.key] = body.value;
      attributes.set(body.parentId, attrs);
    }
  }
  const result = new Map();
  for (const attrs of attributes.values()) {
    if (!attrs.Designator) continue;
    if (result.has(attrs.Designator)) throw new Error(`Duplicate designator ${attrs.Designator}`);
    result.set(attrs.Designator, attrs.Value ?? devices.get(attrs.Device));
  }
  return result;
}

export function buildCircuit(spec, work, name, remove) {
  const project = join(work, name), plan = join(work, `${name}-design.json`);
  const buildReport = join(work, `${name}-build.json`);
  const design = spec.ladder ? ladderDesign(spec, name, remove) : schematicDesign(spec, name, remove);
  json(plan, design);
  const args = ["--design", plan, "--dir", project];
  const geometry = JSON.parse(officialScript("build.js", [...args, "--geometry"]));
  json(plan, spec.ladder ? wireLadder(design, geometry, spec) : connectDesign(design, geometry, spec));
  officialScript("build.js", [...args, "--schematic-only", "--report", buildReport]);

  const path = join(project, "sch", "Schematic1", "P1.esch2");
  const contents = readFileSync(path, "utf8");
  const [sheet] = JSON.parse(officialScript("netlist.js", ["--dir", project, "--json"]));
  if (!sheet || sheet.unconnected.length) throw new Error("Schematic has unconnected pins");
  const pins = new Map();
  for (const net of sheet.nets) {
    for (const { ref, num } of net.pins) {
      const key = `${ref}.${num}`;
      if (pins.has(key)) throw new Error(`Pin ${key} belongs to more than one net`);
      pins.set(key, net.name);
    }
  }
  const values = storedParts(contents);
  const expectedPins = design.parts.flatMap(part =>
    Object.entries(part.pins).map(([number, net]) => [`${part.id}.${number}`, net]));
  if (pins.size !== expectedPins.length || expectedPins.some(([key, net]) => pins.get(key) !== net)) {
    throw new Error("Persisted pin inventory disagrees with the design");
  }
  const parts = design.parts.filter(part => /^[RC]/.test(part.id)).map(part => {
    const value = values.get(part.id);
    if (typeof value !== "string" || !/^\d+(?:\.\d+)?(?:e[+-]?\d+|nF)?$/i.test(value) || value !== part.value) {
      throw new Error(`Unexpected stored value for ${part.id}`);
    }
    return { ref: part.id, pins: [pins.get(`${part.id}.1`), pins.get(`${part.id}.2`)], value };
  });
  const model = {
    project: relative(work, join(project, `${name}.eprj3`)).replaceAll("\\","/"),
    schematicSha256: hash(contents),
    parts,
    pinCount: pins.size,
  };
  json(join(work, `${name}-readback.json`), { ...model, nets: sheet.nets });
  return model;
}

function deckFor(circuit, measurement) {
  const node = name => name === "GND" ? "0" : name;
  const { input, output } = measurement;

  return [
    "JLC schematic AC reproduction",
    `Vin ${input} 0 DC 0 AC 1`,
    ...circuit.parts.map(({ ref, pins, value }) => `${ref} ${pins.map(node).join(" ")} ${value.replace(/nF$/, "n")}`),
    acCommand(measurement),
    `.save v(${input}) v(${output})`,
    ".end",
  ].join("\n") + "\n";
}

export async function solveAC(deck) {
  const sim = new Simulation();
  let result;
  try {
    await sim.start();
    sim.setNetList(deck);
    result = await sim.runSim();
  } finally {
    await sim.stop?.();
  }
  if (!result?.data || !result.header.includes("AC Analysis")) throw new Error("No valid AC waveform");
  return result;
}

export async function simulate(circuit, measurement, work, suffix) {
  const deck = deckFor(circuit, measurement);
  writeFileSync(join(work, `${suffix}.cir`), deck);
  const result = await solveAC(deck);
  json(join(work, `${suffix}-waveform.json`), result);
  const vector = name => result.data.find(row => row.name.toLowerCase() === name.toLowerCase())?.values;
  const frequencies = vector("frequency");
  if (frequencies?.length !== sweepSettings(measurement).points) throw new Error("Incomplete AC sweep");
  const amplitude = (node, index) => {
    const v = vector(`v(${node})`)?.[index];
    if (!v) throw new Error(`Required waveform missing for ${node}`);
    return Math.hypot(v.real, v.img);
  };
  const gain = index => 20 * Math.log10(amplitude(measurement.output, index) / amplitude(measurement.input, index));
  const phase=measurement.phaseToleranceDeg!==undefined;
  const rows = phase ? transferPoints(result,measurement).map(p=>[p.frequencyHz,p.gainDb,p.phaseDeg])
    : frequencies.map(({ real }, index) => [real, gain(index)]);
  if (rows.some(row => !row.every(Number.isFinite))) throw new Error("Non-finite gain");
  const acceptance = evaluateAcceptance(rows, measurement);
  const csv = [phase?phaseHeader:"frequency_hz,gain_db", ...rows.map(row => row.join(","))];
  writeFileSync(join(work, `${suffix}-waveform.csv`), csv.join("\n") + "\n");
  const response=checkResponse(circuit.parts,measurement,rows);
  return { ...acceptance, ...(response?{response}:{}), deckSha256: hash(deck), engine: result.header.match(/^Command: (.+)$/m)?.[1] };
}

function connectedAfterRemoval(circuit, { input, output }, ref) {
  const parts = circuit.parts.filter(part => part.ref !== ref && !part.pins.includes("GND"));
  const reached = new Set([input]);
  for (let i = 0; i < parts.length; i++) {
    for (const { pins: [a, b] } of parts) {
      if (reached.has(a) || reached.has(b)) { reached.add(a); reached.add(b); }
    }
  }
  return reached.has(output);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
const [command, id, option, remove, outputOption, output] = process.argv.slice(2);
const spec = Object.hasOwn(cases, id) ? cases[id] : undefined;
if (!spec || !["inspect", "run"].includes(command) || (command === "run" &&
    (spec.ladder || option !== "--try" || !["R1","R2"].includes(remove) || (outputOption !== undefined && (outputOption !== "--out" || !output))))) {
  console.error("Usage: node repro.mjs inspect CASE | node repro.mjs run CASE --try R1|R2 [--out NEW_DIRECTORY]");
  console.error(`Cases: ${Object.keys(cases).join(", ")}`);
  process.exit(2);
}
if (command === "inspect") {
  const { parts } = spec.ladder ? ladderDesign(spec, id) : schematicDesign(spec, id);
  console.log(JSON.stringify({ title: spec.title, measurement: spec.measurement, parts }, null, 2));
} else {
  const out = resolve(output || join(projectRoot, "runs", `${id}-${Date.now()}`));
  mkdirSync(dirname(out), { recursive: true });
  mkdirSync(out);
  const baseline = buildCircuit(spec, out, "original");
  const original = await simulate(baseline, spec.measurement, out, "original");
  const report = {
    case: id, measurement: spec.measurement, trial: remove,
    origin: "ngspice on a deck derived from the saved .eprj3 schematic",
    baseline, original, decision: "unsupported", selected: baseline.project,
    reason: "Removing this resistor disconnects the input-to-probe resistive path",
  };
  if (!original.failed) throw new Error("The baseline did not reproduce the specified failure");
  if (connectedAfterRemoval(baseline, spec.measurement, remove)) {
    const candidate = buildCircuit(spec, out, "trial", remove);
    const reproduced = await simulate(candidate, spec.measurement, out, "trial");
    const sweep = checkSavedSweeps(out, "trial", spec.measurement.toleranceDb);
    const comparable = sweep.passed;
    const accepted = reproduced.failed && comparable;
    Object.assign(report, {
      candidate, reproduced, comparable, sweep, decision: accepted ? "accepted" : "rejected",
      selected: accepted ? candidate.project : baseline.project,
      reason: accepted ? "Same failed criterion and the entire sweep is within tolerance" :
        reproduced.failed ? "The sweep changed by more than the allowed tolerance" : "The original failure disappeared",
    });
  }
  json(join(out, "result.json"), report);
  console.log(JSON.stringify({ ...report, out }, null, 2));
}
}

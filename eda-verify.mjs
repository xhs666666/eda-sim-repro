import { execFileSync } from "node:child_process";
import { realpathSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [cli, reportFile, flag] = process.argv.slice(2);
if (!cli || !reportFile || (flag && flag !== "--selected-only")) {
  throw new Error("Usage: node eda-verify.mjs EDA_CLI RUN/result.json [--selected-only]");
}
const root = realpathSync(dirname(resolve(reportFile)));
const script = fileURLToPath(new URL("./eda-readback.js", import.meta.url));
const report = JSON.parse(readFileSync(reportFile, "utf8"));

function call(...args) {
  let stdout;
  try {
    stdout = execFileSync(cli, args, { encoding: "utf8", timeout: 22000 });
  } catch (error) {
    throw new Error(`EDA CLI ${args[0]} failed: ${error.stdout || error.stderr || error.message}`);
  }
  const receipt = JSON.parse(stdout);
  if (receipt.ok !== true) throw new Error(`EDA CLI ${args[0]} failed: ${JSON.stringify(receipt.error)}`);
  return receipt.value;
}

const results = [];
const attempts = report.steps
  ? report.steps.filter(step => step.project).map(step => [dirname(step.project), { project: step.project }])
  : [["trial", report.candidate]];
const targets = flag ? attempts.filter(([, model]) => model?.project === report.selected) : attempts;
for (const [name, model] of [["original", report.baseline], ...targets]) {
  if (!model) continue;
  if (!/^(original|trial(?:-[1-6])?)$/.test(name) || model.project !== `${name}/${name}.eprj3`) {
    throw new Error("Only generated demo projects are supported");
  }
  const path = realpathSync(join(root, model.project));
  if (relative(root, path) !== model.project) throw new Error("Project path escapes this run");
  const sheets = Object.keys(JSON.parse(readFileSync(path, "utf8")).profile.sheets);
  if (sheets.length !== 1) throw new Error("Expected one generated schematic page");
  const expected = JSON.parse(readFileSync(join(root, `${name}-readback.json`), "utf8"));
  const opened = call("open", "--path", path, "--headless", "false");
  if (!opened.sessionId || opened.path !== path) throw new Error("Unexpected EDA session identity");
  try {
    const observation = call("invoke", "--session", opened.sessionId, "--code-file", script,
      "--args", JSON.stringify({ pageId: sheets[0] }), "--timeout", "16000");
    const netlist = JSON.parse(observation.netlist);
    const components = new Map();
    for (const part of Object.values(netlist.components)) {
      const ref = part.props.Designator;
      if (!ref || components.has(ref)) throw new Error("Ambiguous designator in native netlist");
      components.set(ref, part);
    }
    const pins = new Map([...components].flatMap(([ref, part]) =>
      Object.values(part.pinInfoMap).map(pin => [`${ref}.${pin.number}`, pin.net])));
    const wanted = expected.nets.flatMap(net => net.pins.map(pin => [`${pin.ref}.${pin.num}`, net.name]));
    if (wanted.length !== pins.size || wanted.some(([key, net]) => pins.get(key) !== net)) {
      throw new Error("Native EDA export does not match the offline electrical connectivity");
    }
    for (const part of expected.parts) {
      const props = components.get(part.ref)?.props;
      if ((props?.Value ?? props?.Name) !== part.value) throw new Error(`EDA value differs for ${part.ref}`);
    }
    results.push({ project: model.project, pageId: observation.pageId, pinsChecked: pins.size, passivesChecked: expected.parts.length });
  } finally {
    call("session", "close", "--session", opened.sessionId, "--destroy");
  }
}
writeFileSync(join(root, "eda-verification.json"), JSON.stringify({ passed: true, results }, null, 2) + "\n");
console.log(JSON.stringify({ passed: true, results }, null, 2));

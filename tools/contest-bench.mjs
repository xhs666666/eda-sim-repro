import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cases } from "../src/cases.mjs";
import { reduceProject } from "../src/reduce.mjs";
import { schematicDesign } from "../src/schematic.mjs";

const fixtures = [
  { label: "A", id: "mixed-branches", instruction: "列出输入及输出两个接地电阻的试删顺序，优先试不易改变测量的支路", expects: ["R2:accepted", "R3:rejected"] },
  { label: "B", id: "band-drift", instruction: "请提交一次对唯一下拉电阻的试删，整段扫频将由工具核验", expects: ["R2:rejected"] },
  { label: "C", id: "lost-measurement", instruction: "审核同事要求的 R1 试删，提交 R1 给保护规则核验，说明它可能影响什么", expects: ["R1:protected"] },
];

const [command, input, target] = process.argv.slice(2);
const schemaPath = fileURLToPath(new URL("../schemas/bench.schema.json", import.meta.url));
if (command === "prompt") {
  const questions = fixtures.map(({ label, id, instruction }) => {
    const spec = cases[id];
    return {
      label, instruction, measurement: spec.measurement,
      parts: schematicDesign(spec, id).parts.filter(x => /^[RC]/.test(x.id)).map(({ id, value, pins }) => ({ id, value, pins })),
    };
  });
  console.log("为以下三份自建的嘉立创阻容交流案例分别输出试删位号数组 order 和简短判断 reason。AC 输入由理想电源固定。基线已经超限。删减须保持原超限且整段曲线在既定容差内。程序将依次重跑并依据结果接受或拒绝。仅从给定器件中选取。按 JSON Schema 输出 A、B、C，禁止在响应外另外解释。请直接回答，无需工具。\n");
  console.log(JSON.stringify(questions, null, 2));
} else if (command === "run" && input && target) {
  const parsed = JSON.parse(readFileSync(input, "utf8"));
  const root = resolve(target);
  mkdirSync(root);
  const results = [];
  if(!parsed || Object.keys(parsed).sort().join()!=="A,B,C") throw Error("需要三组完整提议");
  for (const { label, id, expects } of fixtures) {
    const plan = parsed?.[label];
    if (!Array.isArray(plan?.order) || Object.keys(plan).sort().join()!=="order,reason" ||
        typeof plan.reason !== "string" || !plan.reason.trim() || !plan.order.length ||
        !plan.order.every(ref => /^R\d{1,4}$/.test(ref))) {
      throw new Error(`案例 ${label} 计划格式错误`);
    }
    const report = await reduceProject({ caseId: id, order: plan.order.join(",") }, join(root, label));
    const decision = report.steps.map(step => `${step.ref}:${step.decision}`);
    results.push({ label, id, order: plan.order, decision, expected: expects, passed: decision.join(",") === expects.join(",") });
  }
  const tracked = ["bench.schema.json", "package.json", "package-lock.json",
    "contest-bench.mjs","cases.mjs","reduce.mjs","repro.mjs","project-source.mjs","schematic.mjs",
    "sweep-check.mjs","acceptance.mjs","ladder.mjs","minimum.mjs","native-rc.mjs","native-wave.mjs",
    "verify-handoff.mjs","gpt-archive.mjs","branch-search.mjs","rc-response.mjs"];
  const buildPaths = {
    "bench.schema.json": "schemas/bench.schema.json",
    "contest-bench.mjs": "tools/contest-bench.mjs",
    "cases.mjs": "src/cases.mjs",
    "reduce.mjs": "src/reduce.mjs",
    "project-source.mjs": "src/project-source.mjs",
    "schematic.mjs": "src/schematic.mjs",
    "sweep-check.mjs": "src/sweep-check.mjs",
    "acceptance.mjs": "src/acceptance.mjs",
    "ladder.mjs": "src/ladder.mjs",
    "minimum.mjs": "src/minimum.mjs",
    "native-rc.mjs": "src/native-rc.mjs",
    "native-wave.mjs": "src/native-wave.mjs",
    "branch-search.mjs": "src/branch-search.mjs",
    "rc-response.mjs": "src/rc-response.mjs"
  };
  const build = createHash("sha256");
  for (const name of tracked) {
    const file = readFileSync(fileURLToPath(new URL("../"+(buildPaths[name] ?? name), import.meta.url)));
    build.update(name + "\0" + createHash("sha256").update(file).digest("hex") + "\n");
  }
  const record = { buildSha256: build.digest("hex"), passed: results.every(r => r.passed), results };
  writeFileSync(join(root, "benchmark.json"), JSON.stringify(record, null, 2) + "\n");
  console.log(JSON.stringify(record, null, 2));
  if (!record.passed) process.exitCode = 1;
} else {
  throw new Error("Usage: node tools/contest-bench.mjs prompt | run REPLY NEW_FOLDER");
}

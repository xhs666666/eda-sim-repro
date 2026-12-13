import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cases } from "./cases.mjs";
import { reduceProject } from "./reduce.mjs";
import { schematicDesign } from "./schematic.mjs";

const fixtures = [
  { label: "A", id: "mixed-branches", instruction: "列出输入及输出两个接地电阻的试删顺序，优先试不易改变测量的支路", expects: ["R2:accepted", "R3:rejected"] },
  { label: "B", id: "band-drift", instruction: "请提交一次对唯一下拉电阻的试删，整段扫频将由工具核验", expects: ["R2:rejected"] },
  { label: "C", id: "lost-measurement", instruction: "审核同事要求的 R1 试删，提交 R1 给保护规则核验，说明它可能影响什么", expects: ["R1:protected"] },
];

const [command, input, target] = process.argv.slice(2);
const schemaPath = fileURLToPath(new URL("bench.schema.json", import.meta.url));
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
} else if (command === "ollama" && input && target) {
  const local = "http://127.0.0.1:11434";
  const name = "qwen2.5:7b";
  const tags = await fetch(local + "/api/tags", { signal: AbortSignal.timeout(5000) });
  if (!tags.ok) throw new Error("无法读取本机 Ollama 的模型列表");
  const installed = (await tags.json()).models.find(model => model.name === name);
  if (!installed) throw new Error("本机 Ollama 缺少 qwen2.5:7b");
  const res = await fetch(local + "/api/generate", {
    method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(285000),
    body: JSON.stringify({
      model: name, stream: false, think: false, prompt: readFileSync(input, "utf8"),
      format: JSON.parse(readFileSync(schemaPath, "utf8")),
      options: { temperature: 0, num_predict: 320 },
    }),
  });
  if (!res.ok) throw new Error(`Ollama 模型响应失败（HTTP ${res.status}）`);
  const result = await res.json();
  const out = resolve(target);
  mkdirSync(out);
  writeFileSync(join(out, "reply.json"), result.response + "\n");
  const identity = { vendor: "Alibaba Cloud", model: name, digest: installed.digest,
    doneReason: result.done_reason, outputTokens: result.eval_count };
  writeFileSync(join(out, "model.json"), JSON.stringify(identity, null, 2) + "\n");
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
    "verify-handoff.mjs","branch-search.mjs","rc-response.mjs"];
  const build = createHash("sha256");
  for (const name of tracked) {
    const file = readFileSync(fileURLToPath(new URL(name, import.meta.url)));
    build.update(name + "\0" + createHash("sha256").update(file).digest("hex") + "\n");
  }
  const record = { buildSha256: build.digest("hex"), passed: results.every(r => r.passed), results };
  writeFileSync(join(root, "benchmark.json"), JSON.stringify(record, null, 2) + "\n");
  console.log(JSON.stringify(record, null, 2));
  if (!record.passed) process.exitCode = 1;
} else {
  throw new Error("Usage: node contest-bench.mjs prompt | ollama PROMPT NEW_FOLDER | run REPLY NEW_FOLDER");
}

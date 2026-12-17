import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const caseId = process.argv[2];
if (!caseId) throw new Error("Usage: node tools/model-plan.mjs CASE");
const entry = fileURLToPath(new URL("../repro.mjs", import.meta.url));
const { measurement, parts } = JSON.parse(execFileSync(process.execPath, [entry, "inspect", caseId], { encoding: "utf8" }));
const selection = process.argv.includes("--sequence")
  ? "请识别输入旁路和输出负载，选择可以依次试删的旁路电阻。把更可能不影响原始超限的候选列在前面。工具会在每步独立重跑并保留或拒绝该删减。"
  : "请仅依据器件连接，从 R1 和 R2 中选择一个元件做一次试删。工具会随后实际重跑。";
console.log(`你在复核一份自建的嘉立创阻容仿真样板。基线已违反所附测量判据，VIN 由理想电压源激励。${selection} 工具始终同时要求原限值仍未通过，且该次读数与原始基线的绝对差值在容差内。容差不得加减到原限值。请仅依据提供的数据回答，不需要调用工具。\n\n${JSON.stringify({ measurement, parts }, null, 2)}`);

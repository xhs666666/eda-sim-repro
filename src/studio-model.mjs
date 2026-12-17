import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const schema = name => fileURLToPath(new URL("../schemas/"+name, import.meta.url));

async function ask(prompt, dir, prefix, outputSchema) {
  const name = process.env.REPRO_CODEX_MODEL || "gpt-6.2-sol";
  if(!/^gpt-[a-z0-9.-]+$/i.test(name)) throw Error("单模型入口仅接受 GPT");
  const reply = join(dir, prefix + "-reply.json");
  await writeFile(join(dir, prefix + "-input.txt"), prompt + "\n");
  const cwd = await mkdtemp(join(tmpdir(), "jlc-repro-model-"));
  try {
    const invocation = run("codex", [
      "exec", "--skip-git-repo-check", "--ephemeral", "--disable", "hooks", "--disable", "plugins",
      "--disable", "apps", "--ignore-rules", "--sandbox", "read-only",
      "-m", name, "--output-schema", schema(outputSchema), "-o", reply, "--json", "-",
    ], { cwd, timeout: 120000, maxBuffer: 1024 * 1024 });
    invocation.child.stdin.on("error", () => {});
    invocation.child.stdin.end(prompt);
    const { stdout, stderr } = await invocation;
    await writeFile(join(dir, prefix + "-events.jsonl"), stdout);
    if (stderr) await writeFile(join(dir, prefix + "-diagnostics.txt"), stderr);
  } catch (error) {
    if (error.code === "ENOENT") throw new Error("模型试删需要已安装并登录的 Codex CLI");
    if (error.killed) throw new Error("模型响应超时，请重试或选择按拓扑试删");
    throw new Error("模型调用失败，请检查 Codex CLI 的登录状态和所选模型");
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
  const payload = await readFile(reply, "utf8").catch(error => {
    if (error.code === "ENOENT") throw new Error("模型调用没有返回计划，请检查配置后重试");
    throw error;
  });
  return { ...JSON.parse(payload), provider: "OpenAI", name };
}

export async function proposeSample(data, dir) {
  const prompt = [
    "你是嘉立创自建 RC 样板的仿真复现助手。基线增益已实测超限，输入由理想电压源激励。",
    "只用下面的数据提出不同的试删位号并解释风险。若同时有输入旁路及输出负载，列出两项，以便分别验证。",
    "每次试删接续此前已接受的删减，始终与原始基线比较。接受或拒绝由独立仿真决定，要求原超限仍在且整段扫频均在容差内。",
    "若只有明显会改变波形的输出负载，可以提出试删，让程序实际验证并记录拒绝。",
    "只输出符合 Schema 的 order 和 reason。无需工具。",
    JSON.stringify(data, null, 2),
  ].join("\n");
  const reply = await ask(prompt, dir, "model", "sequence-plan.schema.json");
  const { order, reason } = reply;
  if (!Array.isArray(order) || !order.length || !order.every(ref => typeof ref === "string") ||
      typeof reason !== "string" || !reason.trim()) throw new Error("模型返回的试删计划不完整");
  return reply;
}

export async function proposeNext(data, dir, turn) {
  const prompt = [
    "你负责缩小一份可公开的嘉立创无源 RC 工程，同时保留已经观察到的交流增益超限及整段扫频曲线。",
    "输入由理想 AC 电压源驱动。目标是在剩余次数内删掉尽量多的确实无关支路，没有给定待删位号。",
    "每轮只从 remaining 选一只接地电阻提交试删；若没有值得尝试的候选，令 ref 为空字符串。",
    "topology 是已接受删减后的当前拓扑。previous 是此前独立 ngspice 的真实复验结果，请据此选下一步。",
    "每轮由程序从写盘原理图重读网表，所有候选始终与原始基线比较。若提供多项验收，每项通过或失败状态均须保持。你只提议，程序负责判定。",
    "输出 JSON 字段 ref 和 reason，无需工具。",
    JSON.stringify(data, null, 2),
  ].join("\n");
  const reply = await ask(prompt, dir, "model-turn-" + turn, "next-plan.schema.json");
  if (typeof reply.ref !== "string" || typeof reply.reason !== "string" || !reply.reason.trim()) {
    throw new Error("模型没有返回可用的逐轮试删计划");
  }
  return reply;
}

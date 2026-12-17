import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const [caseId, modelReply, output] = process.argv.slice(2);
if (!caseId || !modelReply || !output) {
  throw new Error("Usage: node tools/apply-plan.mjs CASE MODEL_REPLY NEW_DIRECTORY");
}
const plan = JSON.parse(readFileSync(modelReply, "utf8"));
if (!plan || Object.keys(plan).sort().join(",") !== "reason,remove,verification" ||
    !["R1", "R2"].includes(plan.remove) ||
    typeof plan.reason !== "string" || typeof plan.verification !== "string") {
  throw new Error("Invalid model plan");
}
const entry = fileURLToPath(new URL("../repro.mjs", import.meta.url));
execFileSync(process.execPath, [entry, "run", caseId, "--try", plan.remove, "--out", output], {
  stdio: "inherit", timeout: 30000,
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { reduceProject } from "../src/reduce.mjs";
import { cases } from "../src/cases.mjs";

const [caseId, file, output] = process.argv.slice(2);
if (!Object.hasOwn(cases, caseId) || !file || !output) {
  throw new Error("Usage: node tools/apply-sequence.mjs CASE MODEL_PLAN NEW_OUTPUT_DIRECTORY");
}
const plan = JSON.parse(readFileSync(file, "utf8"));
if (!Array.isArray(plan?.order) || !plan.order.length || !plan.order.every(ref => /^[RC]\d{1,4}$/.test(ref))) {
  throw new Error("Model plan must supply a sequence of supported reference designators");
}
console.log(JSON.stringify(await reduceProject({ caseId, order: plan.order.join(",") }, resolve(output)), null, 2));

import { compareNativeCsv } from "../src/native-wave.mjs";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { sha256 } from "../src/native-rc.mjs";

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const [project,config,target,reference]=process.argv.slice(2);
  if (!/\.cir$/i.test(project??"") || !config || !target) throw new Error("用法 node tools/import-ac.mjs INPUT.cir CONFIG.json NEW_DIR [waveform.csv]");
  const {reduceProject}=await import("../src/reduce.mjs");
  const {verifyHandoff}=await import("../verify-handoff.mjs");
  const settings=JSON.parse(readFileSync(config,"utf8"));
  mkdirSync(dirname(target),{recursive:true});
  const report=await reduceProject({...settings, project},target);
  const result=await verifyHandoff(target,{wave:true});
  if (!result.sourceVerified) throw new Error("来源未核对");
  const summary={source:report.source,engine:report.original.engine,measurement:report.measurement,
    samples:result.points.length,baseline:result.baseline,handoff:result.handoff,removed:result.removed,
    checks:result.baselineChecks,verified:result.verified,livePageVerified:false};
  if (reference) {
    const bytes=readFileSync(reference);
    summary.csvSha256=sha256(bytes);
    summary.comparison=compareNativeCsv(bytes.toString("utf8"),result.points,result.measurement);
    if (!summary.comparison.passed) process.exitCode=1;
  }
  const text=JSON.stringify(summary,null,2);
  writeFileSync(join(target,"source-comparison.json"),text+"\n");
  console.log(text);
}

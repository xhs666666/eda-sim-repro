import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { unzipSync, zipSync } from "fflate";
import { networkFor } from "./network.mjs";

// Only embed the audited public fixture. Never include a user's most recent Studio run.
const source = path => readFileSync(new URL(path,import.meta.url));
const fixture = "evidence/decision-082/dual-rc-review.zip";
const digest = "f90e295aa8de75e3a8ee5aa63345f0764d9190e729cfec5997b8fad02de92392";

export function buildDemo(kind="dual") {
  const phase = kind==="phase-guard";
  if (!phase && kind!=="dual") throw Error("未知回放样板");
  const zip = source(phase ? "evidence/import-090/phase-guard.zip" : fixture);
  const expected = phase ? "64ba1aab2f238c39df0edf171fac061754f3cc8f6e945ec4ed85cba84307d62c" : digest;
  if (createHash("sha256").update(zip).digest("hex")!==expected) throw Error("离线演示样板校验失败");
  const files = unzipSync(zip);
  const report = JSON.parse(Buffer.from(files["result.json"]));
  const folder=phase ? report.selected.split("/")[0]+"/" : "selected/";
  const project = Object.fromEntries(Object.entries(files).filter(([key])=>key.startsWith(folder)));
  const data = {"evidence.zip":zip.toString("base64"),"project.zip":Buffer.from(zipSync(project,{mtime:new Date(2026,11,13)})).toString("base64")};
  for (const [key,bytes] of Object.entries(files)) {
    if (key==="result.json" || key.endsWith("-waveform.csv")) data[key]=Buffer.from(bytes).toString("utf8");
  }
  const json=JSON.stringify({data,network:networkFor(report)}).replaceAll("<","\\u003c");
  const html=source("web/index.html").toString();
  const csp="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; base-uri 'none'; form-action 'none'";
  return html.replace('<link rel="stylesheet" href="/studio.css">',()=>
    '<meta http-equiv="Content-Security-Policy" content="'+csp+'">\n<style>'+source("web/studio.css")+'</style>')
    .replace('<script type="module" src="/studio.js"></script>',()=>
      '<script id="offline-payload" type="application/json">'+json+'</script>\n<script type="module">'+source("web/studio.js")+'</script>')
    .replace("<title>仿真复现工作台</title>",phase ? "<title>RC 网表 · 幅相验收回放</title>" : "<title>三级 RC · 离线复验回放</title>")
    .replace("本机运行 <span>ngspice</span>","离线回放")
    .replace('id="toggle-settings"','id="toggle-settings" hidden')
    .replace('id="rail"','id="rail" hidden');
}

if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const target=resolve("runs/RC-083-demo.html");
  mkdirSync(dirname(target),{recursive:true});
  writeFileSync(target,buildDemo());
  const phaseTarget=resolve("runs/RC-090-demo.html");
  writeFileSync(phaseTarget,buildDemo("phase-guard"));
  console.log(target,phaseTarget);
}

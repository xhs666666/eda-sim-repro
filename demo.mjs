import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { unzipSync, zipSync } from "fflate";
import { networkFor, minimumView } from "./network.mjs";

// Only embed the audited public fixture. Never include a user's most recent Studio run.
const source = path => readFileSync(new URL(path,import.meta.url));
const fixtures={
  bandpass:["mixed-0100/series","245813d53d3d139a25fa9336cfa1dfdbc8d2bdf52f3e8777457d41b8b57e3bff"],
  bandMinimum:["mixed-0100/compact","1410f977604fb1e0b8109d0f3c0e7be36722c1c97ac7de5e2c51b8529e3bbcb2"],
  dual:["decision-082/dual-rc-review","f90e295aa8de75e3a8ee5aa63345f0764d9190e729cfec5997b8fad02de92392"],
  "phase-guard":["import-090/phase-guard","64ba1aab2f238c39df0edf171fac061754f3cc8f6e945ec4ed85cba84307d62c"],
  series:["import-091/series","ffe3b552d3f9f114c2ad6169b98f552e61ff42a4921fd3cf57442d96313ffe71"],
  compact:["import-091/compact","8bf82fd21ebd880905da9461a0f690b9f5842877a5407549147997c8a15016ae"],
};
function readFixture(kind) {
  const [path,expected]=fixtures[kind];
  const zip=source("evidence/"+path+".zip");
  if (createHash("sha256").update(zip).digest("hex")!==expected) throw Error("离线演示样板校验失败");
  const files = unzipSync(zip);
  const report = JSON.parse(Buffer.from(files["result.json"]));
  const folder=kind!=="dual" ? report.selected.split("/")[0]+"/" : "selected/";
  const project = Object.fromEntries(Object.entries(files).filter(([key])=>key.startsWith(folder)));
  const data = {"evidence.zip":zip.toString("base64"),"project.zip":Buffer.from(zipSync(project,{mtime:new Date(2026,11,13)})).toString("base64")};
  for (const [key,bytes] of Object.entries(files)) {
    if (key==="result.json" || key.endsWith("-waveform.csv")) data[key]=Buffer.from(bytes).toString("utf8");
  }
  if(kind==="compact" || kind==="bandMinimum") return {data,view:minimumView(report,file=>data[file])};
  return {data,network:networkFor(report)};
}

export function buildDemo(kind="dual") {
  if(!["dual","phase-guard","series","bandpass"].includes(kind)) throw Error("未知回放样板");
  const payload=readFixture(kind);
  if(kind==="series") payload.compact=readFixture("compact");
  if(kind==="bandpass") payload.compact=readFixture("bandMinimum");
  const json=JSON.stringify(payload).replaceAll("<","\\u003c");
  const html=source("web/index.html").toString();
  const csp="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; base-uri 'none'; form-action 'none'";
  return html.replace('<link rel="stylesheet" href="/studio.css">',()=>
    '<meta http-equiv="Content-Security-Policy" content="'+csp+'">\n<style>'+source("web/studio.css")+'</style>')
    .replace('<script type="module" src="/studio.js"></script>',()=>
      '<script id="offline-payload" type="application/json">'+json+'</script>\n<script type="module">'+source("web/studio.js")+'</script>')
    .replace("<title>仿真复现工作台</title>",kind==="bandpass" ? "<title>四级 RC · 带通精简对照</title>" : kind==="series" ? "<title>三级 RC · 精简方案对照</title>" : kind==="phase-guard" ? "<title>RC 网表 · 幅相验收回放</title>" : "<title>三级 RC · 离线复验回放</title>")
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
  const seriesTarget=resolve("runs/RC-091-demo.html");
  writeFileSync(seriesTarget,buildDemo("series"));
  const bandTarget=resolve("runs/RC-0100-demo.html");
  writeFileSync(bandTarget,buildDemo("bandpass"));
  console.log(target,phaseTarget,seriesTarget,bandTarget);
}

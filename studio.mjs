import { reviewSample } from "./src/deepseek-review.mjs";
import { replayTrial } from "./gpt-archive.mjs";
import { stageMap } from "./src/ladder.mjs";
import { readUpload } from "./src/native-rc.mjs";
import { validateMeasurement } from "./src/acceptance.mjs";
import { buildDemo } from "./tools/demo.mjs";
import { networkFor, minimumView } from "./src/network.mjs";
import { live as dualProviders } from './decision-080/decision.mjs';
import { run as runDecision, decisionFiles } from "./decision-080/cli.mjs";
import { analyze } from "./src/active.mjs";
import { exportMinimum } from "./src/export-minimum.mjs";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { zipSync } from "fflate";
import { reduceProject } from "./src/reduce.mjs";
import { proposeSample } from "./src/studio-model.mjs";
import { cases } from "./src/cases.mjs";
import { compareLadder, archivedCase } from "./tools/ladder-bench.mjs";
import { buildEvidenceManifest } from "./verify-handoff.mjs";

const root = dirname(fileURLToPath(import.meta.url));
const runs = join(root, "runs", "studio");
mkdirSync(runs, { recursive: true });
const port = Number(process.env.REPRO_STUDIO_PORT ?? 4317);
const allowedHost = `127.0.0.1:${port}`;
const assets = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/studio.css": ["studio.css", "text/css; charset=utf-8"],
  "/studio.js": ["studio.js", "text/javascript; charset=utf-8"],
};
let active = false;
let officialDeepSeek=process.env.DEEPSEEK_API_KEY?.trim();
const dualSettings=()=>({...process.env,DEEPSEEK_API_KEY:officialDeepSeek});

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers });
  res.end(body);
}
const json = (res, status, data) => send(res, status, JSON.stringify(data), { "Content-Type": "application/json; charset=utf-8" });

async function readInput(req) {
  const chunks=[];
  let size=0;
  for await (const chunk of req) {
    chunks.push(Buffer.from(chunk));
    size+=Buffer.byteLength(chunk);
    if (size > 98304) throw new Error("请求内容超过可处理长度");
  }
  const input=JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if(!input || typeof input!=="object" || Array.isArray(input)) throw Error("请求格式无效");
  if(size>8192 && (!input.upload || Buffer.byteLength(JSON.stringify({...input,upload:undefined}))>8192))
    throw Error("请求内容超过可处理长度");
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("需要有效的运行参数");
  for (const field of ["project", "caseId", "input", "output", "order"]) {
    if (input[field] !== undefined && typeof input[field] !== "string") throw new Error(`参数格式无效 ${field}`);
  }
  return input;
}

function projectFiles(folder, prefix) {
  const tree = readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && /\.(eprj3|esch2|ecfg|evar)$/i.test(entry.name));
  return Object.fromEntries(tree.map(entry => {
    const path = join(entry.parentPath, entry.name);
    return [prefix + "/" + relative(folder, path).replaceAll("\\", "/"), readFileSync(path)];
  }));
}

function sendZip(res, files, name) {
  return send(res, 200, Buffer.from(zipSync(files)), {
    "Content-Type": "application/zip",
    "Content-Disposition": 'attachment; filename="' + name + '"',
  });
}

function archiveName(report,kind) {
  if(!report.waveformHeader || !Number.isInteger(report.finalPartCount))
    return kind==="project"?"reproduction.zip":"reproduction-evidence.zip";
  const method=report.planSource==="exhaustive"?"minimum":"trial";
  return method+"-"+report.finalPartCount+"-parts-"+kind+".zip";
}

function artifact(res, id, file) {
  const root = join(runs, id);
  const comparisonPath = join(root, "comparison.json");
  const comparison = existsSync(comparisonPath) ? JSON.parse(readFileSync(comparisonPath, "utf8")) : null;
  const dir = comparison ? join(root, comparison.outcomes.at(-1).strategy) : root;
  if (file === "comparison.json" && comparison) return json(res, 200, comparison);
  const modelTurn = /^model-turn-[1-6]-(?:input\.txt|reply\.json)$/;
  if (file === "evidence.zip") {
    const report = JSON.parse(readFileSync(join(dir, "result.json"), "utf8"));
    if (report.format === "decision-080") {
      const files = decisionFiles(dir,report.attempts);
      files["manifest.json"] = readFileSync(join(dir,"manifest.json"));
      return sendZip(res,files,"decision-080-evidence.zip");
    }
    const files = {};
    const activeFilter = report.format === "active-070";
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const name = entry.name;
      if (entry.isDirectory() && (/^(original|trial-[1-6])$/.test(name) || (activeFilter && name==="selected"))) {
        Object.assign(files, projectFiles(join(dir, name), name));
      }
      if (entry.isFile() && activeFilter &&
          /^(selected-readback\.json|trace-[0-3]\.json|ideal-[0-3]\.(cir|csv)|vendor-[0-3]\.template)$/.test(name)) {
        files[name] = readFileSync(join(dir,name));
      }
      if (entry.isFile() && (/^(original|handoff|trial-[1-6])(?:\.cir|-readback\.json|-waveform\.csv)$/.test(name) || modelTurn.test(name) ||
        ["result.json", "source.cir", "model-input.txt", "model-reply.json", "model.json", "benchmark.json", "gpt-history.json"].includes(name))) {
        files[name] = readFileSync(join(dir, name));
      }
    }
    if (comparison) {
      files["comparison.json"] = readFileSync(comparisonPath);
      Object.assign(files, projectFiles(join(root, "fixture"), "fixture"));
      for (const name of ["topology", "heuristic"]) {
        files["comparison/" + name + ".json"] = readFileSync(join(root, name, "result.json"));
      }
    }
    files["README.txt"] = Buffer.from([
      "嘉立创 EDA 仿真复验证据",
      "保留工程 " + (activeFilter ? report.selected.project : report.selected),
      ...(activeFilter ? ["OPAx333 为带告警的历史波形回放，理想跟随器由本机独立复算。仅供排查。"] : []),
      ...(report.source?.type === "spice-ac" ? ["含本地原始网表 source.cir，分享前请检查文件内容。波形为独立 ngspice 复算。"] : []),
      ...(report.planSource === "exhaustive" ? ["独立枚举生成的最小方案，不计为 AI 试删结果。"] : []),
      ...(report.model?.mode==="deepseek-live" ? ["本次由 DeepSeek 提议，另附 GPT 0.3.0 历史回答。两者使用同一电路，提示词不同。"] : []),
      ...(report.model?.mode==="recorded" ? ["GPT 提议取自 0.3.0 历史案例 "+report.model.label+"，本轮重新仿真。model-reply.json 为历史原文。model.json 和 benchmark.json 对应原始三例。"] : []),
      "result.json 记录验收条件、候选和判定。",
      activeFilter ? "含逐脚回读、理想网表与幅相 CSV、厂商模板及历史记录，不含厂商模型。"
        : "各工程附对应的网表、逐脚回读和实测扫频 CSV。",
      "在参赛源码目录安装依赖，再运行 node verify-handoff.mjs <证据解压目录>。",
      "manifest.json 供交接时核对文件字节。",
    ].join("\n") + "\n");
    files["manifest.json"] = buildEvidenceManifest(files);
    return sendZip(res, files, archiveName(report,"evidence"));
  }
  if (file === "project.zip") {
    const report = JSON.parse(readFileSync(join(dir, "result.json"), "utf8"));
    if (report.format==="decision-080" && report.selected?.project==="selected/selected.eprj3") {
      return sendZip(res,projectFiles(join(dir,"selected"),"selected"),"decision-080-project.zip");
    }
    if (report.format==="active-070" && report.selected?.project==="selected/selected.eprj3") {
      return sendZip(res,projectFiles(join(dir,"selected"),"selected"),"sallen-key-review.zip");
    }
    if (!/^(original|trial-[1-6])\/(original|trial-[1-6])\.eprj3$/.test(report.selected)) {
      throw new Error("无法定位保存的工程");
    }
    return sendZip(res, projectFiles(join(dir, dirname(report.selected)), "reproduction"), archiveName(report,"project"));
  }
  if (file === "model-input.txt" || (modelTurn.test(file) && file.endsWith(".txt"))) {
    return send(res, 200, readFileSync(join(dir, file)), { "Content-Type": "text/plain; charset=utf-8" });
  }
  if (["result.json", "model-reply.json"].includes(file) || modelTurn.test(file) || /^(original|trial-(?:[1-9]|1[0-6]))-waveform\.csv$/.test(file)) {
    return send(res, 200, readFileSync(join(dir, file)), {
      "Content-Type": file.endsWith(".json") ? "application/json" : "text/csv; charset=utf-8",
    });
  }
  return json(res, 404, { error: "没有这个结果文件" });
}

export async function handle(req, res) {
  if (req.headers.host !== allowedHost) return json(res, 403, { error: "请使用本机工作台地址" });
  const route = new URL(req.url, `http://${allowedHost}`).pathname;
  try {
    if(req.method==="GET" && route==="/api/deepseek-status")
      return json(res,200,{configured:Boolean(officialDeepSeek)});
    if (req.method === "GET" && route === "/api/dual-status") {
      // Validate configuration locally. Do not call an endpoint or return provider details.
      try { dualProviders(dualSettings()); } catch { return json(res,200,{configured:false}); }
      return json(res,200,{configured:true});
    }
    const createMinimum = route.match(/^\/api\/minimum\/([a-f0-9-]{36})$/);
    if (req.method==="GET" && ["/phase-guard.cir","/three-stage.cir","/bandpass.cir"].includes(route))
      return send(res,200,readFileSync(join(root,"examples/native-rc",route.slice(1))),{"Content-Type":"text/plain; charset=utf-8"});
    if (req.method === "POST" && (route === "/api/run" || route==="/api/inspect" || createMinimum)) {
      if ((req.headers.origin && req.headers.origin !== `http://${allowedHost}`) ||
          !req.headers["content-type"]?.startsWith("application/json")) {
        return json(res, 403, { error: "请在本机工作台发起复验" });
      }
      if (active) return json(res, 409, { error: "已有任务运行，请在完成后重试" });
      active = true;
      try {
        const id = randomUUID();
        if (createMinimum) {
          const source = join(runs,createMinimum[1]);
          const summary = join(source,"comparison.json");
          const strategy = existsSync(summary) ? JSON.parse(readFileSync(summary,"utf8")).outcomes.at(-1).strategy : "";
          if (!["","topology","heuristic","adaptive"].includes(strategy)) throw new Error("缺少策略记录");
          const {report} = await exportMinimum(join(source,strategy),join(runs,id));
          const view=minimumView(report,file=>readFileSync(join(runs,id,file),"utf8"));
          return json(res,200,{id, finalParts:report.finalPartCount, selected:report.selected,view});
        }
        const input = await readInput(req);
        if (route==="/api/inspect") {
          const {spec,sweep,parts}=readUpload(input.upload);
          const {input:vin,output}=spec.core;
          const {startHz,stopHz,points,pointsPerDecade}=sweep;
          const i=Math.max(0,Math.min(points-1,Math.round(pointsPerDecade?
            Math.log10(1000/startHz)*pointsPerDecade:(1000-startHz)*(points-1)/(stopHz-startHz))));
          const hz=i===points-1?stopHz:pointsPerDecade?startHz*10**(i/pointsPerDecade):startHz+i*(stopHz-startHz)/(points-1);
          validateMeasurement({sweep,hz,minDb:-18,toleranceDb:0.1});
          return json(res,200,{input:vin,output,sweep,hz,levels:spec.ladder.levels,stages:stageMap(spec.ladder),parts:parts.length,
            branches:spec.others.map(p=>p.id)});
        }
        if(Object.hasOwn(input,"upload") && (input.project!==undefined || input.caseId!==undefined ||
          (input.strategy!==undefined && input.strategy!=="sensitivity"))) throw Error("本地文件仅允许单独在本机复验");
        const path = join(runs, id);
        const respond = report => json(res,200,{id,...report,network:networkFor(report)});
        if (input.caseId?.startsWith("gpt-")) {
          if(input.strategy==="deepseek" && Object.keys(input).length===2 && /^gpt-[ABC]$/.test(input.caseId)) {
            if(req.headers.origin!=="http://"+allowedHost) return json(res,403,{error:"仅允许从本机工作台发起复核"});
            return respond(await reviewSample(input.caseId.slice(4),path,officialDeepSeek));
          }
          if(Object.keys(input).length!==1 || !/^gpt-[ABC]$/.test(input.caseId))
            throw Error("模型记录仅允许按原始样板复验");
          return respond(await replayTrial(input.caseId.slice(4),path));
        }
        if (input.caseId==="decision-080") {
          const live = input.strategy === "dual-model";
          if (Object.keys(input).length !== (live ? 2 : 1)) throw Error("双路试删仅支持固定三级 RC 样板");
          if (live && req.headers.origin !== "http://" + allowedHost)
            return json(res,403,{error:"请在本机工作台确认双模型请求"});
          await runDecision(live ? "live" : "offline",path,live?dualProviders(dualSettings()):undefined);
          return respond(JSON.parse(readFileSync(join(path,"result.json"),"utf8")));
        }
        if (input.caseId==="active-070") {
          if (Object.keys(input).length!==1) throw Error("有源回放仅支持固定样板与原始扫频条件");
          return respond(await analyze(path));
        }
        const live = input.strategy === "model";
        const replay = input.strategy === "replay";
        if (replay) {
          if (input.project || input.order?.trim()) throw new Error("历史回放只支持原始样板和默认顺序");
          archivedCase(input.caseId);
          input.audit = true;
        }
        if (!input.project && !input.order?.trim() && Object.hasOwn(cases, input.caseId) && cases[input.caseId].ladder) {
          const { comparison, report } = await compareLadder({
            mode: live ? "live" : replay ? "replay" : "rules", target: path, caseId: input.caseId, settings: input,
          });
          return respond({...report,comparison});
        }
        const result = await reduceProject(input, path, live ? proposeSample : undefined);
        return respond(result);
      } finally {
        active = false;
      }
    }
    const demos={"/analysis-demo.html":"analysis","/demo.html":"dual","/phase-demo.html":"phase-guard","/compare-demo.html":"series","/band-demo.html":"bandpass"};
    if (req.method==="GET" && Object.hasOwn(demos,route)) {
      return send(res,200,buildDemo(demos[route]),{"Content-Type":"text/html; charset=utf-8"});
    }
    if (req.method === "GET" && Object.hasOwn(assets, route)) {
      const [file, type] = assets[route];
      return send(res, 200, readFileSync(join(root, "web", file)), { "Content-Type": type });
    }
    const match = route.match(/^\/api\/results\/([a-f0-9-]{36})\/([\w.-]+)$/);
    if (req.method === "GET" && match) return artifact(res, match[1], match[2]);
    return json(res, 404, { error: "此页面不存在" });
  } catch (error) {
    const message = error.code === "ENOENT" ? "找不到工程或结果文件，请核对路径" : error.message;
    return json(res, 422, { error: message });
  }
}

export function startStudio({deepseekKey=officialDeepSeek}={}) {
  officialDeepSeek=deepseekKey?.trim();
  return createServer(handle).listen(port,"127.0.0.1",()=>console.log("仿真复现工作台 http://"+allowedHost));
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) startStudio();

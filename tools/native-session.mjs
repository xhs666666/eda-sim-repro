import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { sha256 } from "../src/native-rc.mjs";
import { verifyHandoff } from "../verify-handoff.mjs";

// Only this fixed function runs in the host. All caller values use CLI args.
export async function runOnPage(eda, request) {
  const {projectUuid,documentUuid,action}=request;
  if (!/^[0-9a-f]{16,64}$/i.test(projectUuid??"") || !/^[0-9a-f]{16,64}$/i.test(documentUuid??"") ||
      !["capture","push"].includes(action)) throw new Error("Invalid simulation target");
  async function check() {
    const doc=await eda.dmt_SelectControl.getCurrentDocumentInfo();
    if (doc?.parentProjectUuid!==projectUuid || doc.uuid!==documentUuid || doc.documentType!==8) {
      throw new Error("Expected the specified active type 8 page");
    }
  }
  async function snapshot() {
    await check();
    const file=await eda.sch_ManufactureData.getSimulationNetlistFile("rc-export.cir","Ngspice");
    if (!file || file.size>65536) throw new Error("Missing or oversized simulation netlist");
    const text=await file.text();
    await check();
    if (!text.trim() || text.length>65536) throw new Error("Invalid simulation netlist");
    return text;
  }
  const netlist=await snapshot();
  if (netlist!==await snapshot()) throw new Error("Simulation page changed between exports");
  if (action==="capture") return {projectUuid,documentUuid,documentType:8,netlist};
  const {points}=request;
  if (netlist!==request.netlist || !Array.isArray(points) || points.length<21 || points.length>1001 ||
      !points.every(({frequencyHz,gainDb,phaseDeg},i)=>[frequencyHz,gainDb,phaseDeg].every(Number.isFinite) &&
        frequencyHz>(i?points[i-1].frequencyHz:0))) throw new Error("Source or points changed");
  await check();
  const response=await eda.sch_SimulationEngine.pushData("SIMULATION_RESULT",{analysis:"ac",points});
  if (response===false) throw new Error("EDA rejected the event");
  if (netlist!==await snapshot()) throw new Error("Page changed after push. Do not retry automatically.");
  return {projectUuid,documentUuid,documentType:8,eventDispatched:true,displayVerified:false,samples:points.length};
}

function invoke(cli,session,request) {
  if (!/^[a-f0-9-]{16,64}$/i.test(session)) throw new Error("请提供明确的嘉立创会话 ID");
  const dir=mkdtempSync(join(tmpdir(),"rc-host-"));
  try {
    const file=join(dir,"rc-host.js");
    writeFileSync(file,"return await ("+runOnPage.toString()+")(eda, __CLI__.args);\n");
    const args=JSON.stringify(request);
    if (Buffer.byteLength(args)>100000 || (process.platform==="win32" && args.length>24000)) {
      throw new Error("超过命令行长度限制，未推送。请保留离线波形。");
    }
    const result=JSON.parse(execFileSync(cli,["invoke","--session",session,"--code-file",file,
      "--args",args,"--timeout","20000"],{encoding:"utf8",timeout:27000,stdio:["ignore","pipe","pipe"]}));
    if (result.ok!==true || result.value?.projectUuid!==request.projectUuid ||
        result.value?.documentUuid!==request.documentUuid || result.value?.documentType!==8) {
      throw new Error("No matching session receipt");
    }
    return result.value;
  } catch (error) {
    if (error.message.includes("超过命令行")) throw error;
    throw new Error(request.action==="push" ? "回推状态未确认，请核查原会话，不要自动重试" :
      "无法采集，请核对客户端、会话、工程、活动仿真页和网表导出能力");
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
}

export async function sessionCommand(args,call=invoke) {
  const [action,cli,session,projectUuid,documentUuid,folder,run]=args;
  if (!cli || !folder || !["capture","push"].includes(action) || args.length!==(action==="capture"?6:7)) {
    throw new Error("用法 node tools/native-session.mjs capture|push CLI SESSION PROJECT_UUID PAGE_UUID CAPTURE_DIR [RUN_DIR]");
  }
  const target={session,projectUuid,documentUuid};
  const file=join(folder,"capture.json");
  if (action==="capture") {
    const {netlist}=await call(cli,session,{action,projectUuid,documentUuid});
    const capture={...target,sha256:sha256(netlist),documentType:8};
    mkdirSync(folder);
    writeFileSync(join(folder,"export.cir"),netlist);
    writeFileSync(file,JSON.stringify(capture,null,2)+"\n");
    return capture;
  }
  const capture=JSON.parse(readFileSync(file,"utf8"));
  const netlist=readFileSync(join(folder,"export.cir"),"utf8");
  if (Object.keys(target).some(k=>capture[k]!==target[k]) || capture.documentType!==8 || sha256(netlist)!==capture.sha256) {
    throw new Error("原始会话、工程、图页或网表变化，拒绝回推");
  }
  const result=await verifyHandoff(run,{wave:true});
  if (!result.sourceVerified || result.source.stamp.sha256!==capture.sha256) throw new Error("交接包与采集网表不一致");
  const log=join(folder,"push-attempt.json");
  writeFileSync(log,JSON.stringify({...capture,state:"pending",sentAt:new Date().toISOString()})+"\n",{flag:"wx"});
  const receipt=await call(cli,session,{action,projectUuid,documentUuid,netlist,points:result.points});
  if (receipt.eventDispatched!==true || receipt.samples!==result.points.length) throw new Error("事件回执未确认");
  writeFileSync(join(folder,"push-receipt.json"),JSON.stringify(receipt,null,2)+"\n",{flag:"wx"});
  return receipt;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try { console.log(JSON.stringify(await sessionCommand(process.argv.slice(2)),null,2)); }
  catch (error) { console.error(error.message); process.exitCode=1; }
}

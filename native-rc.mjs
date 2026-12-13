import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { identifyLadder } from "./ladder.mjs";

export const sha256 = data => createHash("sha256").update(data).digest("hex");
const scales = { "":1, t:1e12, g:1e9, meg:1e6, k:1e3, m:1e-3, u:1e-6, n:1e-9, p:1e-12, f:1e-15 };
function numeric(token) {
  const match = /^(\d+(?:\.\d*)?|\.\d+)(e[+-]?\d+)?(meg|[tgkmunpf])?$/i.exec(token);
  const value = match && Number(match[1]+(match[2]??""))*scales[(match[3]??"").toLowerCase()];
  if (!Number.isFinite(value)) throw new Error("不支持的 SPICE 数值");
  return value;
}

// Parse a passive subset only. Raw text is never dispatched to a simulator.
export function readNative(path, measurement) {
  const info = statSync(path);
  if (!info.isFile() || info.size>65536) throw new Error("交流网表必须为 64 KiB 以内的文件");
  const bytes=readFileSync(path);
  const parsed=parseNative(bytes,basename(path),measurement);
  return {...parsed,unchanged:()=>sha256(readFileSync(path))===parsed.stamp.sha256};
}

export function readUpload(file,measurement) {
  if(typeof file?.name!=="string" || !/^[^/\\\x00-\x1f]{1,150}\.cir$/i.test(file.name) ||
      typeof file.base64!=="string" || file.base64.length>87384) throw Error("请选择 64 KiB 以内的 .cir 文件");
  const bytes=Buffer.from(file.base64,"base64");
  if(bytes.toString("base64")!==file.base64) throw Error("文件编码无效");
  return parseNative(bytes,file.name,measurement);
}

function parseNative(bytes,title,measurement) {
  if(!bytes.length || bytes.length>65536) throw Error("交流网表必须为 64 KiB 以内的文件");
  const lines = new TextDecoder("utf-8",{fatal:true}).decode(bytes).split(/\r?\n/).map(s=>s.trim());
  if (!lines[0].startsWith("*")) throw new Error("网表首行须为以 * 开头的标题");
  const stamp = {sha256:sha256(bytes)};
  let {input,output}=measurement??{};
  const names = new Map([["0","GND"],["gnd","GND"]]);
  for (const n of measurement?[input,output]:[]) {
    if (typeof n !== "string" || !/^[a-z][a-z0-9_]{0,31}$/i.test(n) || names.has(n.toLowerCase())) {
      throw new Error("输入与输出测点须不同且不能接地");
    }
    names.set(n.toLowerCase(),n);
  }
  function node(name) {
    if (name !== "0" && !/^[a-z][a-z0-9_]{0,31}$/i.test(name)) throw new Error("不支持的网络名");
    const key = name.toLowerCase();
    if (!names.has(key)) names.set(key,name);
    return names.get(key);
  }
  const parts = [], refs = new Set();
  let sweep, ended = false, source = false;
  for (const [i,line] of lines.entries()) {
    if (!line || line.startsWith("*")) continue;
    const bad = () => { throw new Error("网表第 " + (i+1) + " 行不属于支持的 RC 交流子集"); };
    if (ended) bad();
    if (/^\.end$/i.test(line)) { ended=true; continue; }
    const words = line.split(/\s+/);
    if (/^\.ac$/i.test(words[0])) {
      if (sweep || words.length!==5 || !/^(lin|dec)$/i.test(words[1]) || !/^\d+$/.test(words[2])) bad();
      const count=Number(words[2]), startHz=numeric(words[3]), stopHz=numeric(words[4]);
      sweep = {startHz,stopHz,points:count};
      if (words[1].toLowerCase()==="dec") {
        const intervals=count*Math.log10(stopHz/startHz);
        if (Math.abs(intervals-Math.round(intervals))>1e-8) bad();
        sweep={...sweep,scale:"dec",pointsPerDecade:count,points:Math.round(intervals)+1};
      }
      continue;
    }
    if (/^v[a-z0-9_]+$/i.test(words[0])) {
      if (!measurement) input=node(words[1]);
      if (input==="GND" || source || words.length<5 || node(words[1])!==input || node(words[2])!=="GND") bad();
      const signal = /^(?:(?:dc\s+0(?:\.0+)?|pulse\(([^()]*)\))\s+)?ac\s+(\S+)(?:\s+(\S+))?$/i.exec(words.slice(3).join(" "));
      if (!signal || numeric(signal[2])!==1 || numeric(signal[3]??"0")!==0) bad();
      if (signal[1]!==undefined) {
        const pulse=signal[1].trim().split(/\s+/).map(numeric);
        if (pulse.length!==7 || pulse[0]!==0 || pulse[1]!==0) bad();
      }
      source=true;
      continue;
    }
    const match=/^([rc])\1?(\d{1,4})$/i.exec(words[0]);
    if (!match || words.length!==4) bad();
    const ref = match[1].toUpperCase()+match[2], value=numeric(words[3]);
    const pins = words.slice(1,3).map(node);
    if (value<=0 || pins[0]===pins[1] || refs.has(ref) || refs.size>=14) bad();
    refs.add(ref);
    parts.push({ref,pins,value:String(value)});
  }
  if (!source || !ended || !sweep) throw new Error("缺少交流源、扫频或 .end");
  if(!measurement) {
    const degree=new Map();
    for(const p of parts.filter(p=>!p.pins.includes("GND"))) {
      for(const net of p.pins) degree.set(net,(degree.get(net)??0)+1);
    }
    const ends=[...degree].filter(([net,d])=>net!==input && d===1);
    if(ends.length!==1 || degree.get(input)!==1) throw Error("无法识别唯一输入到输出的 RC 串联路径");
    output=ends[0][0];
    measurement={input,output};
  }
  if (measurement.sweep!==undefined && !isDeepStrictEqual(measurement.sweep,sweep)) {
    throw new Error("导入网表的扫频设置不能被覆盖");
  }
  const spec=identifyLadder([...parts,{ref:"J1",pins:[input]},{ref:"J2",pins:[output]}],measurement);
  return {title,spec,sweep,stamp,bytes,parts,unchanged:()=>sha256(bytes)===stamp.sha256};
}

export function matchNative(imported,baseline) {
  const sorted = parts=>parts.map(({ref,pins,value})=>[ref,...pins,Number(value)]).sort(([a],[b])=>a.localeCompare(b,"en"));
  if (!isDeepStrictEqual(sorted(imported.parts),sorted(baseline.parts))) throw new Error("工程与来源网表位号、引脚或参数不一致");
}

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, extname, join, relative } from "node:path";
import { officialScript, storedParts } from "../repro.mjs";
import { identifyLadder } from "./ladder.mjs";

const safeNet = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const digest = path => createHash("sha256").update(readFileSync(path)).digest("hex");

export function passiveValue(input, suffix) {
  const raw = String(input ?? "").trim().replaceAll(/\s+/g, "").replace("µ", "u").replace("μ", "u");
  const notation = raw.match(/^(\d+(?:\.\d+)?(?:e[+-]?\d+)?)([pnumkKMgG]?)(F|Ω|ohm)?$/i);
  if (!notation || (notation[3] && notation[3].toUpperCase() !== suffix.toUpperCase() &&
    !(suffix === "Ω" && notation[3].toLowerCase() === "ohm"))) {
    throw new Error(`无法读取元件参数 ${raw || "（空）"}`);
  }
  const scale = { "": 1, p: 1e-12, n: 1e-9, u: 1e-6, m: 1e-3, k: 1e3, K: 1e3, M: 1e6, G: 1e9, g: 1e9 };
  const value = Number(notation[1]) * scale[notation[2]];
  if (!(value > 0) || !Number.isFinite(value)) throw new Error(`元件参数超出支持范围 ${raw}`);
  return value;
}

export function readProject(input, measurement) {
  if (typeof input !== "string" || extname(input).toLowerCase() !== ".eprj3") {
    throw new Error("请输入嘉立创 .eprj3 文件的完整路径");
  }
  const path = realpathSync(input), root = dirname(path);
  const manifests = readdirSync(root).filter(file => extname(file).toLowerCase() === ".eprj3");
  if (manifests.length !== 1) throw new Error("工程目录须包含唯一的 .eprj3 文件");
  const directory = join(root, "sch");
  const sources = readdirSync(directory, { withFileTypes: true, recursive: true })
    .filter(file => file.isFile() && extname(file.name).toLowerCase() === ".esch2");
  if (sources.length !== 1) throw new Error("目前支持单页阻容原理图，当前工程的图页数不匹配");
  const schematic = realpathSync(join(sources[0].parentPath, sources[0].name));
  if (!relative(root, schematic).startsWith("sch/") && !relative(root, schematic).startsWith("sch\\")) {
    throw new Error("原理图路径不在工程目录内");
  }
  const { input: vin, output: out } = measurement;
  if (![vin, out].every(name => typeof name === "string" && safeNet.test(name)) ||
      new Set([vin.toLowerCase(), out.toLowerCase(), "gnd"]).size !== 3) {
    throw new Error("输入和输出须使用不同的英文网络名，且均不同于 GND");
  }
  const stamp = { project: digest(path), schematic: digest(schematic) };
  const unchanged = () => stamp.project === digest(path) && stamp.schematic === digest(schematic);
  const values = storedParts(readFileSync(schematic, "utf8"));
  const sheets = JSON.parse(officialScript("netlist.js", ["--dir", root, "--json"]));
  if (sheets.length !== 1 || sheets[0].unconnected.length) throw new Error("原理图包含无法核对的悬空引脚或额外图页");
  const parts = new Map();
  const names = new Set();
  for (const net of sheets[0].nets) {
    const key = net.name?.toLowerCase();
    if (typeof net.name !== "string" || !safeNet.test(net.name) || names.has(key)) {
      throw new Error("存在不受支持或大小写不唯一的网络名");
    }
    names.add(key);
    for (const pin of net.pins) {
      if (!/^[RCJ]\d{1,4}$/.test(pin.ref)) throw new Error(`发现受支持范围之外的器件 ${pin.ref}`);
      const pinMap = parts.get(pin.ref) ?? new Map();
      if (pinMap.has(pin.num)) throw new Error(`引脚存在多个归属 ${pin.ref}.${pin.num}`);
      pinMap.set(pin.num, net.name);
      parts.set(pin.ref, pinMap);
    }
  }
  if (parts.size !== values.size || [...values.keys()].some(ref => !parts.has(ref))) {
    throw new Error("原理图器件与网表器件不一致");
  }
  const components = [];
  for (const [ref, pins] of parts) {
    const first = pins.get("1"), second = pins.get("2");
    if (ref.startsWith("J") && first && pins.size === 1) {
      components.push({ ref, pins: [first] });
      continue;
    }
    if (!first || !second || first === second || pins.size !== 2 || ref.startsWith("J")) {
      throw new Error("无法核对器件的引脚 " + ref);
    }
    const value = passiveValue(values.get(ref), ref.startsWith("R") ? "Ω" : "F");
    components.push({ ref, pins: [first, second], value: String(value) });
  }
  const spec = identifyLadder(components, measurement);
  if (!unchanged()) throw new Error("导入时来源工程发生变化，请重新读取");
  return {
    title: path.split(/[\\/]/).at(-1).replace(/\.eprj3$/i, ""),
    spec, components, stamp, unchanged,
  };
}

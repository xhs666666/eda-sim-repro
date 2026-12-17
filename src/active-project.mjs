import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { officialScript, storedParts } from "../repro.mjs";

export const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const save = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + "\n");

// One fixed logical schematic. Terminal numbers are local to this symbol.
export function designFor(name, mask) {
  if (!Number.isInteger(mask) || mask < 0 || mask > 3) throw Error("Invalid shunt selection");
  const parts = [], place = {};
  function add(id, symbol, value, nets, x, y, rotation = 0) {
    const pins = Object.fromEntries(nets.map((net, i) => [i + 1, net]));
    parts.push({id, symbol, name:value, value, pins, rotation});
    place[id] = [x,y,rotation];
  }
  const port = name => ({ name, designator:"J", pins:["1:" + name] });
  add("J1", port("VIN"), "VIN", ["VIN"], 120, 440, 180);
  add("J2", port("VOUT"), "VOUT", ["VOUT"], 1100, 440);
  add("J3", port("VCC"), "3.3V", ["VCC"], 920, 340);
  add("R1","RES","24000",["VIN","N1"],310,440);
  add("R2","RES","24000",["N1","N2"],500,440);
  add("C1","CAP","100nF",["N1","VOUT"],630,630);
  add("C2","CAP","47nF",["N2","GND"],570,340,270);
  if (!(mask & 1)) add("R3","RES","1000000",["VIN","GND"],220,340,270);
  if (!(mask & 2)) add("R4","RES","1000000",["N2","GND"],650,340,270);
  add("R5","RES","1000000",["VOUT","GND"],1000,340,270);
  add("U1", {name:"OPAx333", designator:"U", pitch:200,
    pins:["2:V-:W:L","3:IN+:I:L","4:IN-:I:L","5:V+:W:R","1:OUT:O:R"]},
    "OPAx333", ["VOUT","GND","N2","VOUT","VCC"], 790,440);
  return {name, sheet:{schematic:"Schematic1",name:"P1"}, parts, pcb:false, powers:{},
    blocks:[{title:"二阶有源低通与负反馈",parts:parts.map(p => p.id)}],
    sch:{place, wires:[],frames:{1:[50,195,1170,705]}}};
}

function connect(design, geometry) {
  const pins = new Map(geometry.parts.flatMap(p => p.pins.map(pin => [p.ref+"."+pin.num,pin.sheetAt])));
  const pin = key => pins.get(key);
  const wire = (net,points,label=false) => design.sch.wires.push({net,points,label});
  const rail = (net,y,points,label=false) => {
    const xs = [...new Set(points.map(p=>p[0]))].sort((a,b)=>a-b);
    for (let i=1; i<xs.length; i++) wire(net,[[xs[i-1],y],[xs[i],y]],label && i===1);
    for (const p of points) if (p[1]!==y) wire(net,[p,[p[0],y]]);
  };
  const ends = (keys) => keys.map(pin).filter(Boolean);
  rail("VIN",440,ends(["J1.1","R3.1","R1.1"]));
  rail("N1",440,[pin("R1.2"),[410,440],pin("R2.1")],true);
  wire("N1",[[410,440],[410,630],pin("C1.1")]);
  rail("N2",440,ends(["R2.2","C2.1","R4.1","U1.3"]),true);
  rail("VOUT",440,[pin("U1.1"),[900,440],[950,440],pin("R5.1"),pin("J2.1")]);
  wire("VOUT",[pin("C1.2"),[950,630],[950,440]]);
  const neg = pin("U1.4");
  wire("VOUT",[neg,[700,neg[1]],[700,550],[900,550],[900,440]]);
  const vcc = pin("U1.5");
  wire("VCC",[vcc,[860,vcc[1]],[860,340],[880,340]]);
  wire("VCC",[[880,340],pin("J3.1")]);
  rail("GND",240,ends(["R3.2","C2.2","R4.2","U1.2","R5.2"]));
  design.sch.ports = [{net:"VIN",kind:"IN",at:pin("J1.1")},{net:"VOUT",kind:"OUT",at:pin("J2.1")}];
  design.sch.flags = [{net:"GND",kind:"down",at:[1000,240]},{net:"VCC",kind:"up",at:[880,340]}];
}

export function buildProject(dir,name,mask) {
  const design = designFor(name,mask);
  const plan = join(dir,name+"-design.json");
  const args = ["--design",plan,"--dir",join(dir,name)];
  save(plan,design);
  connect(design,JSON.parse(officialScript("build.js",[...args,"--geometry"])));
  save(plan,design);
  officialScript("build.js",[...args,"--schematic-only","--report",join(dir,name+"-build.json")]);
  const receipt = verifyProject(dir,name,mask);
  save(join(dir,name+"-readback.json"),receipt);
  return receipt;
}

export function verifyProject(dir,name,mask) {
  if (!["original","selected"].includes(name)) throw Error("Unknown active project");
  const root=join(dir,name), project=name+"/"+name+".eprj3";
  const index=readFileSync(join(dir,project));
  const profile=JSON.parse(index).profile;
  const pages=Object.keys(profile.sheets);
  const page=profile.sheets[pages[0]];
  if (page?.title!=="P1" || profile.schematics[page.schematic_uuid]?.name!=="Schematic1" ||
      Object.keys(profile.schematics).length!==1 || Object.keys(profile.simulations??{}).length) {
    throw Error("Unexpected project structure");
  }
  const contents=readFileSync(join(root,"sch/Schematic1/P1.esch2"),"utf8");
  const pageIds=contents.split(/\r?\n/).filter(line=>line.startsWith('{"type":"DOCHEAD"'))
    .map(line=>JSON.parse(line.split("||")[1].replace(/\|$/,"")))
    .filter(doc=>doc.docType==="SCH_PAGE").map(doc=>doc.uuid);
  const values=storedParts(contents);
  const sheets=JSON.parse(officialScript("netlist.js",["--dir",root,"--json"]));
  if (pages.length!==1 || sheets.length!==1 || sheets[0].unconnected.length || pageIds.length!==1 || pageIds[0]!==pages[0]) {
    throw Error("Invalid active sheet or open pins");
  }
  const {nets}=sheets[0], actual=new Map();
  for (const net of nets) for (const {ref,num,name:role} of net.pins) {
    if (ref==="U1" && role!==["","OUT","V-","IN+","IN-","V+"][num]) throw Error("Wrong amplifier port "+num);
    const key=ref+"."+num;
    if (actual.has(key)) throw Error("Ambiguous pin "+key);
    actual.set(key,net.name);
  }
  const expected=designFor(name,mask).parts;
  let pins=0;
  for (const part of expected) {
    if (values.get(part.id)!==part.value) throw Error("Changed component "+part.id);
    for (const [num,net] of Object.entries(part.pins)) {
      const key=part.id+"."+num;
      if (actual.get(key)!==net) throw Error("Wrong net "+key+": "+actual.get(key));
      pins++;
    }
  }
  if (values.size!==expected.length || actual.size!==pins) throw Error("Unexpected extra devices or pins");
  const erc=JSON.parse(officialScript("erc.js",["--dir",root,"--json"]));
  const validation=JSON.parse(officialScript("validate.js",["--dir",root,"--json"]));
  const layout=JSON.parse(officialScript("lint-layout.js",["--dir",root,"--json","--strict"]));
  const parts=expected.filter(p=>/^[RC]/.test(p.id)).map(p=>({ref:p.id,value:values.get(p.id)}));
  return {project,projectSha256:sha(index),schematicSha256:sha(contents),pins,pinCount:pins,nets,parts,
    opamp:values.get("U1"),layoutScore:layout.score,ercWarnings:erc.warnings,validation};
}

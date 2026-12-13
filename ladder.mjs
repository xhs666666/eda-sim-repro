export function identifyLadder(parts, measurement) {
  const { input, output } = measurement;
  const ground = "GND";
  const ports = parts.filter(part => part.ref.startsWith("J"));
  const port = net => ports.find(part => part.pins[0] === net)?.ref;
  if (ports.length !== 2 || !port(input) || !port(output)) {
    throw new Error("需要分别连接输入和输出的两个单脚端口");
  }
  const passives = parts.filter(part => !part.ref.startsWith("J"));
  const series = passives.filter(part => !part.pins.includes(ground));
  if (series.length < 1 || series.length > 4 || series.some(part => !/^[RC]/.test(part.ref))) {
    throw new Error("仅支持一至四级无源 RC 梯形网络");
  }
  const levels = [input], backbone = [];
  const pending = new Set(series);
  while (levels.at(-1) !== output) {
    const from = levels.at(-1);
    const next = [...pending].filter(part => part.pins.includes(from));
    if (next.length !== 1) throw new Error("输入到输出须有唯一的串联路径");
    const resistor = next[0], to = resistor.pins.find(net => net !== from);
    if (levels.includes(to)) throw new Error("串联路径包含回路");
    pending.delete(resistor);
    backbone.push(resistor);
    levels.push(to);
  }
  if (pending.size) throw new Error("发现未纳入串联路径的元件");

  const shunts = passives.filter(part => part.pins.includes(ground));
  const nodeOf = part => part.pins.find(net => net !== ground);
  if (shunts.some(part => !levels.includes(nodeOf(part)) || !/^[RC]/.test(part.ref)))
    throw new Error("旁路落在滤波路径之外或包含未知器件");
  const capacitors=shunts.filter(p=>p.ref.startsWith("C"));
  if(capacitors.some(p=>nodeOf(p)===input)) throw Error("输入端不支持接地电容");
  const returns=[];
  for(const [i,seriesPart] of backbone.entries()) {
    const net=levels[i+1];
    const attached=shunts.filter(p=>nodeOf(p)===net);
    if(seriesPart.ref.startsWith("C")) {
      // A lone return resistor defines this high-pass section. Never infer
      // which resistor to keep from a parallel set, even if the values differ.
      if(attached.length!==1 || !attached[0].ref.startsWith("R"))
        throw Error(net+" 高通级须有唯一的接地电阻，无法自动确定回流支路");
      returns.push(attached[0]);
    } else if(attached.filter(p=>p.ref.startsWith("C")).length!==1) {
      throw Error(net+" 低通级须有一个普通接地电容");
    }
  }
  const resistors=shunts.filter(p=>p.ref.startsWith("R") && !returns.includes(p));
  if(resistors.length>8 || levels.some(node=>resistors.filter(p=>nodeOf(p)===node).length>2))
    throw Error("可试删的接地电阻每个节点最多两个，合计最多八个");
  return {
    core: { input, output, inputRef: port(input), outputRef: port(output) },
    ladder: { levels, backbone, capacitors, resistors, ...(returns.length?{returns}:{}) },
    others: resistors.map(part => ({ id: part.ref, from: nodeOf(part), value: Number(part.value) })),
  };
}

export function fixedShunts(ladder) {
  return [...ladder.capacitors,...(ladder.returns??[])];
}

export function stageMap(ladder) {
  const fixed=fixedShunts(ladder);
  return ladder.backbone.map((part,i)=>{
    const output=ladder.levels[i+1];
    return {type:part.ref.startsWith("C")?"high":"low",input:ladder.levels[i],output,
      series:part.ref,ground:fixed.find(p=>p.pins.includes(output)).ref};
  });
}

export function ladderDesign(spec, name, remove) {
  const { core, ladder } = spec;
  const removed = new Set(Array.isArray(remove) ? remove : [remove]);
  const { levels, backbone, resistors } = ladder;
  const fixed=fixedShunts(ladder);
  const place = Object.create(null);
  const parts = [];
  const put = (part, point, rotation, symbol) => {
    const pins = Object.fromEntries(part.pins.map((net, index) => [String(index + 1), net]));
    const definition = { id: part.ref, symbol, name: part.value, value: part.value, pins, rotation };
    parts.push(definition);
    place[part.ref] = [...point, rotation];
  };

  const firstX = 155, span = levels.length >= 4 ? 245 : 300, top = 310, bottom = 210;
  const xs = levels.map((_, index) => firstX + index * span);
  const endX = xs.at(-1) + 195;
  put({ ref: core.inputRef, pins: [core.input], value: "AC input" }, [firstX - 65, top], 180,
    { name: "AC_INPUT", designator: "J", pins: ["1:VIN"] });
  for (const [index, part] of backbone.entries()) {
    const rotation = part.pins[0] === levels[index] ? 0 : 180;
    put(part, [xs[index] + span - 72, top], rotation, part.ref.startsWith("C")?"CAP":"RES");
  }
  for (const [index, node] of levels.entries()) {
    const shunt = fixed.find(part => part.pins.includes(node));
    const shunts = [...(shunt ? [shunt] : []), ...resistors.filter(part => part.pins.includes(node) && !removed.has(part.ref))];
    for (const [offset, part] of shunts.entries()) {
      put(part, [xs[index] + offset * 58, bottom], part.pins[0] === node ? 270 : 90,
        part.ref.startsWith("C") ? "CAP" : "RES");
    }
  }
  put({ ref: core.outputRef, pins: [core.output], value: "AC probe" }, [endX, top], 0,
    { name: "AC_PROBE", designator: "J", pins: ["1:VOUT"] });

  return {
    name, sheet: { schematic: "Schematic1", name: "P1" }, parts, pcb: false, powers: {},
    blocks: [{ title: "多级阻容复现样板", parts: parts.map(part => part.id) }],
    sch: { place, wires: [], frames: { 1: [45, 105, endX + 70, 395] } },
  };
}

export function wireLadder(design, geometry, spec) {
  const points = new Map(geometry.parts.flatMap(part =>
    part.pins.map(pin => [part.ref + "." + pin.num, pin.sheetAt])));
  const entries = new Map(spec.ladder.levels.map(net => [net, []]));
  entries.set("GND", []);
  for (const part of design.parts) {
    for (const [number, net] of Object.entries(part.pins)) {
      const point = points.get(part.id + "." + number);
      if (!point) throw new Error("Unable to locate drawn pin " + part.id + "." + number);
      entries.get(net).push(point);
    }
  }
  const wire = (net, points, label = false) => ({ net, points, label });
  design.sch.wires = [...entries].flatMap(([net, pins]) => {
    const y = net === "GND" ? 150 : 310;
    const anchors = [...new Map(pins.map(([x]) => [x, [x, y]])).values()].sort(([a], [b]) => a - b);
    return [
      ...anchors.slice(1).map((end, index) => wire(net, [anchors[index], end],
        index === 0 && ![spec.core.input, spec.core.output, "GND"].includes(net))),
      ...pins.filter(([, py]) => py !== y).map(([x, py]) => wire(net, [[x, py], [x, y]])),
    ];
  });
  const pinFor = ref => points.get(ref + ".1");
  design.sch.ports = [
    { net: spec.core.input, kind: "IN", at: pinFor(spec.core.inputRef) },
    { net: spec.core.output, kind: "OUT", at: pinFor(spec.core.outputRef) },
  ];
  design.sch.flags = [{ net: "GND", kind: "down", at: [Math.max(...entries.get("GND").map(([x]) => x)), 150] }];
  return design;
}

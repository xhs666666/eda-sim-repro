const source = {
  id: "J1",
  symbol: { name: "AC_INPUT", designator: "J", pins: ["1:VIN"] },
  value: "AC input",
  pins: { "1": "VIN" },
};
const probe = {
  id: "J2",
  symbol: { name: "AC_PROBE", designator: "J", pins: ["1:VOUT"] },
  value: "AC probe",
  pins: { "1": "VOUT" },
};

export function circuitRoles(spec) {
  return spec.core ?? { input: "VIN", output: "VOUT", inputRef: "J1", outputRef: "J2", resistor: "R1", capacitor: "C1" };
}

export function schematicDesign(spec, name, remove = []) {
  const role = circuitRoles(spec);
  const removed = new Set(Array.isArray(remove) ? remove : [remove]);
  const others = (spec.others ?? [spec.other].filter(Boolean)).filter(part => !removed.has(part.id));
  const capacitor = spec.capacitance ?? "100nF";
  const port = (part, id, net) => ({ ...part, id, pins: { "1": net } });
  const parts = [
    { ...port(source, role.inputRef, role.input), rotation: 180 },
    { id: role.resistor, symbol: "RES", name: String(spec.mainResistance), value: String(spec.mainResistance), pins: { "1": role.input, "2": role.output } },
    { id: role.capacitor, symbol: "CAP", name: capacitor, rotation: 270, value: capacitor, pins: { "1": role.output, "2": "GND" } },
    port(probe, role.outputRef, role.output),
  ];
  const place = { [role.inputRef]: [150, 320, 180], [role.resistor]: [480, 320, 0], [role.capacitor]: [640, 220, 270], [role.outputRef]: [1080, 320, 0] };
  const positions = { [role.input]: [270, 370], [role.output]: [790, 900] };
  for (const other of others) {
    parts.push({ id: other.id, symbol: "RES", rotation: 270, name: String(other.value), value: String(other.value), pins: { "1": other.from, "2": "GND" } });
    const position = positions[other.from]?.shift();
    if (!position) throw new Error("The schematic supports at most two shunt branches per side");
    place[other.id] = [position, 220, 270];
  }
  return {
    name, sheet: { schematic: "Schematic1", name: "P1" }, parts, pcb: false, powers: {},
    blocks: [{ title: "交流低通复现样板", parts: parts.map(part => part.id) }],
    sch: { place, wires: [], frames: { 1: [85, 105, 1160, 410] } },
  };
}

export function connectDesign(design, geometry, spec) {
  const role = circuitRoles(spec);
  const pins = new Map(geometry.parts.flatMap(part =>
    part.pins.map(pin => [`${part.ref}.${pin.num}`, pin.sheetAt])));
  const pin = name => {
    const position = pins.get(name);
    if (!Array.isArray(position) || position.length !== 2) throw new Error(`Missing EDA pin position for ${name}`);
    return position;
  };
  const [c, g] = [pin(`${role.capacitor}.1`), pin(`${role.capacitor}.2`)];
  const railY = 150;
  const inputPin = pin(`${role.inputRef}.1`), outputPin = pin(`${role.outputRef}.1`);
  const inputY = inputPin[1], outputY = outputPin[1];
  const [r1, r2] = [pin(`${role.resistor}.1`), pin(`${role.resistor}.2`)];
  if (r1[1] !== inputY || r2[1] !== outputY) throw new Error("Unexpected horizontal component orientation");
  const wire = (net, ...points) => ({ net, points, label: false });
  const top = [[c[0], outputY]];
  const groundFlag = [1000, railY];
  const returns = [[g[0], railY], groundFlag];
  const branches = [wire(role.output, c, top[0])];
  const input = [inputPin, r1];
  for (const other of design.parts.filter(part => /^R\d+$/.test(part.id) && part.id !== role.resistor)) {
    const a = pin(`${other.id}.1`), b = pin(`${other.id}.2`);
    const hot = [a[0], other.pins["1"] === role.input ? inputY : outputY];
    (other.pins["1"] === role.input ? input : top).push(hot);
    const ground = [b[0], railY];
    returns.push(ground);
    branches.push(wire(other.pins["1"], a, hot), wire("GND", b, ground));
  }
  const segments = (net, nodes) => nodes.sort(([a], [b]) => a - b)
    .slice(1).map((end, index) => wire(net, nodes[index], end));
  design.sch.wires = [
    ...segments(role.input, input),
    ...segments(role.output, [r2, ...top, outputPin]),
    ...segments("GND", returns),
    ...branches,
    wire("GND", g, [g[0], railY]),
  ];
  design.sch.ports = [
    { net: role.input, kind: "IN", at: inputPin },
    { net: role.output, kind: "OUT", at: outputPin },
  ];
  design.sch.flags = [{ net: "GND", kind: "down", at: groundFlag }];
  return design;
}

import { identifyLadder } from "./ladder.mjs";

const measurement = { input: "VIN", output: "VOUT", hz: 1000, minDb: -18, toleranceDb: 0.1 };
const ladderMeasurement = { ...measurement, minDb: -25 };
const item = (ref, value, ...pins) => ({ ref, value: String(value), pins });
const ladder = identifyLadder([
  item("J13", "AC input", "VIN"), item("J28", "AC probe", "VOUT"),
  item("R52", 4700, "VIN", "FILTER_MID"), item("R11", 6800, "FILTER_MID", "VOUT"),
  item("C26", 1e-7, "FILTER_MID", "GND"), item("C14", 1e-7, "GND", "VOUT"),
  item("R19", 3300, "VOUT", "GND"), item("R7", 15000, "FILTER_MID", "GND"),
  item("R38", 68000, "VIN", "GND"), item("R41", 470000, "FILTER_MID", "GND"),
  item("R65", 330000, "VOUT", "GND"),
], ladderMeasurement);
const loadedMeasurement = { ...measurement, minDb: -60 };
const loadedLadder = identifyLadder([
  item("J4", "AC input", "VIN"), item("J8", "AC probe", "VOUT"),
  item("R32", 47000, "VIN", "STAGE1"), item("R9", 68000, "STAGE1", "VOUT"),
  item("C3", 1e-9, "STAGE1", "GND"), item("C18", 470e-9, "GND", "VOUT"),
  item("R71", 82000, "VIN", "GND"), item("R27", 470000, "STAGE1", "GND"),
  item("R8", 12000, "STAGE1", "GND"), item("R16", 220000, "VOUT", "GND"),
  item("R5", 150000, "VOUT", "GND"),
], loadedMeasurement);

const threeStage = identifyLadder([
  item("J1", "AC input", "VIN"), item("J2", "AC probe", "VOUT"),
  item("R11", 3300, "S1", "VIN"), item("R12", 4700, "S1", "S2"), item("R13", 6800, "S2", "VOUT"),
  item("C1", 1e-7, "GND", "S1"), item("C2", 1e-7, "S2", "GND"), item("C3", 1e-7, "VOUT", "GND"),
  item("R91", 68000, "VIN", "GND"), item("R92", 33000, "GND", "VIN"),
  item("R21", 15000, "S1", "GND"), item("R22", 2.2e6, "S1", "GND"),
  item("R31", 12000, "S2", "GND"), item("R32", 1e6, "S2", "GND"),
  item("R41", 3300, "VOUT", "GND"), item("R42", 470000, "VOUT", "GND"),
], ladderMeasurement);

export const cases = {
  "ladder-three": {
    ...threeStage, title: "三级滤波 · 八条旁路", measurement: ladderMeasurement,
  },
  "ladder-criteria": {
    ...ladder,
    title: "多指标复现 · 同一失败与新超差",
    measurement: {
      ...ladderMeasurement,
      checks: [
        { id: "passband", label: "低频参考增益", kind: "gain", hz: 500, minDb: -20 },
        { id: "shape", label: "相对增益下限", kind: "relative", hz: 1500, referenceId: "passband", minDb: -11.665 },
      ],
    },
  },
  "ladder-loads": { ...ladder, title: "两级滤波 · 多支路保真复现", measurement: ladderMeasurement },
  "ladder-sense": { ...loadedLadder, title: "高阻采集 · 级间负载与输出支路", measurement: loadedMeasurement },
  "band-drift": {
    title: "单频点接近，扫频曲线已变化",
    mainResistance: 10000,
    other: { id: "R2", from: "VOUT", value: 30000 },
    measurement: { ...measurement, minDb: -16 },
    tryRemove: "R2",
    expected: "rejected",
  },
  "mixed-branches": {
    title: "两条旁路，两种处理结果",
    mainResistance: 10000,
    others: [
      { id: "R2", from: "VIN", value: 10000 },
      { id: "R3", from: "VOUT", value: 1000 },
    ],
    measurement,
  },
  "remove-branch": {
    title: "独立支路可以去掉",
    mainResistance: 20000,
    other: { id: "R2", from: "VIN", value: 10000 },
    measurement,
    tryRemove: "R2",
    expected: "accepted",
  },
  "keep-load": {
    title: "移除负载会掩盖原始超限",
    mainResistance: 10000,
    other: { id: "R2", from: "VOUT", value: 1000 },
    measurement,
    tryRemove: "R2",
    expected: "rejected",
  },
  "lost-measurement": {
    title: "去掉主电阻会断开测点到输入的通路",
    mainResistance: 20000,
    other: { id: "R2", from: "VIN", value: 10000 },
    measurement,
    tryRemove: "R1",
    expected: "unsupported",
  },
};

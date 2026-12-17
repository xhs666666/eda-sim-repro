const positiveHz = value => Number.isFinite(value) && value >= 0.5 && value <= 1e8 + 500;
const validDb = value => Number.isFinite(value) && value >= -300 && value <= 300;
const near = (a, b) => Math.abs(a - b) <= Math.max(1e-8, b * 1e-10);

export function sweepSettings(measurement) {
  const span = Math.min(500, measurement.hz / 2);
  return measurement.sweep ?? { startHz: measurement.hz - span, stopHz: measurement.hz + span, points: 201 };
}

export function acCommand(measurement) {
  const {startHz,stopHz,points,scale,pointsPerDecade} = sweepSettings(measurement);
  return [".ac",scale==="dec" ? "dec" : "lin",pointsPerDecade ?? points,startHz,stopHz].join(" ");
}

export function validateMeasurement(measurement) {
  if (!measurement || !Number.isFinite(measurement.hz) || measurement.hz < 1 || measurement.hz > 1e8 ||
      !Number.isFinite(measurement.minDb) || measurement.minDb < -200 || measurement.minDb > 30 ||
      !Number.isFinite(measurement.toleranceDb) || measurement.toleranceDb < 0 || measurement.toleranceDb > 20) {
    throw new Error("请检查频率、增益下限和扫频容差");
  }
  const limit=measurement.phaseToleranceDeg;
  if (limit!==undefined && (!Number.isFinite(limit) || limit<0 || limit>180))
    throw Error("相位容差须在 0° 到 180° 之间");
  if (measurement.sweep !== undefined && (!measurement.sweep || typeof measurement.sweep !== "object" ||
      Array.isArray(measurement.sweep) || Object.keys(measurement.sweep).some(key => !["startHz", "stopHz", "points","scale","pointsPerDecade"].includes(key)))) {
    throw new Error("扫频配置须包含起点、终点及采样点数");
  }
  const { startHz, stopHz, points, scale, pointsPerDecade } = sweepSettings(measurement);
  if (!positiveHz(startHz) || !positiveHz(stopHz) || stopHz <= startHz ||
      !Number.isInteger(points) || points < 21 || points > 1001) {
    throw new Error("扫频范围或采样点数无效（允许 21 至 1001 点）");
  }
  if (scale === "dec") {
    if (!Number.isInteger(pointsPerDecade) || pointsPerDecade<1 ||
        Math.abs(pointsPerDecade*Math.log10(stopHz/startHz)-(points-1))>1e-8) {
      throw new Error("对数扫频点数与范围不符");
    }
  } else if (scale!==undefined || pointsPerDecade!==undefined) throw new Error("不支持的扫频类型");
  const spacing = (stopHz - startHz) / (points - 1);
  if (spacing <= 2 * Math.max(1e-8, stopHz * 1e-10)) {
    throw new Error("相邻频点过近，无法唯一匹配验收读数");
  }
  const hasFrequency = hz => {
    if (!positiveHz(hz) || hz < startHz || hz > stopHz) return false;
    if (scale==="dec") {
      const index = Math.round(Math.log10(hz/startHz)*pointsPerDecade);
      return near(startHz*10**(index/pointsPerDecade),hz);
    }
    return near(startHz + Math.round((hz - startHz) / spacing) * spacing, hz);
  };

  const main = { id: "primary", label: "主验收频点", kind: "gain", hz: measurement.hz, minDb: measurement.minDb };
  if (!hasFrequency(main.hz)) throw new Error("主验收频率不在扫频采样点上");
  const extras = measurement.checks === undefined ? [] : measurement.checks;
  if (!Array.isArray(extras) || extras.length > 8) throw new Error("附加验收条件最多 8 项");
  const criteria = [main];
  const ids = new Set([main.id]);
  for (const check of extras) {
    if (!check || typeof check !== "object" || Array.isArray(check) ||
        Object.keys(check).some(key => !["id", "label", "kind", "hz", "minDb", "maxDb", "referenceId"].includes(key)) ||
        typeof check.id !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,23}$/.test(check.id) || ids.has(check.id) ||
        typeof check.label !== "string" || !check.label.trim() || check.label.length > 48 ||
        !["gain", "relative"].includes(check.kind) || !hasFrequency(check.hz) ||
        (check.minDb === undefined && check.maxDb === undefined) ||
        (check.minDb !== undefined && !validDb(check.minDb)) ||
        (check.maxDb !== undefined && !validDb(check.maxDb)) ||
        (check.minDb !== undefined && check.maxDb !== undefined && check.minDb > check.maxDb)) {
      throw new Error("附加验收条件无效：检查名称、频率是否落在采样点，以及 dB 范围");
    }
    ids.add(check.id);
    criteria.push(check);
  }
  for (const check of extras) {
    const reference = criteria.find(item => item.id === check.referenceId);
    if (check.kind === "relative" ? !reference || reference.kind !== "gain" || reference.hz >= check.hz
      : check.referenceId !== undefined) {
      throw new Error("相对增益须引用频率更低的绝对增益验收项");
    }
  }
  return criteria;
}

export function evaluateAcceptance(rows, measurement) {
  const criteria = validateMeasurement(measurement);
  const pointAt = hz => {
    const sample = rows.find(([frequency]) => near(frequency, hz));
    if (!sample || !Number.isFinite(sample[1])) throw new Error("验收频率缺少实际增益：" + hz + " Hz");
    return sample[1];
  };
  const values = new Map(criteria.map(item => [item.id, pointAt(item.hz)]));
  const getStatus = (item, db) => db >= (item.minDb ?? -Infinity) && db <= (item.maxDb ?? Infinity) ? "pass" : "fail";
  const checks = criteria.map(item => {
    if (item.kind === "gain") {
      const db = values.get(item.id);
      return { ...item, db, status: getStatus(item, db) };
    }
    const reference = criteria.find(check => check.id === item.referenceId);
    const referenceDb = values.get(reference.id);
    const db = values.get(item.id) - referenceDb;
    const status = getStatus(reference, referenceDb) === "pass" ? getStatus(item, db) : "invalid";
    return { ...item, db, status, referenceDb };
  });
  return {
    db: checks[0].db,
    failed: checks.some(check => check.status !== "pass"),
    ...(criteria.length > 1 ? { checks } : {}),
  };
}

export function compareAcceptance(original, candidate) {
  const before = original.checks ?? [], after = candidate.checks ?? [];
  if (before.length !== after.length || before.some((check, index) => check.id !== after[index].id)) {
    throw new Error("前后验收项无法对账");
  }
  const changes = before.flatMap((check, index) => check.status === after[index].status ? [] : [{
    id: check.id, label: check.label, before: check.status, after: after[index].status,
  }]);
  return { passed: changes.length === 0 && original.failed === candidate.failed, changes };
}

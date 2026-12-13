import { readFileSync } from "node:fs";
import { join } from "node:path";

export const phaseHeader="frequency_hz,gain_db,phase_deg";
export function readSweep(work, name) {
  return parseSweep(readFileSync(join(work, `${name}-waveform.csv`), "utf8"));
}

export function parseSweep(csv) {
  const [header, ...lines] = csv.trimEnd().split(/\r?\n/);
  if (header !== phaseHeader && header !== "frequency_hz,gain_db") throw new Error("无法核验波形 CSV 的字段");
  return lines.map(line=>{
    const values=line.split(",");
    if(values.length!==(header===phaseHeader?3:2)||values.some(v=>!v.trim()||!Number.isFinite(Number(v))))
      throw Error("波形 CSV 曲线数据缺失");
    return values.map(Number);
  });
}

export function compareSweeps(original, candidate, toleranceDb, phaseLimit) {
  const phase=phaseLimit===undefined?null:{delta:-1,hz:0,limit:phaseLimit};
  if(phase && (!Number.isFinite(phaseLimit)||phaseLimit<0||phaseLimit>180)) throw Error("无效的相位容差");
  if (!Number.isFinite(toleranceDb) || toleranceDb < 0 || original.length !== candidate.length || original.length < 2) {
    throw new Error("波形点数或允许差值无法对账");
  }
  let maxDeviationDb = -1, atHz;
  for (const [index, point] of original.entries()) {
    const [frequency, before] = point;
    const [candidateHz, after] = candidate[index];
    if (![frequency, candidateHz, before, after].every(Number.isFinite) || frequency <= 0 ||
        (index > 0 && frequency <= original[index - 1][0]) ||
        Math.abs(frequency - candidateHz) > Math.max(1e-8, frequency * 1e-10)) {
      throw new Error("两次扫频的采样点或增益无法对账");
    }
    if(phase) {
      const a=point[2], b=candidate[index][2];
      if(!Number.isFinite(a)||!Number.isFinite(b)||Math.abs(a)>180||Math.abs(b)>180)
        throw Error("相位曲线缺失或超出范围");
      const delta=Math.abs(((b-a+180)%360+360)%360-180);
      if(delta>phase.delta) {phase.delta=delta;phase.hz=frequency}
    }
    const deviation = Math.abs(before - after);
    if (deviation > maxDeviationDb) { maxDeviationDb = deviation; atHz = frequency; }
  }
  const gainPassed=maxDeviationDb<=toleranceDb;
  if(phase) phase.passed=phase.delta<=phase.limit;
  return {maxDeviationDb,atHz,samples:original.length,toleranceDb,passed:gainPassed && (!phase||phase.passed),
    ...(phase?{phase,gainPassed}:{})};
}

export function checkSavedSweeps(work, candidate, toleranceDb, phaseLimit) {
  return compareSweeps(readSweep(work, "original"), readSweep(work, candidate), toleranceDb, phaseLimit);
}

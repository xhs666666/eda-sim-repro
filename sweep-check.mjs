import { readFileSync } from "node:fs";
import { join } from "node:path";

export function readSweep(work, name) {
  const [header, ...lines] = readFileSync(join(work, `${name}-waveform.csv`), "utf8").trimEnd().split(/\r?\n/);
  if (header !== "frequency_hz,gain_db") throw new Error("无法核验波形 CSV 的字段");
  return lines.map(line => line.split(",").map(Number));
}

export function compareSweeps(original, candidate, toleranceDb) {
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
    const deviation = Math.abs(before - after);
    if (deviation > maxDeviationDb) { maxDeviationDb = deviation; atHz = frequency; }
  }
  return { maxDeviationDb, atHz, samples: original.length, toleranceDb, passed: maxDeviationDb <= toleranceDb };
}

export function checkSavedSweeps(work, candidate, toleranceDb) {
  return compareSweeps(readSweep(work, "original"), readSweep(work, candidate), toleranceDb);
}

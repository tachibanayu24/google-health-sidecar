import type { ExerciseHistoryRow } from '../db/repositories/workouts';
import type { E1rmFormula, LoadBasis, LoadMode, WeightUnit } from '../domain/enums';
import { computeE1rmKg, computeLoadKg } from '../domain/metrics';

/** DB のセット行から実効荷重(kg)を計算する。 */
export function loadKgOf(s: ExerciseHistoryRow): number {
  return computeLoadKg({
    loadMode: s.load_mode as LoadMode,
    entryValue: s.entry_value,
    entryUnit: s.entry_unit as WeightUnit,
    loadBasis: s.load_basis as LoadBasis,
    isBodyweight: s.is_bodyweight === 1,
    bwFactor: s.bw_factor,
    bodyweightKg: s.bodyweight_kg,
  });
}

/** DB のセット行から推定 1RM(kg)を計算する。式は settings.e1rm_formula を渡す。 */
export function e1rmKgOf(s: ExerciseHistoryRow, formula: E1rmFormula): number | null {
  return computeE1rmKg(loadKgOf(s), s.reps, formula);
}

import type { Db } from '../client';

export interface BloodPressureRow {
  id: string;
  date: string;
  measured_at: number;
  systolic_mmhg: number;
  diastolic_mmhg: number;
  pulse_bpm: number | null;
  note: string | null;
}

const COLS = 'id, date, measured_at, systolic_mmhg, diastolic_mmhg, pulse_bpm, note';

/** その日付の血圧測定ログ(全行・新しい順)。からだ画面の一覧+削除、MCP get_day 用。 */
export async function getBloodPressureByDate(db: Db, date: string): Promise<BloodPressureRow[]> {
  return db.raw<BloodPressureRow>(
    `SELECT ${COLS} FROM blood_pressure_logs WHERE date = ? ORDER BY measured_at DESC, id DESC`,
    date,
  );
}

/** 取消の echo(対象内容の確認)用。 */
export async function getBloodPressureById(db: Db, id: string): Promise<BloodPressureRow | null> {
  const rows = await db.raw<BloodPressureRow>(
    `SELECT ${COLS} FROM blood_pressure_logs WHERE id = ?`,
    id,
  );
  return rows[0] ?? null;
}

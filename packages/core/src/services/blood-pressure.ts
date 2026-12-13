import { insertStmt, runBatch } from '../db/batch-helpers';
import { ulid } from '../db/ids';
import { type LogBloodPressureInput, LogBloodPressureInputSchema } from '../domain/inputs';
import { nowSec, toJstDateString } from '../util/date';
import { DomainError } from '../util/errors';
import type { AppContext } from './context';

/**
 * 血圧の手入力(D1 のみ)。GH API に血圧 dataType が無いので push しない(docs/gh-datatypes.md)。
 * 冪等は clientRequestId(呼び出し側が生成・再送時に再利用)。
 */
export async function logBloodPressure(
  ctx: AppContext,
  input: LogBloodPressureInput,
): Promise<{ id: string; idempotentHit: boolean }> {
  const parsed = LogBloodPressureInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message ?? '血圧の入力が不正です');
  }
  const v = parsed.data;
  if (v.clientRequestId) {
    const ex = await ctx.db.raw<{ id: string }>(
      'SELECT id FROM blood_pressure_logs WHERE client_request_id = ? LIMIT 1',
      v.clientRequestId,
    );
    if (ex[0]) return { id: ex[0].id, idempotentHit: true };
  }
  const now = nowSec();
  const id = ulid();
  const { measuredAt, date } = resolveMeasuredAt(v, now);
  await runBatch(ctx.db, [
    insertStmt('blood_pressure_logs', {
      id,
      date,
      measured_at: measuredAt,
      systolic_mmhg: v.systolicMmhg,
      diastolic_mmhg: v.diastolicMmhg,
      pulse_bpm: v.pulseBpm ?? null,
      note: v.note || null,
      client_request_id: v.clientRequestId ?? null,
      created_at: now,
      updated_at: now,
    }),
  ]);
  return { id, idempotentHit: false };
}

/**
 * 測定時刻と JST 日付を確定する。date と measured_at が食い違う行や、知らない時刻を「今」で埋めた行を作らない
 * (血圧は朝/晩の別が意味を持つ)。時刻の指定は measuredAtSec か date+timeJst のどちらか。
 */
function resolveMeasuredAt(
  v: LogBloodPressureInput,
  now: number,
): { measuredAt: number; date: string } {
  const today = toJstDateString(now * 1000);
  if (v.measuredAtSec != null && v.timeJst) {
    throw new DomainError('timeJst と measuredAtSec はどちらか一方だけ指定してください');
  }
  let measuredAt: number;
  if (v.measuredAtSec != null) {
    measuredAt = v.measuredAtSec;
    if (v.date && v.date !== toJstDateString(measuredAt * 1000)) {
      throw new DomainError('date と measuredAtSec の日付(JST)が一致しません');
    }
  } else if (v.timeJst) {
    measuredAt = Date.parse(`${v.date ?? today}T${v.timeJst}:00+09:00`) / 1000;
  } else if (!v.date || v.date === today) {
    measuredAt = now;
  } else {
    throw new DomainError('過去日の記録には測定時刻(timeJst か measuredAtSec)が必要です');
  }
  if (!Number.isFinite(measuredAt)) throw new DomainError('測定日時が不正です');
  if (measuredAt > now + 300) throw new DomainError('未来の日時は記録できません');
  return { measuredAt, date: toJstDateString(measuredAt * 1000) };
}

/** 血圧の取消(D1 のみ。GH 側に対応物は無い)。 */
export async function deleteBloodPressure(
  ctx: AppContext,
  id: string,
): Promise<{ deleted: boolean }> {
  const res = await ctx.db.run('DELETE FROM blood_pressure_logs WHERE id = ?', id);
  return { deleted: (res.meta.changes ?? 0) > 0 };
}

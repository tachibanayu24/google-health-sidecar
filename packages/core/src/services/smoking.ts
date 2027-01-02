import { z } from 'zod';
import { runBatch, stmt } from '../db/batch-helpers';
import type { Db } from '../db/client';
import { jstDatePlusDays, toJstDateString } from '../util/date';

export const smokingBatch = z
  .array(
    z
      .object({
        id: z.string().regex(/^[0-9a-f]{64}$/),
        revision: z.number().int().positive().safe(),
        at: z.number().int().min(0).max(253402300799).nullable(),
      })
      .strict(),
  )
  .min(1)
  .max(50);

export async function saveSmoking(db: Db, rows: z.infer<typeof smokingBatch>) {
  // 削除後も識別子と版番号を残し、遅れて届いた記録の復活を防ぎます。
  await runBatch(
    db,
    rows.map((r) =>
      stmt(
        'INSERT INTO smoking_events(id,revision,occurred_at,date) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision, occurred_at=excluded.occurred_at, date=excluded.date WHERE excluded.revision>smoking_events.revision',
        r.id,
        r.revision,
        r.at,
        r.at === null ? null : toJstDateString(r.at * 1000),
      ),
    ),
  );
}
export function listSmoking(db: Db, date: string) {
  return db.raw<{ id: string; at: number }>(
    'SELECT id, occurred_at AS at FROM smoking_events WHERE date=? ORDER BY occurred_at',
    date,
  );
}

export interface SmokingDay {
  date: string;
  count: number;
  firstAt: number | null;
  lastAt: number | null;
}

/** start〜end(JST の日付・両端を含む)の全日を返します。記録の無い日は 0 本です。 */
export async function getSmokingDaily(db: Db, start: string, end: string): Promise<SmokingDay[]> {
  const rows = await db.raw<SmokingDay>(
    'SELECT date, COUNT(*) AS count, MIN(occurred_at) AS firstAt, MAX(occurred_at) AS lastAt FROM smoking_events WHERE date BETWEEN ? AND ? GROUP BY date',
    start,
    end,
  );
  const byDate = new Map(rows.map((r) => [r.date, r]));
  const days: SmokingDay[] = [];
  for (let d = start; d <= end; d = jstDatePlusDays(d, 1)) {
    days.push(byDate.get(d) ?? { date: d, count: 0, firstAt: null, lastAt: null });
  }
  return days;
}

/** 記録が残っている最も古い日(JST)です。記録が 1 件も無ければ null を返します。 */
export async function getSmokingFirstDate(db: Db): Promise<string | null> {
  const [row] = await db.raw<{ date: string | null }>(
    'SELECT MIN(date) AS date FROM smoking_events',
  );
  return row?.date ?? null;
}

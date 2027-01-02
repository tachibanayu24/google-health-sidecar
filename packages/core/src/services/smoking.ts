import { z } from 'zod';
import { runBatch, stmt } from '../db/batch-helpers';
import type { Db } from '../db/client';
import { toJstDateString } from '../util/date';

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

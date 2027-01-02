import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';
import { runBatch } from '../db/batch-helpers';
import { Db } from '../db/client';
import { ulid } from '../db/ids';
import { getBloodPressureByDate } from '../db/repositories/blood-pressure';
import { searchExercises } from '../db/repositories/exercises';
import {
  getPendingPushes,
  isKnownOwnWrite,
  markPushDeferred,
  markPushFailed,
  markPushSynced,
  PUSH_MAX_RETRIES,
  pendingPushStmt,
} from '../db/repositories/sync';
import type {
  BodyPushInput,
  ExercisePushInput,
  HealthProvider,
  NutritionPushInput,
  ProviderDataPoint,
  ReconcileResult,
} from '../providers/HealthProvider';
import { jstDatePlusDays, lastCompletedWeekJst, todayJst } from '../util/date';
import { DomainError, ProviderApiError, RateLimitError } from '../util/errors';
import { deleteBloodPressure, logBloodPressure } from './blood-pressure';
import { deleteBodyMetric, logWeight } from './body';
import type { AppContext } from './context';
import { deleteMeal, logMeal, logMealFromPreset, saveMealPreset } from './nutrition';
import { updateSettings } from './settings';
import { pullActiveEnergyDaily, retryPendingPushes, runDailyPull } from './sync';
import { getWeeklyReport, getWeekReviewData, saveWeeklyReport } from './weekly-report';
import {
  deleteWorkout,
  getExerciseHistory,
  getMuscleCalendar,
  getMuscleVolume,
  getTrainingFrequency,
  saveWorkout,
} from './workout';

/** テスト用 fake provider: push 呼び出しを記録し、reconcile はタイプ別の固定点を返す。 */
class FakeProvider implements HealthProvider {
  nutritionCalls: NutritionPushInput[] = [];
  bodyCalls: BodyPushInput[] = [];
  exerciseCalls: ExercisePushInput[] = [];
  deleteCalls: Array<{ type: string; ids: string[] }> = [];
  constructor(
    private opts: {
      pointsByType?: Record<string, ProviderDataPoint[]>;
      failBodyFat?: boolean;
      failNutrition?: boolean;
      failExercise?: Error; // pushExercise が投げる例外(RateLimit/ProviderApiError 分類検証用)
      failBody?: Error; // pushBodyMetric(全 kind)が投げる例外
    } = {},
  ) {}
  async reconcileDataPoints(ghDataType: string): Promise<ReconcileResult> {
    return { points: this.opts.pointsByType?.[ghDataType] ?? [], cursor: null };
  }
  async pushExercise(input: ExercisePushInput) {
    if (this.opts.failExercise) throw this.opts.failExercise;
    this.exerciseCalls.push(input);
    return { datapointId: `ex-${input.clientTag}`, dataOrigin: 'logbook' };
  }
  async pushNutrition(input: NutritionPushInput) {
    if (this.opts.failNutrition) throw new Error('nutrition push failed');
    this.nutritionCalls.push(input);
    return { datapointId: `nut-${input.clientTag}`, dataOrigin: 'logbook' };
  }
  async pushBodyMetric(input: BodyPushInput) {
    if (this.opts.failBody) throw this.opts.failBody;
    if (this.opts.failBodyFat && input.kind === 'body-fat') throw new Error('body-fat push failed');
    this.bodyCalls.push(input);
    return { datapointId: `${input.kind}-${input.clientTag}`, dataOrigin: 'logbook' };
  }
  async batchDelete(ghDataType: string, ids: string[]) {
    this.deleteCalls.push({ type: ghDataType, ids });
  }
}

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(HERE, '../db/migrations');

/** better-sqlite3 を D1Database 互換に薄くラップ(テスト専用)。prepare→bind→first/all/run + batch。 */
function fakeD1(sqlite: Database.Database): D1Database {
  const norm = (b: unknown) => (b === undefined ? null : typeof b === 'boolean' ? (b ? 1 : 0) : b);
  const makeStmt = (sql: string, binds: unknown[] = []) => ({
    sql,
    binds,
    bind(...b: unknown[]) {
      return makeStmt(sql, b.map(norm));
    },
    first<T>() {
      return (sqlite.prepare(sql).get(...this.binds) ?? null) as T | null;
    },
    all<T>() {
      return { results: sqlite.prepare(sql).all(...this.binds) as T[], success: true, meta: {} };
    },
    run() {
      const r = sqlite.prepare(sql).run(...this.binds);
      return { success: true, results: [], meta: { changes: r.changes, duration: 0 } };
    },
    raw() {
      return sqlite
        .prepare(sql)
        .raw()
        .all(...this.binds);
    },
  });
  return {
    prepare: (sql: string) => makeStmt(sql) as unknown as D1PreparedStatement,
    batch: async (stmts: D1PreparedStatement[]) => {
      const tx = sqlite.transaction((ss: Array<{ run: () => unknown }>) => ss.map((s) => s.run()));
      return tx(stmts as unknown as Array<{ run: () => unknown }>) as D1Result[];
    },
  } as unknown as D1Database;
}

function makeTestDb(): Db {
  const sqlite = new Database(':memory:');
  for (const f of readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .sort()) {
    sqlite.exec(readFileSync(join(MIGRATIONS, f), 'utf8'));
  }
  sqlite.pragma('foreign_keys = ON'); // D1 と同様に CASCADE/FK を有効化
  return new Db(fakeD1(sqlite));
}

function makeCtx(over: Partial<AppContext> = {}): AppContext {
  return {
    db: makeTestDb(),
    tokens: {} as KVNamespace,
    lock: {} as KVNamespace,
    oauth: { clientId: '', clientSecret: '' },
    featureGhNutritionPush: false, // GH push は無効(D1 のみ検証)
    pushInline: false,
    ...over,
  };
}

describe('logMeal', () => {
  it('同じ clientRequestId なら二重登録しない(冪等)', async () => {
    const ctx = makeCtx();
    const input = {
      mealType: 'Breakfast' as const,
      items: [{ foodName: '卵', caloriesKcal: 80, proteinG: 7 }],
      clientRequestId: 'idem-1',
    };
    const r1 = await logMeal(ctx, input);
    const r2 = await logMeal(ctx, input);
    expect(r2.mealId).toBe(r1.mealId);
    expect(r1.idempotentHit).toBe(false);
    expect(r2.idempotentHit).toBe(true); // 再送は『既処理』を機械可読に示す(P0-2)
    const rows = await ctx.db.raw<{ n: number }>('SELECT count(*) AS n FROM meals');
    expect(rows[0]?.n).toBe(1);
  });

  it('presetId 指定で input_method=preset / meal_items.preset_id が入る', async () => {
    const ctx = makeCtx();
    const { presetId } = await saveMealPreset(ctx, {
      name: '朝の定番',
      defaultMealType: 'Breakfast',
      items: [{ foodName: '卵', caloriesKcal: 80 }],
    });
    const r = await logMeal(ctx, {
      mealType: 'Breakfast',
      items: [{ foodName: '卵', caloriesKcal: 80 }],
      presetId,
    });
    const [meal] = await ctx.db.raw<{ input_method: string }>(
      'SELECT input_method FROM meals WHERE id = ?',
      r.mealId,
    );
    expect(meal?.input_method).toBe('preset');
    const [item] = await ctx.db.raw<{ preset_id: string | null }>(
      'SELECT preset_id FROM meal_items WHERE meal_id = ?',
      r.mealId,
    );
    expect(item?.preset_id).toBe(presetId);
  });

  it('meal + items + 台帳を1 batch で原子的に書く', async () => {
    const ctx = makeCtx();
    const r = await logMeal(ctx, {
      mealType: 'Lunch',
      items: [
        { foodName: '鶏胸肉', caloriesKcal: 165 },
        { foodName: '白米', caloriesKcal: 250 },
      ],
    });
    const rows = await ctx.db.raw<{ n: number }>(
      'SELECT count(*) AS n FROM meal_items WHERE meal_id = ?',
      r.mealId,
    );
    expect(rows[0]?.n).toBe(2);
  });
});

describe('deleteMeal', () => {
  it('meal / meal_items(CASCADE) / 台帳を原子的に削除する', async () => {
    const ctx = makeCtx();
    const r = await logMeal(ctx, {
      mealType: 'Dinner',
      items: [{ foodName: 'サーモン', caloriesKcal: 200 }],
    });
    await deleteMeal(ctx, r.mealId);
    const count = async (sql: string) => (await ctx.db.raw<{ n: number }>(sql, r.mealId))[0]?.n;
    expect(await count('SELECT count(*) AS n FROM meals WHERE id = ?')).toBe(0);
    expect(await count('SELECT count(*) AS n FROM meal_items WHERE meal_id = ?')).toBe(0);
    expect(
      await count(
        "SELECT count(*) AS n FROM gh_sync_state WHERE entity_type='meal' AND entity_id=?",
      ),
    ).toBe(0);
  });
});

describe('saveWorkout', () => {
  it('同じ clientRequestId なら二重登録しない(冪等)', async () => {
    const ctx = makeCtx();
    const input = {
      exercises: [
        {
          exerciseId: 'dumbbell-bench-press',
          sets: [{ setType: 'main' as const, entryValue: 20, reps: 10, entryUnit: 'kg' as const }],
        },
      ],
      clientRequestId: 'w-idem-1',
    };
    const r1 = await saveWorkout(ctx, input);
    const r2 = await saveWorkout(ctx, input);
    expect(r2.sessionId).toBe(r1.sessionId);
    expect(r1.idempotentHit).toBe(false);
    expect(r2.idempotentHit).toBe(true);
    // 冪等再送は偽の空サマリ(0/null)でなく永続化済みの実値を返す(P0-2 正直化)。
    expect(r2.totalVolumeKg).toBe(r1.totalVolumeKg);
    expect(r2.totalVolumeKg).toBeGreaterThan(0);
    expect(r2.title).toBe(r1.title);
    const rows = await ctx.db.raw<{ n: number }>('SELECT count(*) AS n FROM workout_sessions');
    expect(rows[0]?.n).toBe(1);
  });

  it('inline GH push の成否を ghPushed で返す(food/weight と整合)', async () => {
    const provider = new FakeProvider();
    const ctx = makeCtx({ provider, pushInline: true });
    const r = await saveWorkout(ctx, {
      exercises: [
        {
          exerciseId: 'dumbbell-bench-press',
          sets: [{ setType: 'main' as const, entryValue: 30, reps: 10, entryUnit: 'kg' as const }],
        },
      ],
    });
    expect(r.ghPushed).toBe(true);
    expect(provider.exerciseCalls.length).toBe(1);
  });

  it('セッション名を主働筋の部位から自動命名する(手入力なし)', async () => {
    const ctx = makeCtx();
    const r = await saveWorkout(ctx, {
      exercises: [
        {
          exerciseId: 'dumbbell-bench-press', // primary=chest のみ(front_delts/triceps は secondary)
          sets: [{ setType: 'main' as const, entryValue: 30, reps: 10, entryUnit: 'kg' as const }],
        },
      ],
    });
    const [s] = await ctx.db.raw<{ title: string | null }>(
      'SELECT title FROM workout_sessions WHERE id = ?',
      r.sessionId,
    );
    expect(s?.title).toBe('胸');
  });

  it('明示 title があれば自動命名より優先する', async () => {
    const ctx = makeCtx();
    const r = await saveWorkout(ctx, {
      title: 'PR Day',
      exercises: [
        {
          exerciseId: 'dumbbell-bench-press',
          sets: [{ setType: 'main' as const, entryValue: 30, reps: 10, entryUnit: 'kg' as const }],
        },
      ],
    });
    const [s] = await ctx.db.raw<{ title: string | null }>(
      'SELECT title FROM workout_sessions WHERE id = ?',
      r.sessionId,
    );
    expect(s?.title).toBe('PR Day');
  });
});

describe('自己ベスト(e1RM PR)の検知', () => {
  type TestSet = { setType?: 'main' | 'warmup'; kg: number; reps: number };
  const save = (ctx: AppContext, sets: TestSet[]) =>
    saveWorkout(ctx, {
      exercises: [
        {
          exerciseId: 'barbell-bench-press',
          sets: sets.map((s) => ({
            setType: s.setType ?? 'main',
            entryValue: s.kg,
            entryUnit: 'kg' as const,
            reps: s.reps,
          })),
        },
      ],
    });
  const useFormula = (ctx: AppContext, e1rmFormula: 'epley' | 'brzycki') =>
    updateSettings(ctx, { unitPreference: 'kg', e1rmFormula });
  const ledger = async (ctx: AppContext) =>
    (await ctx.db.raw<{ value: number }>('SELECT value FROM personal_records ORDER BY id')).map(
      (r) => r.value,
    );

  it('設定の計算式で推定 1RM を計算する', async () => {
    const epley = makeCtx();
    await save(epley, [{ kg: 100, reps: 5 }]);
    expect(await ledger(epley)).toEqual([116.67]);

    const brzycki = makeCtx();
    await useFormula(brzycki, 'brzycki');
    const r = await save(brzycki, [{ kg: 100, reps: 5 }]);
    expect(await ledger(brzycki)).toEqual([112.5]);
    expect(r.newPrs[0]?.value).toBe(112.5);
  });

  it('計算式を切り替えた後は、以前のベストも新しい式に揃えて比べる', async () => {
    const ctx = makeCtx();
    await save(ctx, [{ kg: 100, reps: 5 }]); // Epley 116.67 / Brzycki 112.5
    await useFormula(ctx, 'brzycki');
    // Brzycki 113.63。Epley で残る台帳値 116.67 より低いが、同じ式で比べれば更新
    const r = await save(ctx, [{ kg: 101, reps: 5 }]);
    expect(r.newPrs[0]).toMatchObject({ value: 113.6, prevValue: 112.5 });
    // 同じ記録では更新にならない
    expect((await save(ctx, [{ kg: 101, reps: 5 }])).newPrs).toEqual([]);
  });

  it('ウォームアップのセットは判定に含めない', async () => {
    const ctx = makeCtx();
    const first = await save(ctx, [{ setType: 'warmup', kg: 120, reps: 5 }]);
    expect(first.newPrs).toEqual([]);
    expect(await ledger(ctx)).toEqual([]);

    const r = await save(ctx, [
      { setType: 'warmup', kg: 120, reps: 5 },
      { kg: 100, reps: 5 },
    ]);
    expect(r.newPrs[0]).toMatchObject({ value: 116.7, prevValue: null });
  });

  it('セッションを削除すると、残ったセットのベストと比べる', async () => {
    const ctx = makeCtx();
    await save(ctx, [{ kg: 100, reps: 5 }]);
    const best = await save(ctx, [{ kg: 110, reps: 5 }]);
    await deleteWorkout(ctx, best.sessionId);
    const r = await save(ctx, [{ kg: 105, reps: 5 }]);
    expect(r.newPrs[0]).toMatchObject({ value: 122.5, prevValue: 116.7 });
  });
});

describe('push dead-letter (§12.2)', () => {
  let ctx: AppContext;
  beforeEach(() => {
    ctx = makeCtx();
  });

  it('retry_count が上限到達で dead_letter に隔離され、再試行対象から外れる', async () => {
    const id = ulid();
    await runBatch(ctx.db, [pendingPushStmt('meal', id)]);
    for (let i = 0; i < PUSH_MAX_RETRIES; i++) {
      await markPushFailed(ctx.db, 'meal', id, 'boom');
    }
    const [row] = await ctx.db.raw<{ sync_status: string; retry_count: number }>(
      'SELECT sync_status, retry_count FROM gh_sync_state WHERE entity_id = ?',
      id,
    );
    expect(row?.sync_status).toBe('dead_letter');
    expect(row?.retry_count).toBe(PUSH_MAX_RETRIES);
    const pending = await getPendingPushes(ctx.db);
    expect(pending.some((p) => p.entity_id === id)).toBe(false);
  });

  it('permanent=true(403相当)は1回で即 dead_letter', async () => {
    const id = ulid();
    await runBatch(ctx.db, [pendingPushStmt('meal', id)]);
    await markPushFailed(ctx.db, 'meal', id, 'forbidden', { permanent: true });
    const [row] = await ctx.db.raw<{ sync_status: string; retry_count: number }>(
      'SELECT sync_status, retry_count FROM gh_sync_state WHERE entity_id = ?',
      id,
    );
    expect(row?.sync_status).toBe('dead_letter');
    expect(row?.retry_count).toBe(1);
  });

  it('markPushDeferred は retry_count を消費せず next_retry_at を未来に置く', async () => {
    const id = ulid();
    await runBatch(ctx.db, [pendingPushStmt('meal', id)]);
    await markPushDeferred(ctx.db, 'meal', id, 3600);
    const [row] = await ctx.db.raw<{
      sync_status: string;
      retry_count: number;
      next_retry_at: number;
    }>('SELECT sync_status, retry_count, next_retry_at FROM gh_sync_state WHERE entity_id = ?', id);
    expect(row?.sync_status).toBe('pending'); // ステータス据え置き
    expect(row?.retry_count).toBe(0); // dead_letter に近づけない
    expect(row?.next_retry_at).toBeGreaterThan(Math.floor(Date.now() / 1000));
    // バックオフ中は再試行対象から外れる
    const pending = await getPendingPushes(ctx.db);
    expect(pending.some((p) => p.entity_id === id)).toBe(false);
  });

  it('1回失敗(soft)は failed + next_retry_at が付与され、即時には拾われない', async () => {
    const id = ulid();
    await runBatch(ctx.db, [pendingPushStmt('meal', id)]);
    await markPushFailed(ctx.db, 'meal', id, 'transient');
    const [row] = await ctx.db.raw<{ sync_status: string; next_retry_at: number | null }>(
      'SELECT sync_status, next_retry_at FROM gh_sync_state WHERE entity_id = ?',
      id,
    );
    expect(row?.sync_status).toBe('failed');
    expect(row?.next_retry_at).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });
});

describe('logWeight (§2.1)', () => {
  it('体重+体脂肪を D1(source=app)に保存し、両方を GH push して台帳を synced にする', async () => {
    const provider = new FakeProvider();
    const ctx = makeCtx({ provider, pushInline: true });
    const r = await logWeight(ctx, { entryValue: 75, entryUnit: 'kg', bodyFatPct: 15 });
    expect(r.ghPushed).toBe(true);
    const [row] = await ctx.db.raw<{ weight_kg: number; body_fat_pct: number; source: string }>(
      'SELECT weight_kg, body_fat_pct, source FROM body_metrics WHERE id = ?',
      r.id,
    );
    expect(row?.weight_kg).toBe(75);
    expect(row?.body_fat_pct).toBe(15);
    expect(row?.source).toBe('app');
    // weight + body-fat を別 datapoint として push
    expect(provider.bodyCalls.map((c) => c.kind).sort()).toEqual(['body-fat', 'weight']);
    const states = await ctx.db.raw<{ sync_status: string }>(
      'SELECT sync_status FROM gh_sync_state WHERE entity_id = ?',
      r.id,
    );
    expect(states.length).toBe(2);
    expect(states.every((s) => s.sync_status === 'synced')).toBe(true);
  });

  it('lb 入力は kg に正規化して保存する', async () => {
    const ctx = makeCtx({ provider: new FakeProvider(), pushInline: true });
    const r = await logWeight(ctx, { entryValue: 220, entryUnit: 'lb' });
    const [row] = await ctx.db.raw<{ weight_kg: number }>(
      'SELECT weight_kg FROM body_metrics WHERE id = ?',
      r.id,
    );
    expect(Math.round(row?.weight_kg ?? 0)).toBe(100); // 220lb ≈ 99.79kg
  });

  it('体脂肪 push 失敗でも体重は synced を維持する(独立 try/catch のリグレッション防止)', async () => {
    const ctx = makeCtx({ provider: new FakeProvider({ failBodyFat: true }), pushInline: true });
    const r = await logWeight(ctx, { entryValue: 75, entryUnit: 'kg', bodyFatPct: 15 });
    const states = await ctx.db.raw<{ entity_type: string; sync_status: string }>(
      'SELECT entity_type, sync_status FROM gh_sync_state WHERE entity_id = ?',
      r.id,
    );
    const byType = Object.fromEntries(states.map((s) => [s.entity_type, s.sync_status]));
    expect(byType.body_metric).toBe('synced');
    expect(byType.body_metric_fat).toBe('failed');
  });
});

describe('runDailyPull (§5.4)', () => {
  it('own-write(自分の push と一致する datapoint)は取り込まない(echoループ防止)', async () => {
    const ctx = makeCtx();
    // 自分の体重 push を台帳に synced で記録(gh_datapoint_id=own-dp)。
    const ownId = ulid();
    await runBatch(ctx.db, [pendingPushStmt('body_metric', ownId)]);
    await markPushSynced(ctx.db, 'body_metric', ownId, 'own-dp', 'logbook', null);
    ctx.provider = new FakeProvider({
      pointsByType: {
        weight: [
          { id: 'own-dp', timeSec: 1_750_000_000, value: 80 }, // 自分の push → skip
          { id: 'foreign-dp', timeSec: 1_750_000_100, value: 72 }, // デバイス測定 → 取込
        ],
      },
    });
    const res = await runDailyPull(ctx);
    expect(res.errors).toEqual([]);
    const rows = await ctx.db.raw<{ gh_external_id: string }>(
      'SELECT gh_external_id FROM body_metrics ORDER BY gh_external_id',
    );
    expect(rows.map((r) => r.gh_external_id)).toEqual(['foreign-dp']);
  });

  it('weight / daily-metric / sleep を JST 日付で storage に upsert する', async () => {
    const ctx = makeCtx({
      provider: new FakeProvider({
        pointsByType: {
          weight: [{ id: 'w1', timeSec: 1_750_000_000, value: 70.5 }],
          'daily-resting-heart-rate': [{ id: 'rhr1', timeSec: 1_750_000_000, value: 52 }],
          sleep: [
            {
              id: 's1',
              timeSec: 1_750_000_000,
              value: null,
              extra: {
                start_sec: 1_750_000_000,
                end_sec: 1_750_025_200,
                total_min: 420,
                deep_min: 90,
                light_min: 240,
                rem_min: 90,
                awake_min: 20,
                efficiency: 92,
              },
            },
          ],
        },
      }),
    });
    const res = await runDailyPull(ctx);
    expect(res.errors).toEqual([]);
    const n = async (sql: string) => (await ctx.db.raw<{ n: number }>(sql))[0]?.n;
    expect(await n("SELECT count(*) AS n FROM body_metrics WHERE gh_external_id='w1'")).toBe(1);
    expect(await n("SELECT count(*) AS n FROM daily_metrics WHERE metric='resting_hr'")).toBe(1);
    const [sleep] = await ctx.db.raw<{ total_min: number; efficiency: number }>(
      "SELECT total_min, efficiency FROM sleep_logs WHERE gh_external_id='s1'",
    );
    expect(sleep?.total_min).toBe(420);
    expect(sleep?.efficiency).toBe(92);
  });
});

describe('GH push 栄養忠実度(fiber/sugar/sodium)', () => {
  it('logMeal 初回 push で fiber/sugar/sodium を合算して pushNutrition に渡す', async () => {
    const provider = new FakeProvider();
    const ctx = makeCtx({ provider, featureGhNutritionPush: true, pushInline: true });
    await logMeal(ctx, {
      mealType: 'Breakfast',
      items: [
        { foodName: 'A', caloriesKcal: 200, fiberG: 3, sugarG: 5, sodiumMg: 400 },
        { foodName: 'B', caloriesKcal: 100, fiberG: 2, sugarG: 1, sodiumMg: 100 },
      ],
    });
    expect(provider.nutritionCalls.length).toBe(1);
    const call = provider.nutritionCalls[0]!;
    expect(call.fiberG).toBe(5);
    expect(call.sugarG).toBe(6);
    expect(call.sodiumMg).toBe(500);
  });

  it('retryPendingPushes(再送)も fiber/sugar/sodium を含めて pushNutrition する', async () => {
    const provider = new FakeProvider();
    const ctx = makeCtx({ provider, featureGhNutritionPush: true, pushInline: false });
    // flag on + pushInline false → ledger は pending のまま(初回 push せず)→ 再送対象。
    await logMeal(ctx, {
      mealType: 'Lunch',
      items: [
        {
          foodName: '定食',
          caloriesKcal: 600,
          proteinG: 40,
          fatG: 20,
          carbsG: 60,
          fiberG: 8,
          sugarG: 12,
          sodiumMg: 1500,
        },
      ],
    });
    expect(provider.nutritionCalls.length).toBe(0); // 初回はまだ push していない
    const r = await retryPendingPushes(ctx);
    expect(r.synced).toBe(1);
    expect(provider.nutritionCalls.length).toBe(1);
    const call = provider.nutritionCalls[0]!;
    expect(call.fiberG).toBe(8);
    expect(call.sugarG).toBe(12);
    expect(call.sodiumMg).toBe(1500);
  });
});

describe('分析(volume / calendar / history)', () => {
  const seedBench = (ctx: AppContext) =>
    saveWorkout(ctx, {
      exercises: [
        {
          exerciseId: 'dumbbell-bench-press',
          sets: [
            { setType: 'warmup', entryValue: 10, reps: 10, entryUnit: 'kg' },
            { setType: 'main', entryValue: 30, reps: 10, entryUnit: 'kg' },
            { setType: 'main', entryValue: 30, reps: 8, entryUnit: 'kg' },
            { setType: 'main', entryValue: 30, reps: 6, entryUnit: 'kg' },
          ],
        },
      ],
    });

  it('getMuscleVolume: chest は actual=effective、間接 triceps は effective が加重で下がる(P0-1)', async () => {
    const ctx = makeCtx();
    await seedBench(ctx);
    const mv = await getMuscleVolume(ctx, { windowDays: 7 });
    const chest = mv.find((m) => m.muscle === 'chest');
    expect(chest?.actual_sets).toBe(3); // warmup 除外の実施セット数
    expect(chest?.effective_sets).toBe(3); // primary(contribution 1.0)→実効も 3
    // 間接関与の triceps は actual=3 でも effective は contribution 加重で小さくなる。
    // landmark_zone/vs_target はこの effective を基準に判定する(複合種目の偽 over を防ぐ)。
    const triceps = mv.find((m) => m.muscle === 'triceps');
    expect(triceps?.actual_sets).toBe(3);
    expect(triceps?.effective_sets ?? 0).toBeGreaterThan(0);
    expect(triceps?.effective_sets ?? 99).toBeLessThan(3);
  });

  it('getMuscleCalendar: 当日に chest セルが立ち、補助筋 triceps は帰属しない', async () => {
    const ctx = makeCtx();
    await seedBench(ctx);
    const cal = await getMuscleCalendar(ctx, { days: 30 });
    const today = todayJst();
    expect(cal.sessionDates).toContain(today);
    expect(cal.cells.find((c) => c.muscle === 'chest' && c.date === today)?.sets).toBe(3);
    // ベンチの triceps は secondary → 「何の日か」を曖昧にしないため帰属しない。
    expect(cal.cells.some((c) => c.muscle === 'triceps')).toBe(false);
  });

  it('getExerciseHistory: e1RM 等を計算済みのセットで返す', async () => {
    const ctx = makeCtx();
    await seedBench(ctx);
    const sets = await getExerciseHistory(ctx, 'dumbbell-bench-press', { limit: 50 });
    const mains = sets.filter((s) => s.set_type === 'main');
    expect(mains.length).toBe(3);
    expect(mains[0]?.e1rm_kg ?? 0).toBeGreaterThan(30);
  });

  it('getTrainingFrequency: 胸の最終実施日/週次、未実施部位は null/0', async () => {
    const ctx = makeCtx();
    await seedBench(ctx); // dumbbell-bench-press(chest primary)
    const freq = await getTrainingFrequency(ctx, { weeks: 4 });
    const chest = freq.find((r) => r.region === '胸');
    expect(chest?.last_trained_date).toBe(todayJst());
    expect(chest?.days_since).toBe(0);
    expect(chest?.weekly_counts[0]).toBe(1);
    expect(chest?.total_sets).toBe(3); // main 3本(warmup 除外)
    const legs = freq.find((r) => r.region === '脚');
    expect(legs?.last_trained_date).toBeNull();
    expect(legs?.weekly_counts).toEqual([0, 0, 0, 0]);
    expect(legs?.total_sets).toBe(0);
  });
});

describe('週次レポート(weekly-report)', () => {
  const WS = '2025-01-05'; // 固定の過去週(日〜土: 2025-01-05..2025-01-11)
  const seedWeek = async (ctx: AppContext) => {
    await saveWorkout(ctx, {
      date: '2025-01-06',
      exercises: [
        {
          exerciseId: 'dumbbell-bench-press',
          sets: [{ setType: 'main', entryValue: 30, reps: 10, entryUnit: 'kg' }],
        },
      ],
    });
    await logMeal(ctx, {
      date: '2025-01-06',
      mealType: 'Lunch',
      items: [{ foodName: '鶏', caloriesKcal: 200, proteinG: 30 }],
    });
  };

  it('getWeekReviewData: 固定週の決定的データパック(isComplete・帯分布・栄養日数)', async () => {
    const ctx = makeCtx();
    await seedWeek(ctx);
    const d = await getWeekReviewData(ctx, WS);
    expect(d.weekStart).toBe(WS);
    expect(d.weekEnd).toBe('2025-01-11');
    expect(d.isComplete).toBe(true);
    expect(d.coverageDays).toBe(7);
    expect(d.schemaVersion).toBe(1);
    expect(d.sensingProvenance).toBe('d1_confirmed'); // 遠い過去=確定
    expect(d.training.sessions).toBe(1);
    expect(d.training.hasData).toBe(true);
    const zoneTotal = Object.values(d.training.landmarkZones).reduce((a, b) => a + b, 0);
    expect(zoneTotal).toBeGreaterThan(0); // landmark 設定済の部位が帯に計上される
    expect(d.nutrition.daysLogged).toBe(1);
  });

  it('saveWeeklyReport→getWeeklyReport: 保存/再取得・created の真偽・snapshot 維持', async () => {
    const ctx = makeCtx();
    await seedWeek(ctx);
    const r1 = await saveWeeklyReport(ctx, {
      weekStart: WS,
      scores: { overall: 80, training: 82, nutrition: 70, recovery: null, body: null },
      headline: '良い週',
      recoveryNote: '睡眠データ不足',
      subjectiveContext: '膝に軽い違和感',
    });
    expect(r1.created).toBe(true);
    expect(r1.weekEnd).toBe('2025-01-11');
    expect(r1.subjectiveContext).toBe('膝に軽い違和感');

    const got = await getWeeklyReport(ctx, WS);
    expect(got?.overall_score).toBe(80);
    expect(got?.headline).toBe('良い週');
    expect(got?.subjective_context).toBe('膝に軽い違和感');
    const snap1 = got?.metrics_json ?? '';
    expect(snap1.length).toBeGreaterThan(0);

    // 再保存(上書き): created=false、metrics_json は再凍結せず維持(refreshSnapshot 未指定)。
    const r2 = await saveWeeklyReport(ctx, {
      weekStart: WS,
      scores: { overall: 90, training: 90, nutrition: 80, recovery: null, body: null },
      headline: '見直し',
    });
    expect(r2.created).toBe(false);
    const got2 = await getWeeklyReport(ctx, WS);
    expect(got2?.overall_score).toBe(90);
    expect(got2?.headline).toBe('見直し');
    expect(got2?.metrics_json).toBe(snap1); // snapshot 維持(当時の事実のまま)
  });

  it('進行中(週末が未来)の週は保存を拒否する', async () => {
    const ctx = makeCtx();
    // 先週日曜 + 21日 = 2週先の日曜(必ず未来の未完了週・時刻非依存)。
    const futureSunday = jstDatePlusDays(lastCompletedWeekJst().weekStart, 21);
    await expect(
      saveWeeklyReport(ctx, {
        weekStart: futureSunday,
        scores: { overall: 50, training: 50, nutrition: 50, recovery: 50, body: 50 },
        headline: 'まだ終わってない週',
      }),
    ).rejects.toThrow();
  });

  it('非日曜の weekStart は reject する(自然キー=JST日曜の不変条件)', async () => {
    const ctx = makeCtx();
    await expect(
      saveWeeklyReport(ctx, {
        weekStart: '2025-01-06', // 月曜(2025-01-05 が日曜)
        scores: { overall: 50, training: null, nutrition: null, recovery: null, body: null },
        headline: 'x',
      }),
    ).rejects.toThrow();
  });

  it('スコア範囲外(>100)は CHECK 制約で弾く', async () => {
    const ctx = makeCtx();
    await expect(
      saveWeeklyReport(ctx, {
        weekStart: WS,
        scores: { overall: 150, training: null, nutrition: null, recovery: null, body: null },
        headline: 'invalid',
      }),
    ).rejects.toThrow();
  });
});

describe('プリセット按分(logMealFromPreset)', () => {
  it('servings 倍率で全栄養素をスケールして記録する(WPI 30g→40g = 1.3333)', async () => {
    const ctx = makeCtx();
    const { presetId } = await saveMealPreset(ctx, {
      name: 'WPI 30g',
      defaultMealType: 'Anytime',
      items: [{ foodName: 'WPI', caloriesKcal: 113, proteinG: 27, fatG: 0.6, carbsG: 1.8 }],
    });
    const r = await logMealFromPreset(ctx, { presetId, servings: 1.3333, mealType: 'Anytime' });
    const [item] = await ctx.db.raw<{ calories_kcal: number; protein_g: number; quantity: number }>(
      'SELECT calories_kcal, protein_g, quantity FROM meal_items WHERE meal_id = ?',
      r.mealId,
    );
    expect(item?.calories_kcal).toBe(150.7); // 113 × 1.3333 = 150.66 → 0.1丸め
    expect(item?.protein_g).toBe(36); // 27 × 1.3333 = 35.999 → 36.0
    const [meal] = await ctx.db.raw<{ input_method: string }>(
      'SELECT input_method FROM meals WHERE id = ?',
      r.mealId,
    );
    expect(meal?.input_method).toBe('preset');
  });

  it('存在しない presetId は DomainError', async () => {
    const ctx = makeCtx();
    await expect(logMealFromPreset(ctx, { presetId: 'nope' })).rejects.toThrow();
  });
});

describe('体重の取消(deleteBodyMetric)', () => {
  it('D1 行と台帳を削除し、GH datapoint も best-effort 削除する', async () => {
    const provider = new FakeProvider();
    const ctx = makeCtx({ provider, pushInline: true });
    const { id } = await logWeight(ctx, { entryValue: 71.6, entryUnit: 'kg' });
    const res = await deleteBodyMetric(ctx, id);
    expect(res.deleted).toBe(true);
    expect(res.ghDeleted).toBe(true); // synced 済 datapoint を batchDelete
    expect(provider.deleteCalls.some((c) => c.type === 'weight')).toBe(true);
    const n = async (sql: string) => (await ctx.db.raw<{ n: number }>(sql, id))[0]?.n;
    expect(await n('SELECT count(*) AS n FROM body_metrics WHERE id = ?')).toBe(0);
    expect(await n('SELECT count(*) AS n FROM gh_sync_state WHERE entity_id = ?')).toBe(0);
  });
});

describe('種目エイリアス検索(searchExercises alias)', () => {
  it('名前に無い略称(OHP)でも alias 経由でヒットする', async () => {
    const ctx = makeCtx();
    const rows = await searchExercises(ctx.db, { query: 'OHP' });
    expect(rows.some((e) => e.id === 'overhead-press')).toBe(true);
  });
});

describe('消費カロリー日次集計(pullActiveEnergyDaily)', () => {
  it('分単位 kcal を JST 日付で合算して daily_metric(active_energy_kcal) に格納', async () => {
    const ctx = makeCtx({
      provider: new FakeProvider({
        pointsByType: {
          'active-energy-burned': [
            { id: 'a', timeSec: 1_750_000_000, value: 5 },
            { id: 'b', timeSec: 1_750_000_060, value: 7 },
            { id: 'c', timeSec: 1_750_000_120, value: 3 },
          ],
        },
      }),
    });
    const r = await pullActiveEnergyDaily(ctx, { days: 7 });
    expect(r.dates).toBe(1); // 同一 JST 日に合算
    const [m] = await ctx.db.raw<{ value: number; unit: string }>(
      "SELECT value, unit FROM daily_metrics WHERE metric='active_energy_kcal'",
    );
    expect(m?.value).toBe(15); // 5+7+3
    expect(m?.unit).toBe('kcal');
  });
});

describe('retryPendingPushes 再送経路と例外分類 (§12.2)', () => {
  const now = () => Math.floor(Date.now() / 1000);

  it('workout pending を再送して synced にする(displayName は保存済み自動命名 title)', async () => {
    const provider = new FakeProvider();
    const ctx = makeCtx({ provider, pushInline: false }); // inline 送らず → 台帳 pending のまま
    const r = await saveWorkout(ctx, {
      exercises: [
        {
          exerciseId: 'dumbbell-bench-press', // primary=chest → 自動命名「胸」
          sets: [{ setType: 'main' as const, entryValue: 30, reps: 10, entryUnit: 'kg' as const }],
        },
      ],
    });
    const res = await retryPendingPushes(ctx);
    expect(res.synced).toBe(1);
    expect(provider.exerciseCalls.length).toBe(1);
    expect(provider.exerciseCalls[0]?.displayName).toBe('胸'); // 'Workout' 固定でない(inline と一致)
    const [row] = await ctx.db.raw<{ sync_status: string; gh_datapoint_id: string | null }>(
      "SELECT sync_status, gh_datapoint_id FROM gh_sync_state WHERE entity_type='workout' AND entity_id=?",
      r.sessionId,
    );
    expect(row?.sync_status).toBe('synced');
  });

  it('body_metric(weight) pending を再送して synced にする', async () => {
    const provider = new FakeProvider();
    const ctx = makeCtx({ provider, pushInline: false });
    await logWeight(ctx, { entryValue: 75, entryUnit: 'kg' });
    const res = await retryPendingPushes(ctx);
    expect(res.synced).toBe(1);
    expect(provider.bodyCalls.some((c) => c.kind === 'weight')).toBe(true);
    const [row] = await ctx.db.raw<{ sync_status: string }>(
      "SELECT sync_status FROM gh_sync_state WHERE entity_type='body_metric'",
    );
    expect(row?.sync_status).toBe('synced');
  });

  it('RateLimitError は retry_count を消費せず pending 据え置き + next_retry_at 未来(dead_letter 化しない)', async () => {
    const provider = new FakeProvider({ failExercise: new RateLimitError(120) });
    const ctx = makeCtx({ provider, pushInline: false });
    const r = await saveWorkout(ctx, {
      exercises: [
        {
          exerciseId: 'dumbbell-bench-press',
          sets: [{ setType: 'main' as const, entryValue: 30, reps: 10, entryUnit: 'kg' as const }],
        },
      ],
    });
    const res = await retryPendingPushes(ctx);
    expect(res.failed).toBe(1);
    const [row] = await ctx.db.raw<{
      sync_status: string;
      retry_count: number;
      next_retry_at: number | null;
    }>(
      "SELECT sync_status, retry_count, next_retry_at FROM gh_sync_state WHERE entity_type='workout' AND entity_id=?",
      r.sessionId,
    );
    expect(row?.sync_status).toBe('pending');
    expect(row?.retry_count).toBe(0);
    expect(row?.next_retry_at ?? 0).toBeGreaterThan(now());
  });

  it('ProviderApiError(403) は1回で即 dead_letter(scope 不足 push の暴走防止)', async () => {
    const provider = new FakeProvider({ failExercise: new ProviderApiError(403, 'forbidden') });
    const ctx = makeCtx({ provider, pushInline: false });
    const r = await saveWorkout(ctx, {
      exercises: [
        {
          exerciseId: 'dumbbell-bench-press',
          sets: [{ setType: 'main' as const, entryValue: 30, reps: 10, entryUnit: 'kg' as const }],
        },
      ],
    });
    await retryPendingPushes(ctx);
    const [row] = await ctx.db.raw<{ sync_status: string; retry_count: number }>(
      "SELECT sync_status, retry_count FROM gh_sync_state WHERE entity_type='workout' AND entity_id=?",
      r.sessionId,
    );
    expect(row?.sync_status).toBe('dead_letter');
    expect(row?.retry_count).toBe(1);
  });
});

describe('削除の GH 連携 (§8.5)', () => {
  it('deleteWorkout: D1 正本 + 台帳を削除し、push 済み exercise datapoint を batchDelete する', async () => {
    const provider = new FakeProvider();
    const ctx = makeCtx({ provider, pushInline: true }); // inline push → 台帳 synced + gh_datapoint_id
    const r = await saveWorkout(ctx, {
      exercises: [
        {
          exerciseId: 'dumbbell-bench-press',
          sets: [{ setType: 'main' as const, entryValue: 30, reps: 10, entryUnit: 'kg' as const }],
        },
      ],
    });
    expect(r.ghPushed).toBe(true);
    const del = await deleteWorkout(ctx, r.sessionId);
    expect(del.ghDeleted).toBe(true);
    expect(provider.deleteCalls.some((c) => c.type === 'exercise')).toBe(true); // nutrition-log と取り違えない
    const [sess] = await ctx.db.raw<{ n: number }>(
      'SELECT count(*) AS n FROM workout_sessions WHERE id=?',
      r.sessionId,
    );
    expect(sess?.n).toBe(0);
    const [sets] = await ctx.db.raw<{ n: number }>('SELECT count(*) AS n FROM workout_sets');
    expect(sets?.n).toBe(0); // CASCADE
    const [led] = await ctx.db.raw<{ n: number }>(
      "SELECT count(*) AS n FROM gh_sync_state WHERE entity_type='workout' AND entity_id=?",
      r.sessionId,
    );
    expect(led?.n).toBe(0);
    // セッションで達成した PR も消える(achieved_set_id ON DELETE SET NULL の orphan を残さない)。
    const [pr] = await ctx.db.raw<{ n: number }>('SELECT count(*) AS n FROM personal_records');
    expect(pr?.n).toBe(0);
  });

  it('deleteMeal: featureGhNutritionPush 時は nutrition-log datapoint も batchDelete する', async () => {
    const provider = new FakeProvider();
    const ctx = makeCtx({ provider, featureGhNutritionPush: true, pushInline: true });
    const r = await logMeal(ctx, {
      mealType: 'Lunch',
      items: [{ foodName: '鶏胸肉', caloriesKcal: 165, proteinG: 31 }],
    });
    const del = await deleteMeal(ctx, r.mealId);
    expect(del.ghDeleted).toBe(true);
    expect(provider.deleteCalls.some((c) => c.type === 'nutrition-log')).toBe(true);
    const [meal] = await ctx.db.raw<{ n: number }>(
      'SELECT count(*) AS n FROM meals WHERE id=?',
      r.mealId,
    );
    expect(meal?.n).toBe(0);
  });
});

describe('isKnownOwnWrite(echo ループ防止=二重計上防止の核)', () => {
  it('gh_data_origin 一致(datapoint_id 不一致)でも own-write と判定する', async () => {
    const db = makeTestDb();
    await runBatch(db, [pendingPushStmt('meal', 'm1')]);
    await markPushSynced(db, 'meal', 'm1', 'dp-A', 'logbook', null);
    // 別 datapoint_id でも同じ origin('logbook')→ 自分の書き込み
    expect(await isKnownOwnWrite(db, 'dp-DIFFERENT', 'logbook')).toBe(true);
    // datapoint も origin も未知(他デバイス測定)→ 取り込む
    expect(await isKnownOwnWrite(db, 'dp-foreign', 'fitbit-mirror')).toBe(false);
  });

  it('空文字 origin は誤一致しない(空 origin の外部点を own-write 扱いしない)', async () => {
    const db = makeTestDb();
    await runBatch(db, [pendingPushStmt('meal', 'm1')]);
    await markPushSynced(db, 'meal', 'm1', 'dp-A', '', null); // origin 空で synced
    expect(await isKnownOwnWrite(db, 'dp-EXTERNAL', '')).toBe(false); // ''='' の誤一致なし
    expect(await isKnownOwnWrite(db, 'dp-A', '')).toBe(true); // datapoint_id 一致は有効
  });

  it('datapoint_id も origin も無ければ own-write でない(両 null ガード)', async () => {
    const db = makeTestDb();
    expect(await isKnownOwnWrite(db, undefined, undefined)).toBe(false);
    expect(await isKnownOwnWrite(db, '', '')).toBe(false); // 空文字は null 扱い
  });
});

describe('血圧(logBloodPressure / deleteBloodPressure)', () => {
  it('収縮期/拡張期/脈拍を D1 に保存し、measuredAtSec の JST 日付で引ける(GH には送らない)', async () => {
    const provider = new FakeProvider();
    const ctx = makeCtx({ provider, pushInline: true });
    const measuredAtSec = Math.floor(Date.UTC(2026, 5, 13, 22, 30) / 1000); // JST 6/14 07:30
    const r = await logBloodPressure(ctx, {
      systolicMmhg: 118,
      diastolicMmhg: 76,
      pulseBpm: 58,
      measuredAtSec,
    });
    expect(r.idempotentHit).toBe(false);
    const rows = await getBloodPressureByDate(ctx.db, '2026-06-14');
    expect(rows).toEqual([
      {
        id: r.id,
        date: '2026-06-14',
        measured_at: measuredAtSec,
        systolic_mmhg: 118,
        diastolic_mmhg: 76,
        pulse_bpm: 58,
        note: null,
      },
    ]);
    // GH API に血圧 dataType は無い → push も台帳登録もしない。
    expect(provider.bodyCalls).toHaveLength(0);
    const ledger = await ctx.db.raw('SELECT 1 FROM gh_sync_state WHERE entity_id=?', r.id);
    expect(ledger).toHaveLength(0);
  });

  it('同じ clientRequestId なら二重登録しない(冪等)', async () => {
    const ctx = makeCtx();
    const input = { systolicMmhg: 120, diastolicMmhg: 80, clientRequestId: 'bp-1' };
    const a = await logBloodPressure(ctx, input);
    const b = await logBloodPressure(ctx, input);
    expect(b).toEqual({ id: a.id, idempotentHit: true });
    const n = await ctx.db.raw('SELECT 1 FROM blood_pressure_logs');
    expect(n).toHaveLength(1);
  });

  it('収縮期 <= 拡張期 や範囲外は DomainError で弾く', async () => {
    const ctx = makeCtx();
    await expect(logBloodPressure(ctx, { systolicMmhg: 80, diastolicMmhg: 80 })).rejects.toThrow(
      DomainError,
    );
    await expect(logBloodPressure(ctx, { systolicMmhg: 400, diastolicMmhg: 80 })).rejects.toThrow(
      DomainError,
    );
  });

  it('date + timeJst で過去日の測定時刻を JST として保存する', async () => {
    const ctx = makeCtx();
    const date = jstDatePlusDays(todayJst(), -1);
    const r = await logBloodPressure(ctx, {
      systolicMmhg: 135,
      diastolicMmhg: 85,
      date,
      timeJst: '21:30',
    });
    const [row] = await getBloodPressureByDate(ctx.db, date);
    expect(row?.id).toBe(r.id);
    expect(row?.measured_at).toBe(Date.parse(`${date}T21:30:00+09:00`) / 1000);
  });

  it('過去日を date だけで渡すと測定時刻を捏造せず弾く', async () => {
    const ctx = makeCtx();
    await expect(
      logBloodPressure(ctx, {
        systolicMmhg: 120,
        diastolicMmhg: 80,
        date: jstDatePlusDays(todayJst(), -1),
      }),
    ).rejects.toThrow(DomainError);
  });

  it('date と measuredAtSec の JST 日付が食い違う・両時刻指定・未来・ミリ秒は弾く', async () => {
    const ctx = makeCtx();
    const base = { systolicMmhg: 120, diastolicMmhg: 80 };
    const now = Math.floor(Date.now() / 1000);
    const bad = [
      { ...base, date: jstDatePlusDays(todayJst(), -3), measuredAtSec: now },
      { ...base, timeJst: '07:00', measuredAtSec: now },
      { ...base, measuredAtSec: now + 7 * 86400 },
      { ...base, measuredAtSec: now * 1000 },
    ];
    for (const input of bad) {
      await expect(logBloodPressure(ctx, input)).rejects.toThrow(DomainError);
    }
    expect(await ctx.db.raw('SELECT 1 FROM blood_pressure_logs')).toHaveLength(0);
  });

  it('空白だけの note は null で保存する', async () => {
    const ctx = makeCtx();
    const { id } = await logBloodPressure(ctx, {
      systolicMmhg: 120,
      diastolicMmhg: 80,
      note: '  ',
    });
    const rows = await ctx.db.raw<{ note: string | null }>(
      'SELECT note FROM blood_pressure_logs WHERE id=?',
      id,
    );
    expect(rows[0]?.note).toBeNull();
  });

  it('deleteBloodPressure: 行を削除し、無い id は deleted=false', async () => {
    const ctx = makeCtx();
    const { id } = await logBloodPressure(ctx, { systolicMmhg: 120, diastolicMmhg: 80 });
    expect(await deleteBloodPressure(ctx, id)).toEqual({ deleted: true });
    expect(await deleteBloodPressure(ctx, id)).toEqual({ deleted: false });
  });
});

it('喫煙記録の再送を重複させず、日付の訂正と削除を反映します', async () => {
  const { saveSmoking, listSmoking, smokingBatch } = await import('./smoking');
  const db = makeTestDb();
  const row = { id: 'a'.repeat(64), revision: 1, at: Date.parse('2026-12-31T14:59:59Z') / 1000 };
  await saveSmoking(db, [row, row]);
  expect(await listSmoking(db, '2026-12-31')).toEqual([{ id: row.id, at: row.at }]);
  const moved = { ...row, revision: 2, at: row.at + 1 };
  await saveSmoking(db, [moved, row]);
  expect(await listSmoking(db, '2026-12-31')).toEqual([]);
  expect(await listSmoking(db, '2027-01-01')).toEqual([{ id: row.id, at: moved.at }]);
  await saveSmoking(db, [{ ...row, revision: 3, at: null }, moved]);
  expect(await listSmoking(db, '2027-01-01')).toEqual([]);
  expect(smokingBatch.safeParse([{ ...row, mac: 'private' }]).success).toBe(false);
});

it('喫煙記録を期間内の全日について日別に集計し、記録の無い日は 0 本で返します', async () => {
  const { saveSmoking, getSmokingDaily, getSmokingFirstDate } = await import('./smoking');
  const db = makeTestDb();
  expect(await getSmokingFirstDate(db)).toBeNull();
  const at = (iso: string) => Date.parse(iso) / 1000;
  const id = (c: string) => c.repeat(64);
  await saveSmoking(db, [
    { id: id('a'), revision: 1, at: at('2026-12-30T08:00:00+09:00') },
    { id: id('b'), revision: 1, at: at('2026-12-30T23:30:00+09:00') },
    { id: id('c'), revision: 1, at: at('2027-01-01T12:00:00+09:00') },
    { id: id('d'), revision: 1, at: at('2026-12-29T12:00:00+09:00') },
    { id: id('e'), revision: 1, at: at('2027-01-01T13:00:00+09:00') },
  ]);
  await saveSmoking(db, [{ id: id('e'), revision: 2, at: null }]);
  expect(await getSmokingFirstDate(db)).toBe('2026-12-29');
  expect(await getSmokingDaily(db, '2026-12-30', '2027-01-01')).toEqual([
    {
      date: '2026-12-30',
      count: 2,
      firstAt: at('2026-12-30T08:00:00+09:00'),
      lastAt: at('2026-12-30T23:30:00+09:00'),
    },
    { date: '2026-12-31', count: 0, firstAt: null, lastAt: null },
    {
      date: '2027-01-01',
      count: 1,
      firstAt: at('2027-01-01T12:00:00+09:00'),
      lastAt: at('2027-01-01T12:00:00+09:00'),
    },
  ]);
});

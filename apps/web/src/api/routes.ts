import {
  aggregateSessionMuscles,
  autocompleteFoods,
  DomainError,
  deleteBloodPressure,
  deleteBodyMetric,
  deleteMeal,
  deleteMealPresetRow,
  deleteRoutine,
  deleteWorkout,
  getActiveNutritionTarget,
  getAllSyncRuns,
  getBloodPressureByDate,
  getBodyForDate,
  getBodyLogByDate,
  getDailyMetricsByDate,
  getExerciseHistory,
  getExerciseMusclesForExercises,
  getGhAuthError,
  getInProgressSession,
  getMealById,
  getMealItems,
  getMealItemsForMeals,
  getMealsByDate,
  getMuscleCalendar,
  getMuscleVolume,
  getNutritionScore,
  getPushQueueStats,
  getReadiness,
  getRecentPrs,
  getRecentSessions,
  getRoutine,
  getRoutines,
  getSessionDetail,
  getSettings,
  getSleepByDate,
  getTrends,
  getWeeklyReport,
  getWeeklySummaryNow,
  jstDaysAgo,
  LogBloodPressureInputSchema,
  LogMealInputSchema,
  type LogWeightInput,
  listMealPresets,
  listWeeklyReports,
  logBloodPressure,
  logMeal,
  logWeight,
  type MealItemInput,
  MealItemInputSchema,
  makeContext,
  SaveWorkoutInputSchema,
  type SetNutritionTargetInput,
  saltGFromSodiumMg,
  saveMealPreset,
  saveWorkout,
  searchExercises,
  setNutritionTarget,
  setWorkoutNote,
  type UpdateSettingsInput,
  updateSettings,
  WeekReviewData,
} from '@ghs/core';
import { listSmoking } from '@ghs/core/services/smoking';
import { todayJst } from '@ghs/core/util/date';
import { Hono } from 'hono';
import type { HonoEnv } from '../env';
import { runGhSync } from '../sync';
import { clampQueryInt } from './helpers';

/** 破損しても落ちない JSON.parse(失敗時 null)。 */
function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/** UIバックエンド /api(§10.4 read 契約と対応, 全 write は services 経由 §8.5)。 */
export const api = new Hono<HonoEnv>();

api.get('/me', (c) => {
  const user = c.get('user');
  return c.json({ email: user.email, sub: user.sub });
});

api.get('/settings', async (c) => {
  const ctx = makeContext(c.env);
  const [settings, target] = await Promise.all([
    getSettings(ctx.db),
    getActiveNutritionTarget(ctx.db),
  ]);
  return c.json({ settings, nutritionTarget: target });
});

api.patch('/settings', async (c) => {
  const ctx = makeContext(c.env);
  const body = (await c.req.json()) as UpdateSettingsInput;
  if (
    (body?.unitPreference !== 'kg' && body?.unitPreference !== 'lb') ||
    (body?.e1rmFormula !== 'epley' && body?.e1rmFormula !== 'brzycki')
  ) {
    return c.json({ error: 'unitPreference(kg|lb) and e1rmFormula(epley|brzycki) required' }, 400);
  }
  // BMR用プロフィール(任意)。範囲外は null に正規化(捏造を避ける)。
  const num = (v: unknown, lo: number, hi: number) =>
    typeof v === 'number' && v >= lo && v <= hi ? v : null;
  await updateSettings(ctx, {
    unitPreference: body.unitPreference,
    e1rmFormula: body.e1rmFormula,
    locale: body.locale,
    heightCm: num(body.heightCm, 50, 300),
    birthYear: num(body.birthYear, 1900, 2100),
    sex: body.sex === 'male' || body.sex === 'female' ? body.sex : null,
  });
  return c.json({ ok: true });
});

api.put('/nutrition-targets', async (c) => {
  const ctx = makeContext(c.env);
  const body = (await c.req.json()) as SetNutritionTargetInput;
  const nums = [body?.kcal, body?.proteinG, body?.fatG, body?.carbsG];
  if (
    !['bulk', 'cut', 'maintain'].includes(body?.phase) ||
    nums.some((v) => typeof v !== 'number' || v < 0)
  ) {
    return c.json({ error: 'phase(bulk|cut|maintain) and non-negative kcal/PFC required' }, 400);
  }
  await setNutritionTarget(ctx, body);
  return c.json({ ok: true });
});

api.get('/exercises/search', async (c) => {
  const ctx = makeContext(c.env);
  const q = c.req.query('q');
  const muscle = c.req.query('muscle');
  const rows = await searchExercises(ctx.db, { query: q, muscle, limit: 50 });
  return c.json({ exercises: rows });
});

api.get('/foods/autocomplete', async (c) => {
  const ctx = makeContext(c.env);
  const q = c.req.query('q') ?? '';
  if (q.trim().length === 0) return c.json({ foods: [] });
  const items = await autocompleteFoods(ctx.db, q, 8);
  // 同名は最新1件に集約して候補化(food_name + 直近PFC)。
  const seen = new Set<string>();
  const foods: Array<{
    food_name: string;
    calories_kcal: number;
    protein_g: number;
    fat_g: number;
    carbs_g: number;
    sodium_mg: number | null;
    fiber_g: number | null;
  }> = [];
  for (const it of items) {
    if (seen.has(it.food_name)) continue;
    seen.add(it.food_name);
    foods.push({
      food_name: it.food_name,
      calories_kcal: it.calories_kcal,
      protein_g: it.protein_g,
      fat_g: it.fat_g,
      carbs_g: it.carbs_g,
      sodium_mg: it.sodium_mg,
      fiber_g: it.fiber_g,
    });
  }
  return c.json({ foods });
});

api.get('/exercises/:id/history', async (c) => {
  const ctx = makeContext(c.env);
  const since = c.req.query('since');
  const limitRaw = c.req.query('limit');
  const limit = limitRaw ? Math.min(2000, Math.max(1, Number(limitRaw) || 0)) : undefined;
  const sets = await getExerciseHistory(ctx, c.req.param('id'), { since, limit });
  return c.json({ provenance: 'd1_confirmed', sets });
});

api.get('/trends', async (c) => {
  const ctx = makeContext(c.env);
  const days = clampQueryInt(c, 'days', 90, 365);
  const trends = await getTrends(ctx.db, jstDaysAgo(days));
  return c.json({ days, provenance: 'd1_confirmed', ...trends });
});

// 週間サマリー(直近7日)= 画像エクスポート + MCP get_weekly_summary と共有。
api.get('/weekly-summary', async (c) => {
  const ctx = makeContext(c.env);
  const [summary, target] = await Promise.all([
    getWeeklySummaryNow(ctx.db),
    getActiveNutritionTarget(ctx.db),
  ]);
  return c.json({ provenance: 'd1_confirmed', ...summary, target });
});

// 週次レポート(AI生成・MCP保存)。読み取りのみ(生成は MCP 専用)。一覧は軽量(metrics_json 除外)。
api.get('/weekly-reports', async (c) => {
  const ctx = makeContext(c.env);
  const rows = await listWeeklyReports(ctx);
  return c.json({
    provenance: 'd1_confirmed',
    reports: rows.map((r) => ({
      week_start: r.week_start,
      week_end: r.week_end,
      overall_score: r.overall_score,
      training_score: r.training_score,
      nutrition_score: r.nutrition_score,
      recovery_score: r.recovery_score,
      body_score: r.body_score,
      headline: r.headline,
      updated_at: r.updated_at,
    })),
  });
});

api.get('/weekly-reports/:weekStart', async (c) => {
  const ctx = makeContext(c.env);
  const r = await getWeeklyReport(ctx, c.req.param('weekStart'));
  if (!r) return c.json({ error: 'not found' }, 404);
  // 詳細は metrics を Zod 検証してから返す(破損/旧スキーマは null=詳細画面のクラッシュ防止。items_json と同方針)。
  const parsedMetrics = WeekReviewData.safeParse(safeJson(r.metrics_json));
  const metrics = parsedMetrics.success ? parsedMetrics.data : null;
  return c.json({
    provenance: 'd1_confirmed',
    week_start: r.week_start,
    week_end: r.week_end,
    overall_score: r.overall_score,
    training_score: r.training_score,
    nutrition_score: r.nutrition_score,
    recovery_score: r.recovery_score,
    body_score: r.body_score,
    headline: r.headline,
    training_note: r.training_note,
    nutrition_note: r.nutrition_note,
    recovery_note: r.recovery_note,
    body_note: r.body_note,
    focus_next_week: r.focus_next_week,
    subjective_context: r.subjective_context,
    metrics,
    created_at: r.created_at,
    updated_at: r.updated_at,
  });
});

// Readiness(コンディション信号)= 個人ベースライン比の相対逸脱。MCP get_readiness と共有。
api.get('/readiness', async (c) => {
  const ctx = makeContext(c.env);
  const date = c.req.query('date') ?? undefined;
  return c.json({ provenance: 'd1_confirmed', ...(await getReadiness(ctx.db, date)) });
});

// 食事スコア(マクロ目標適合度・レーダー)。MCP get_nutrition_score と共有。
api.get('/nutrition-score', async (c) => {
  const ctx = makeContext(c.env);
  const date = c.req.query('date') ?? undefined;
  return c.json({ provenance: 'd1_confirmed', ...(await getNutritionScore(ctx, date)) });
});

// トレーニングルーティン(AI作成・参照専用)。CRUD は MCP、Web は読み取りのみ。
api.get('/routines', async (c) => {
  const ctx = makeContext(c.env);
  return c.json({ provenance: 'd1_confirmed', routines: await getRoutines(ctx.db) });
});
api.get('/routines/:id', async (c) => {
  const ctx = makeContext(c.env);
  const r = await getRoutine(ctx.db, c.req.param('id'));
  if (!r) return c.json({ error: 'not_found' }, 404);
  return c.json({ provenance: 'd1_confirmed', ...r });
});
api.delete('/routines/:id', async (c) => {
  const ctx = makeContext(c.env);
  return c.json(await deleteRoutine(ctx.db, c.req.param('id')));
});

// 体組成の測定ログ(その日・全行)= からだ画面の一覧+削除用。
api.get('/body-log', async (c) => {
  const ctx = makeContext(c.env);
  const date =
    c.req.query('date') ?? new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
  return c.json({ provenance: 'd1_confirmed', date, logs: await getBodyLogByDate(ctx.db, date) });
});

// 体組成ログの削除(D1 削除 + app-push 分は GH も best-effort 削除, §8.5 services 経由)。
api.delete('/body-metrics/:id', async (c) => {
  const ctx = makeContext(c.env);
  return c.json(await deleteBodyMetric(ctx, c.req.param('id')));
});

// 血圧の測定ログ(その日・全行)と削除。D1 のみ(GH API に血圧の型が無い)。
api.get('/blood-pressure-log', async (c) => {
  const ctx = makeContext(c.env);
  const date =
    c.req.query('date') ?? new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
  return c.json({
    provenance: 'd1_confirmed',
    date,
    logs: await getBloodPressureByDate(ctx.db, date),
  });
});
api.delete('/blood-pressure/:id', async (c) => {
  const ctx = makeContext(c.env);
  return c.json(await deleteBloodPressure(ctx, c.req.param('id')));
});

api.get('/muscle-volume', async (c) => {
  const ctx = makeContext(c.env);
  const windowDays = Number(c.req.query('window') ?? '7') || 7;
  const muscles = await getMuscleVolume(ctx, { windowDays });
  return c.json({ windowDays, provenance: 'd1_confirmed', muscles });
});

api.get('/training-calendar', async (c) => {
  const ctx = makeContext(c.env);
  const days = clampQueryInt(c, 'days', 30, 120);
  const cal = await getMuscleCalendar(ctx, { days });
  return c.json({ provenance: 'd1_confirmed', ...cal });
});

api.get('/today', async (c) => {
  const ctx = makeContext(c.env);
  const date = c.req.query('date') ?? undefined;
  const d = date ?? new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
  const [meals, inProgress, body, sleep, daily] = await Promise.all([
    getMealsByDate(ctx.db, d),
    getInProgressSession(ctx.db),
    getBodyForDate(ctx.db, d),
    getSleepByDate(ctx.db, d),
    getDailyMetricsByDate(ctx.db, d),
  ]);
  const itemsByMeal = await getMealItemsForMeals(
    ctx.db,
    meals.map((m) => m.id),
  );
  const mealsWithItems = meals.map((m) => ({ ...m, items: itemsByMeal.get(m.id) ?? [] }));
  const agg = mealsWithItems
    .flatMap((m) => m.items)
    .reduce(
      (a, it) => ({
        kcal: a.kcal + it.calories_kcal,
        p: a.p + it.protein_g,
        f: a.f + it.fat_g,
        c: a.c + it.carbs_g,
        sodiumMg: a.sodiumMg + (it.sodium_mg ?? 0),
        fiber: a.fiber + (it.fiber_g ?? 0),
      }),
      { kcal: 0, p: 0, f: 0, c: 0, sodiumMg: 0, fiber: 0 },
    );
  // 表示は食塩相当量(g)。GHには sodium(mg)で保存。食物繊維はそのまま g。
  const pfc = {
    kcal: agg.kcal,
    p: agg.p,
    f: agg.f,
    c: agg.c,
    salt_g: Math.round(saltGFromSodiumMg(agg.sodiumMg) * 10) / 10,
    fiber_g: Math.round(agg.fiber * 10) / 10,
  };
  return c.json({
    date: d,
    provenance: 'd1_confirmed',
    meals: mealsWithItems,
    pfc,
    inProgress,
    body,
    sleep,
    daily,
  });
});

api.post('/workouts', async (c) => {
  const ctx = makeContext(c.env);
  const parsed = SaveWorkoutInputSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: 'invalid_input', issues: parsed.error.issues.slice(0, 5) }, 400);
  }
  const result = await saveWorkout(ctx, parsed.data);
  return c.json(result, 201);
});

api.get('/workouts/recent', async (c) => {
  const ctx = makeContext(c.env);
  const limit = clampQueryInt(c, 'limit', 30, 60);
  const sessions = await getRecentSessions(ctx.db, limit);
  return c.json({ sessions });
});

api.get('/workouts/:id', async (c) => {
  const ctx = makeContext(c.env);
  const rows = await getSessionDetail(ctx.db, c.req.param('id'));
  if (rows.length === 0) return c.json({ error: 'not found' }, 404);
  const first = rows[0]!;
  // セッションの部位内訳(シェアレポートの人体図用)。種目→部位リンクを一括ロードして集計。
  const links = await getExerciseMusclesForExercises(ctx.db, [
    ...new Set(rows.map((r) => r.exercise_id)),
  ]);
  const muscles = aggregateSessionMuscles(rows, links);
  // 平坦行を 種目×セット に再構成。
  const byEx = new Map<
    string,
    {
      exerciseId: string;
      name_en: string;
      name_ja: string | null;
      order: number;
      sets: Array<{
        setType: string;
        entryValue: number | null;
        entryUnit: string;
        reps: number | null;
        rpe: number | null;
      }>;
    }
  >();
  for (const r of rows) {
    let e = byEx.get(`${r.exercise_id}:${r.order_index}`);
    if (!e) {
      e = {
        exerciseId: r.exercise_id,
        name_en: r.name_en,
        name_ja: r.name_ja,
        order: r.order_index,
        sets: [],
      };
      byEx.set(`${r.exercise_id}:${r.order_index}`, e);
    }
    if (r.set_index != null) {
      e.sets.push({
        setType: r.set_type,
        entryValue: r.entry_value,
        entryUnit: r.entry_unit,
        reps: r.reps,
        rpe: r.rpe,
      });
    }
  }
  return c.json({
    session: {
      id: first.id,
      date: first.date,
      startedAt: first.started_at,
      title: first.title,
      bodyweightKg: first.bodyweight_kg,
      totalVolumeKg: first.total_volume_kg,
      estCalories: first.est_calories,
      note: first.note,
      noteAuthor: first.note_author,
    },
    exercises: [...byEx.values()].sort((a, b) => a.order - b.order),
    muscles,
  });
});

// ワークアウトのメモ(UI 由来=author 'user')。MCP の set_workout_note は author 'ai'。最大200文字。
api.patch('/workouts/:id/note', async (c) => {
  const ctx = makeContext(c.env);
  const body = (await c.req.json().catch(() => null)) as { note?: string } | null;
  const result = await setWorkoutNote(ctx, {
    sessionId: c.req.param('id'),
    note: body?.note ?? '',
    author: 'user',
  });
  return c.json(result);
});

api.delete('/workouts/:id', async (c) => {
  const ctx = makeContext(c.env);
  const result = await deleteWorkout(ctx, c.req.param('id'));
  return c.json(result);
});

api.get('/prs', async (c) => {
  const ctx = makeContext(c.env);
  const prs = await getRecentPrs(ctx.db, 20);
  return c.json({ prs });
});

api.get('/sync-status', async (c) => {
  const ctx = makeContext(c.env);
  const [runs, authError, pushQueue] = await Promise.all([
    getAllSyncRuns(ctx.db),
    getGhAuthError(ctx.tokens),
    getPushQueueStats(ctx.db),
  ]);
  // 最終同期からの経過分(全 data_type の last_synced_at の最大)。cron 凍結検知用(P1-3)。
  // cron が静かに止まると consecutive_failures は増えない(=既存の失敗検知では拾えない)ため鮮度で見る。
  const syncedAts = runs.map((r) => r.last_synced_at).filter((t): t is number => t != null);
  const staleMinutes = syncedAts.length
    ? Math.floor((Date.now() / 1000 - Math.max(...syncedAts)) / 60)
    : null;
  return c.json({
    authError,
    pushQueue, // { pending, failed, deadLetter } — app→GH push の滞留/恒久失敗
    staleMinutes, // 最終同期からの経過分(null=一度も同期していない)。UI が起床時間帯のみ警告する
    runs: runs.map((r) => ({
      data_type: r.data_type,
      last_synced_at: r.last_synced_at,
      last_status: r.last_status,
      last_error: r.last_error,
      consecutive_failures: r.consecutive_failures,
    })),
  });
});

// 手動同期(UI の pull-to-refresh)。cron(*/5)を待たずに GH→D1 取込 + push 再送を即時実行。
// 連打で GH API を叩きすぎないよう60秒に1回へ間引く(KV の expirationTtl 下限=60s)。間引き時は
// GH を叩かず synced:false を返す(UI は D1 の再取得だけ行う)。
const MANUAL_SYNC_KEY = 'manual-sync:recent';
api.post('/sync', async (c) => {
  if (await c.env.LOCK.get(MANUAL_SYNC_KEY)) return c.json({ synced: false, errors: [] });
  await c.env.LOCK.put(MANUAL_SYNC_KEY, '1', { expirationTtl: 60 });
  const { errors } = await runGhSync(makeContext(c.env), { days: 1, label: 'manual-sync' });
  return c.json({ synced: true, errors });
});

api.get('/meal-presets', async (c) => {
  const ctx = makeContext(c.env);
  const rows = await listMealPresets(ctx.db);
  // items_json は保存時の任意JSON。破損や型不一致に備えて safeParse(壊れていれば空配列で安全側)。
  const presets = rows.map((r) => {
    const parsed = MealItemInputSchema.array().safeParse(safeJson(r.items_json));
    return {
      id: r.id,
      name: r.name,
      defaultMealType: r.default_meal_type,
      useCount: r.use_count,
      items: parsed.success ? parsed.data : [],
    };
  });
  return c.json({ presets });
});

api.post('/meal-presets', async (c) => {
  const ctx = makeContext(c.env);
  const body = (await c.req.json()) as {
    name?: string;
    defaultMealType?: string;
    items?: MealItemInput[];
  };
  if (!body?.name || !Array.isArray(body.items) || body.items.length === 0) {
    return c.json({ error: 'name and items required' }, 400);
  }
  const result = await saveMealPreset(ctx, {
    name: body.name,
    defaultMealType: (body.defaultMealType ?? 'Anytime') as never,
    items: body.items,
  });
  return c.json(result, 201);
});

api.delete('/meal-presets/:id', async (c) => {
  const ctx = makeContext(c.env);
  await deleteMealPresetRow(ctx.db, c.req.param('id'));
  return c.json({ ok: true });
});

api.post('/meals', async (c) => {
  const ctx = makeContext(c.env);
  const parsed = LogMealInputSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: 'invalid_input', issues: parsed.error.issues.slice(0, 5) }, 400);
  }
  const result = await logMeal(ctx, parsed.data);
  return c.json(result, 201);
});

api.get('/meals/:id', async (c) => {
  const ctx = makeContext(c.env);
  const id = c.req.param('id');
  const meal = await getMealById(ctx.db, id);
  if (!meal) return c.json({ error: 'not found' }, 404);
  const items = await getMealItems(ctx.db, id);
  return c.json({ meal, items });
});

api.delete('/meals/:id', async (c) => {
  const ctx = makeContext(c.env);
  const result = await deleteMeal(ctx, c.req.param('id'));
  return c.json(result);
});

api.post('/body/weight', async (c) => {
  const ctx = makeContext(c.env);
  const body = (await c.req.json()) as LogWeightInput;
  if (typeof body?.entryValue !== 'number' || !body.entryUnit) {
    return c.json({ error: 'entryValue and entryUnit required' }, 400);
  }
  const result = await logWeight(ctx, body);
  return c.json(result, 201);
});

api.post('/body/blood-pressure', async (c) => {
  const ctx = makeContext(c.env);
  const parsed = LogBloodPressureInputSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: 'invalid_input', issues: parsed.error.issues.slice(0, 5) }, 400);
  }
  try {
    return c.json(await logBloodPressure(ctx, parsed.data), 201);
  } catch (e) {
    if (e instanceof DomainError)
      return c.json({ error: 'invalid_input', message: e.message }, 400);
    throw e;
  }
});

api.get('/smoking', async (c) => {
  const date = c.req.query('date') ?? todayJst();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return c.json({ error: 'invalid_date' }, 400);
  return c.json({ logs: await listSmoking(makeContext(c.env).db, date) });
});

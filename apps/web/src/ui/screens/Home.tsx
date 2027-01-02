import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  CloudOff,
  Dumbbell,
  Flame,
  Gauge,
  RefreshCw,
  Scale,
  Share2,
} from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { Card } from '../components/Card';
import { DateField } from '../components/DateField';
import { NutrientBars } from '../components/NutrientBars';
import { ErrorBox, Loading } from '../components/state';
import { WeekRecapImage } from '../components/WeekRecapImage';
import {
  api,
  type BodyReading,
  type NutritionTarget,
  type Readiness,
  type Today,
  type WeeklyReportSummary,
} from '../lib/api';
import {
  DOW_JA,
  formatDateForDisplay,
  jstDayOfWeek,
  jstHourNow,
  shiftDate,
  todayJst,
} from '../lib/datetime';
import { energyBalance } from '../lib/energy';
import { invalidateAfterFlush } from '../lib/invalidate';
import {
  clearFailed,
  countsByState,
  flushOutbox,
  retryFailed,
  subscribeOutbox,
} from '../lib/outbox';
import { round } from '../lib/units';

// 体重/体脂肪のデュアル軸トレンド。recharts を eager(Home初期)に入れないため lazy 読み込み。
const BodyTrendChart = lazy(() =>
  import('../components/BodyTrendChart').then((m) => ({ default: m.BodyTrendChart })),
);

/** ホーム = 今日のグランス + 日付ナビ(選択日に各グランスを整合)。詰め込みは排除。 */
export function HomeScreen({
  onOpenNutrition,
  onOpenTraining,
  onOpenRecovery,
  onResume,
  onOpenWeeklyReports,
  onOpenWeeklyReport,
}: {
  onOpenNutrition: (date: string) => void;
  onOpenTraining: () => void;
  onOpenRecovery: () => void;
  onResume: () => void;
  onOpenWeeklyReports: () => void;
  onOpenWeeklyReport: (weekStart: string) => void;
}) {
  const [date, setDate] = useState(todayJst());
  const [shareWeek, setShareWeek] = useState(false);
  const isToday = date === todayJst();
  const smoking = useQuery({
    queryKey: ['smoking', date],
    queryFn: () => api.smoking(date),
    refetchInterval: isToday ? 60000 : false,
  });
  const today = useQuery({ queryKey: ['today', date], queryFn: () => api.today(date) });
  const settings = useQuery({ queryKey: ['settings'], queryFn: api.getSettings });
  // TrainingGlance 用(トレーニング画面と queryKey 共有 → 二重取得回避)。
  const recent = useQuery({
    queryKey: ['recent-workouts', 10],
    queryFn: () => api.recentWorkouts(10),
    staleTime: 60_000,
  });
  const mv = useQuery({
    queryKey: ['muscle-volume', 7],
    queryFn: () => api.muscleVolume(7),
    staleTime: 60_000,
  });
  // 体組成ミニグラフ用(90日の体重トレンド)。からだ画面と queryKey 共有。
  const trends = useQuery({
    queryKey: ['trends', 90],
    queryFn: () => api.trends(90),
    staleTime: 60_000,
  });
  // コンディション信号(からだ画面と queryKey 共有)。選択日のコンディションを Home でも一目に。
  const readiness = useQuery({ queryKey: ['readiness', date], queryFn: () => api.readiness(date) });
  // 週次レポート(直近)。Home の導線で最新の overall+headline をミニカード表示。
  const weekly = useQuery({
    queryKey: ['weekly-reports'],
    queryFn: api.weeklyReports,
    staleTime: 60_000,
  });

  if (today.isLoading) return <Loading />;
  if (today.error) return <ErrorBox error={today.error} />;
  const t = today.data!;
  const target = settings.data?.nutritionTarget ?? null;
  const worked = (mv.data?.muscles ?? []).filter((m) => m.actual_sets > 0).length;
  const latestReport = weekly.data?.reports[0] ?? null;
  // 選択日のワークアウト(無ければ null)。各グランスは選択日に整合させる。
  const daySession = recent.data?.sessions?.find((s) => s.date === date) ?? null;
  // エネルギー収支(推定): 摂取 −(BMR+活動消費)。身体プロフィール未設定なら balance=null。
  const settingsRow = settings.data?.settings;
  const energy = energyBalance({
    weightKg: t.body.weightKg,
    heightCm: settingsRow?.height_cm ?? null,
    birthYear: settingsRow?.birth_year ?? null,
    sex: settingsRow?.sex ?? null,
    currentYear: Number(todayJst().slice(0, 4)),
    intakeKcal: Math.round(t.pfc.kcal),
    activeKcal: t.daily.find((d) => d.metric === 'active_energy_kcal')?.value ?? null,
  });

  return (
    <div className="mx-auto max-w-md space-y-4">
      <SyncHealthBanner />
      <OutboxBanner />
      <DateNav
        date={date}
        isToday={isToday}
        onPrev={() => setDate((d) => shiftDate(d, -1))}
        onNext={() => setDate((d) => shiftDate(d, 1))}
        onPick={(d) => setDate(d)}
      />

      <BodyStrip body={t.body} series={trends.data?.body ?? []} />

      <ConditionGlance
        readiness={readiness.data}
        sleep={t.sleep}
        daily={t.daily}
        onOpen={onOpenRecovery}
      />

      {t.inProgress && isToday && (
        <Card accent>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Dumbbell className="h-4 w-4 text-accent" strokeWidth={2.4} />
              <span className="text-sm font-semibold">
                記録中 · {t.inProgress.title ?? 'ワークアウト'}
              </span>
            </div>
            <button
              type="button"
              onClick={onResume}
              className="rounded-lg bg-accent px-3 py-1.5 text-xs font-bold text-card"
            >
              再開
            </button>
          </div>
        </Card>
      )}

      <NutritionGlance
        pfc={t.pfc}
        target={target}
        energy={energy}
        onOpen={() => onOpenNutrition(date)}
      />
      <TrainingGlance
        session={daySession}
        worked={worked}
        isToday={isToday}
        onOpen={onOpenTraining}
      />

      {smoking.isError ? (
        <Card title="喫煙">
          <p className="text-sm">記録を取得できませんでした</p>
          <button
            type="button"
            className="text-sm text-accent"
            onClick={() => void smoking.refetch()}
          >
            再読み込み
          </button>
        </Card>
      ) : smoking.data?.logs.length ? (
        <Card
          title="喫煙"
          right={<span className="text-sm font-semibold">{smoking.data.logs.length} 本</span>}
        >
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm tabular-nums text-faint">
            {smoking.data.logs.map(({ id, at }) => (
              <time key={id} dateTime={new Date(at * 1000).toISOString()}>
                {new Date(at * 1000).toLocaleTimeString('ja-JP', {
                  timeZone: 'Asia/Tokyo',
                  hour: '2-digit',
                  minute: '2-digit',
                  hourCycle: 'h23',
                })}
              </time>
            ))}
          </div>
        </Card>
      ) : null}
      {!weekly.isLoading && (
        <WeeklyReportEntry
          latest={latestReport}
          onOpenList={onOpenWeeklyReports}
          onOpenReport={onOpenWeeklyReport}
        />
      )}

      <button
        type="button"
        onClick={() => setShareWeek(true)}
        className="flex w-full items-center justify-center gap-2 rounded-2xl border border-line bg-card/60 py-3 text-sm font-semibold text-muted active:scale-[0.99]"
      >
        <Share2 className="h-4 w-4" strokeWidth={2.2} /> 今週のまとめを画像に
      </button>

      {shareWeek && <WeekRecapImage onClose={() => setShareWeek(false)} />}
    </div>
  );
}

/** 日付ナビ(±1日/今日)。Home の各グランスは選択日に整合する。 */
function DateNav({
  date,
  isToday,
  onPrev,
  onNext,
  onPick,
}: {
  date: string;
  isToday: boolean;
  onPrev: () => void;
  onNext: () => void;
  onPick: (date: string) => void;
}) {
  const wd = DOW_JA[jstDayOfWeek(date)];
  return (
    <div className="flex items-center justify-between">
      <button
        type="button"
        aria-label="前日"
        onClick={onPrev}
        className="flex h-9 w-9 items-center justify-center rounded-full text-muted active:bg-line/60"
      >
        <ChevronLeft className="h-5 w-5" strokeWidth={2.4} />
      </button>
      <DateField date={date} onPick={onPick} max={todayJst()} className="items-baseline gap-2">
        <span className="stat text-2xl">{isToday ? '今日' : formatDateForDisplay(date)}</span>
        <span className="text-sm font-semibold text-muted">({wd})</span>
      </DateField>
      <button
        type="button"
        aria-label="翌日"
        onClick={onNext}
        disabled={isToday}
        className="flex h-9 w-9 items-center justify-center rounded-full text-muted active:bg-line/60 disabled:opacity-25"
      >
        <ChevronRight className="h-5 w-5" strokeWidth={2.4} />
      </button>
    </div>
  );
}

/** グランス用カード: 見出し+右に[詳細›]、カード全体タップで詳細画面へ。 */
function GlanceCard({
  title,
  Icon,
  onOpen,
  children,
}: {
  title: string;
  Icon: typeof Flame;
  onOpen: () => void;
  children: React.ReactNode;
}) {
  return (
    <button type="button" onClick={onOpen} className="block w-full text-left">
      <Card
        title={title}
        right={
          <span className="flex items-center gap-1 text-faint">
            <Icon className="h-4 w-4" strokeWidth={2.2} />
            <ChevronRight className="h-4 w-4" strokeWidth={2.4} />
          </span>
        }
      >
        {children}
      </Card>
    </button>
  );
}

// ============ 体組成ストリップ(現在値 + 体重/体脂肪トレンド。タップ遷移なし=表示専用) ============
function BodyStrip({
  body,
  series,
}: {
  body: BodyReading;
  series: Array<{ date: string; weight_kg: number | null; body_fat_pct: number | null }>;
}) {
  const { weightKg, bodyFatPct, prevWeightKg, source } = body;
  const diff =
    weightKg != null && prevWeightKg != null
      ? Math.round((weightKg - prevWeightKg) * 10) / 10
      : null;
  const hasTrend =
    series.filter((s) => s.weight_kg != null).length >= 2 ||
    series.filter((s) => s.body_fat_pct != null).length >= 2;
  return (
    <Card>
      <div className="flex items-center">
        <Scale className="mr-3 h-5 w-5 text-faint" strokeWidth={2.2} />
        <div className="flex items-baseline gap-1">
          <span className="stat text-2xl leading-none">
            {weightKg != null ? round(weightKg, 1) : '—'}
          </span>
          <span className="text-xs text-muted">kg</span>
        </div>
        {diff != null && diff !== 0 && (
          <span
            className={`tnum ml-2 text-[11px] font-semibold ${diff < 0 ? 'text-carb' : 'text-accent-ink'}`}
          >
            {diff > 0 ? '+' : ''}
            {diff}
          </span>
        )}
        <div className="ml-auto flex items-baseline gap-1">
          <span className="stat text-xl leading-none" style={{ color: 'var(--color-fat)' }}>
            {bodyFatPct != null ? round(bodyFatPct, 1) : '—'}
          </span>
          <span className="text-xs text-muted">%</span>
        </div>
        {source && (
          <span className="ml-2 rounded-full bg-paper px-1.5 py-0.5 text-[9px] font-semibold text-faint">
            {source === 'google_health' ? 'GH' : '手入力'}
          </span>
        )}
      </div>
      {hasTrend && (
        <div className="mt-2.5 border-t border-line/50 pt-2.5">
          <Suspense fallback={<div className="h-36 animate-pulse rounded-lg bg-line/40" />}>
            <BodyTrendChart data={series} />
          </Suspense>
          <div className="mt-1 flex items-center justify-end gap-3 text-[10px] text-faint">
            <span className="flex items-center gap-1">
              <span className="h-0.5 w-3 rounded-full bg-ink opacity-60" />
              体重
            </span>
            <span className="flex items-center gap-1">
              <span
                className="h-0.5 w-3 rounded-full"
                style={{ backgroundColor: 'var(--color-fat)' }}
              />
              体脂肪
            </span>
          </div>
        </div>
      )}
    </Card>
  );
}

// ============ 栄養グランス(kcal + 残[対目標] + 収支[対消費] + PFC/塩 ミニバー) ============
function NutritionGlance({
  pfc,
  target,
  energy,
  onOpen,
}: {
  pfc: Today['pfc'];
  target: NutritionTarget | null;
  energy: { expenditure: number | null; balance: number | null };
  onOpen: () => void;
}) {
  const kcal = Math.round(pfc.kcal);
  const remain = target ? Math.round(target.target_kcal - kcal) : null;
  return (
    <GlanceCard title="栄養" Icon={Flame} onOpen={onOpen}>
      <div className="flex items-baseline justify-between">
        <div className="flex items-baseline gap-1">
          <span className="stat text-3xl leading-none">{kcal.toLocaleString()}</span>
          <span className="text-sm text-muted">kcal</span>
        </div>
        {target ? (
          <span
            className={`text-sm font-semibold ${remain != null && remain < 0 ? 'text-accent-ink' : 'text-muted'}`}
          >
            {remain != null && remain >= 0 ? `残り ${remain}` : `${Math.abs(remain ?? 0)} 超過`}
            <span className="ml-1 text-[10px] font-normal text-faint">対目標</span>
          </span>
        ) : (
          <span className="text-xs text-accent">目標未設定</span>
        )}
      </div>
      {/* 収支(対消費・推定)= 摂取 −(BMR+活動)。身体プロフィール設定時のみ。 */}
      {energy.balance != null && energy.expenditure != null && (
        <div className="mt-1 flex items-baseline gap-1.5 text-[11px] text-faint">
          <span
            className={`tnum font-semibold ${energy.balance <= 0 ? 'text-carb' : 'text-accent-ink'}`}
          >
            収支 {energy.balance <= 0 ? energy.balance : `+${energy.balance}`} kcal
          </span>
          <span>(消費 {energy.expenditure.toLocaleString()})</span>
        </div>
      )}
      <div className="mt-3">
        <NutrientBars
          values={{ p: pfc.p, f: pfc.f, c: pfc.c, salt_g: pfc.salt_g, fiber_g: pfc.fiber_g }}
          target={target}
        />
      </div>
    </GlanceCard>
  );
}

// ============ トレーニンググランス(選択日のWO + 7日刺激部位[当日のみ]) ============
function TrainingGlance({
  session,
  worked,
  isToday,
  onOpen,
}: {
  session: {
    title: string | null;
    exercises: number;
    sets: number;
    total_volume_kg: number;
  } | null;
  worked: number;
  isToday: boolean;
  onOpen: () => void;
}) {
  return (
    <GlanceCard title="トレーニング" Icon={Dumbbell} onOpen={onOpen}>
      <div className="flex items-end justify-between">
        <div className="min-w-0">
          {session ? (
            <>
              <div className="truncate text-sm font-semibold text-ink">
                {session.title || 'ワークアウト'}
              </div>
              <div className="mt-0.5 text-[11px] text-faint">
                {session.exercises}種目 {session.sets}set ·{' '}
                {Math.round(session.total_volume_kg).toLocaleString()}kg
              </div>
            </>
          ) : (
            <p className="text-sm text-faint">
              {isToday ? '今日はまだ記録なし' : 'この日はトレーニングなし'}
            </p>
          )}
        </div>
        {/* 刺激部位は直近7日の rolling 指標なので当日表示時のみ。 */}
        {isToday && (
          <div className="shrink-0 text-right">
            <span className="stat text-xl leading-none">{worked}</span>
            <span className="text-xs text-muted">/16</span>
            <div className="text-[10px] text-faint">7日 刺激部位</div>
          </div>
        )}
      </div>
    </GlanceCard>
  );
}

// ============ コンディション グランス(Readiness信号 主役 + 睡眠/HRV/RHR 従) ============
const SIGNAL_STYLE = {
  green: { color: '#2f9e6e', label: '良好' },
  yellow: { color: '#c98a2b', label: '注意' },
  red: { color: '#e0521f', label: '要注意' },
} as const;

function ConditionGlance({
  readiness,
  sleep,
  daily,
  onOpen,
}: {
  readiness: Readiness | undefined;
  sleep: Today['sleep'];
  daily: Today['daily'];
  onOpen: () => void;
}) {
  const metric = (m: string) => daily.find((d) => d.metric === m)?.value ?? null;
  const rhr = metric('resting_hr');
  const hrv = metric('hrv_rmssd');
  const sig = readiness?.overall.signal ? SIGNAL_STYLE[readiness.overall.signal] : null;
  const headline = sig?.label ?? (readiness ? '学習中' : '—');
  const summary = readiness?.overall.summary ?? (readiness ? '' : 'コンディションを読み込み中…');
  return (
    <GlanceCard title="コンディション" Icon={Gauge} onOpen={onOpen}>
      {/* 信号 + 一言(偽スコアは出さない。学習中・データ待ちは正直に) */}
      <div className="flex items-center gap-2.5">
        <span
          className="h-3 w-3 shrink-0 rounded-full"
          style={{ backgroundColor: sig?.color ?? '#b8ab97' }}
        />
        <div className="min-w-0">
          <div className="text-sm font-bold" style={{ color: sig?.color ?? 'var(--color-muted)' }}>
            {headline}
          </div>
          {summary && <div className="truncate text-[11px] leading-snug text-muted">{summary}</div>}
        </div>
      </div>
      {/* 従: 睡眠 + HRV/RHR の実測値 */}
      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted tnum">
        {sleep ? (
          <span>
            睡眠 {Math.floor(sleep.total_min / 60)}h{sleep.total_min % 60}m
            {sleep.efficiency != null && ` · 効率${sleep.efficiency}%`}
          </span>
        ) : (
          <span className="text-faint">睡眠データ待ち</span>
        )}
        {hrv != null && <span>HRV {round(hrv, 0)}</span>}
        {rhr != null && <span>RHR {round(rhr, 0)}</span>}
      </div>
    </GlanceCard>
  );
}

// ============ 週次レポート導線(直近があればミニカード、無ければ控えめリンク) ============
const wrColor = (s: number | null): string =>
  s == null
    ? '#9b9486'
    : s >= 85
      ? '#2f9e6e'
      : s >= 70
        ? '#4c9aa0'
        : s >= 50
          ? '#c98a2b'
          : '#e0521f';

function WeeklyReportEntry({
  latest,
  onOpenList,
  onOpenReport,
}: {
  latest: WeeklyReportSummary | null;
  onOpenList: () => void;
  onOpenReport: (weekStart: string) => void;
}) {
  if (!latest) {
    return (
      <button
        type="button"
        onClick={onOpenList}
        className="flex w-full items-center justify-center gap-2 rounded-2xl border border-line bg-card/60 py-3 text-sm font-semibold text-muted active:scale-[0.99]"
      >
        <CalendarDays className="h-4 w-4" strokeWidth={2.2} />{' '}
        週次レポート(AIが会話で作成・ここで閲覧)
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={() => onOpenReport(latest.week_start)}
      className="block w-full text-left"
    >
      <Card right={<ChevronRight className="h-4 w-4 text-faint" strokeWidth={2.4} />}>
        <div className="flex items-center gap-3">
          <div className="shrink-0 text-center">
            <div
              className="stat text-2xl leading-none"
              style={{ color: wrColor(latest.overall_score) }}
            >
              {latest.overall_score ?? '—'}
            </div>
            <div className="text-[10px] font-bold text-faint">週次レポート</div>
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[11px] font-semibold text-muted">
              {formatDateForDisplay(latest.week_start)}–{formatDateForDisplay(latest.week_end)}
            </div>
            <p className="line-clamp-2 text-sm font-medium leading-snug">{latest.headline}</p>
          </div>
        </div>
      </Card>
    </button>
  );
}

// ============ 同期ヘルス + オフライン未送信 バナー ============
function SyncHealthBanner() {
  const q = useQuery({ queryKey: ['sync-status'], queryFn: api.syncStatus, staleTime: 60_000 });
  if (!q.data) return null;
  const { authError, runs, pushQueue, staleMinutes } = q.data;
  const failing = runs.filter((r) => r.consecutive_failures > 0 && r.last_error);
  const dead = pushQueue?.deadLetter ?? 0;
  // cron 凍結検知: 最終同期から6時間超 かつ JST 起床時間帯(7-23時)のときだけ警告(夜間の静寂で誤発火させない, P1-3)。
  const hour = jstHourNow();
  const stale = staleMinutes != null && staleMinutes >= 360 && hour >= 7 && hour < 23;
  if (!authError && failing.length === 0 && dead === 0 && !stale) return null;
  const msg = authError
    ? 'GH 再認証が必要です。tools/oauth-bootstrap を再実行してください。'
    : dead > 0
      ? `GH への反映に${dead}件失敗(要対応)。権限/スコープを確認してください。`
      : failing.length > 0
        ? `GH 同期エラー: ${failing
            .slice(0, 2)
            .map((r) => r.data_type)
            .join(', ')}${failing.length > 2 ? ` 他${failing.length - 2}` : ''}`
        : `最終同期が約${Math.floor((staleMinutes ?? 0) / 60)}時間前 — cron 停止の可能性があります。`;
  return (
    <div className="flex items-start gap-2 rounded-xl border border-accent/40 bg-accent-soft px-3 py-2.5 text-sm text-accent-ink">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={2.4} />
      <div className="min-w-0">
        <div className="font-semibold">{msg}</div>
        {!authError && failing[0]?.last_error && (
          <div className="mt-0.5 truncate text-[11px] text-muted">{failing[0].last_error}</div>
        )}
      </div>
    </div>
  );
}

function useOutboxCounts(): { pending: number; failed: number } {
  const [c, setC] = useState({ pending: 0, failed: 0 });
  useEffect(() => {
    const refresh = () => countsByState().then(setC);
    refresh();
    return subscribeOutbox(refresh);
  }, []);
  return c;
}
function OutboxBanner() {
  const { pending, failed } = useOutboxCounts();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  if (pending === 0 && failed === 0) return null;
  const flushNow = async () => {
    setBusy(true);
    const r = await flushOutbox();
    setBusy(false);
    if (r.sent > 0) invalidateAfterFlush(qc);
  };
  const retryNow = async () => {
    setBusy(true);
    await retryFailed();
    const r = await flushOutbox();
    setBusy(false);
    if (r.sent > 0) invalidateAfterFlush(qc);
  };
  return (
    <div className="space-y-2">
      {pending > 0 && (
        <div className="flex items-center gap-2 rounded-xl border border-line bg-paper px-3 py-2.5 text-sm">
          <CloudOff className="h-4 w-4 shrink-0 text-muted" strokeWidth={2.2} />
          <div className="min-w-0 flex-1">
            <span className="font-semibold">未送信 {pending} 件</span>
            <span className="ml-1 text-muted">オンライン復帰時に自動送信</span>
          </div>
          <button
            type="button"
            onClick={flushNow}
            disabled={busy}
            className="flex shrink-0 items-center gap-1 rounded-lg bg-ink px-2.5 py-1.5 text-xs font-bold text-card disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} strokeWidth={2.4} />{' '}
            今すぐ送信
          </button>
        </div>
      )}
      {failed > 0 && (
        <div className="flex items-center gap-2 rounded-xl border border-accent/40 bg-accent-soft px-3 py-2.5 text-sm text-accent-ink">
          <AlertTriangle className="h-4 w-4 shrink-0" strokeWidth={2.4} />
          <div className="min-w-0 flex-1">
            <span className="font-semibold">{failed} 件を送信できませんでした</span>
            <span className="ml-1 text-muted">記録は端末に保持中</span>
          </div>
          <button
            type="button"
            onClick={retryNow}
            disabled={busy}
            className="shrink-0 rounded-lg bg-ink px-2.5 py-1.5 text-xs font-bold text-card disabled:opacity-50"
          >
            再送
          </button>
          <button
            type="button"
            onClick={() => clearFailed()}
            disabled={busy}
            className="shrink-0 rounded-lg border border-line px-2.5 py-1.5 text-xs font-semibold text-muted disabled:opacity-50"
          >
            削除
          </button>
        </div>
      )}
    </div>
  );
}

import { useQueryClient } from '@tanstack/react-query';
import {
  Dumbbell,
  HeartPulse,
  House,
  Plus,
  Scale,
  Settings,
  Stethoscope,
  Utensils,
} from 'lucide-react';
import { lazy, Suspense, useRef, useState } from 'react';
import {
  createBrowserRouter,
  Outlet,
  useBlocker,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router-dom';
import { BloodPressureLogSheet } from './components/BloodPressureLogSheet';
import { BrandLogo } from './components/BrandLogo';
import { Modal, Sheet } from './components/Overlay';
import { PullToRefresh } from './components/PullToRefresh';
import { Loading } from './components/state';
import { WeightLogSheet } from './components/WeightLogSheet';
import { api } from './lib/api';
import { todayJst } from './lib/datetime';
import { flushOutbox } from './lib/outbox';
import { HomeScreen } from './screens/Home';
import { MealScreen } from './screens/Meal';
import { MealCategoryDetail } from './screens/MealCategoryDetail';
import { NutritionScreen } from './screens/Nutrition';
import { SettingsScreen } from './screens/Settings';

// 重い可視化(recharts / react-body-highlighter)を含む画面は遅延ロードして初期バンドルを軽量化。
const TrainingScreen = lazy(() =>
  import('./screens/Training').then((m) => ({ default: m.TrainingScreen })),
);
const RecoveryScreen = lazy(() =>
  import('./screens/Recovery').then((m) => ({ default: m.RecoveryScreen })),
);
const RecordScreen = lazy(() =>
  import('./screens/Record').then((m) => ({ default: m.RecordScreen })),
);
const RoutinesListScreen = lazy(() =>
  import('./screens/Routines').then((m) => ({ default: m.RoutinesListScreen })),
);
const RoutineDetailScreen = lazy(() =>
  import('./screens/Routines').then((m) => ({ default: m.RoutineDetailScreen })),
);
const WorkoutDetail = lazy(() =>
  import('./screens/WorkoutDetail').then((m) => ({ default: m.WorkoutDetail })),
);
const WeeklyReportsScreen = lazy(() =>
  import('./screens/WeeklyReports').then((m) => ({ default: m.WeeklyReportsScreen })),
);
const WeeklyReportDetailScreen = lazy(() =>
  import('./screens/WeeklyReports').then((m) => ({ default: m.WeeklyReportDetailScreen })),
);

// ============ ルート定義(BrowserRouter / SPA fallback は wrangler assets で対応) ============
export const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: '/', element: <HomeRoute /> },
      { path: '/training', element: <TrainingRoute /> },
      { path: '/routines', element: <RoutinesRoute /> },
      { path: '/routines/:id', element: <RoutineDetailRoute /> },
      { path: '/weekly-reports', element: <WeeklyReportsRoute /> },
      { path: '/weekly-reports/:weekStart', element: <WeeklyReportDetailRoute /> },
      { path: '/body', element: <RecoveryRoute /> },
      { path: '/settings', element: <SettingsRoute /> },
      { path: '/nutrition', element: <NutritionRoute /> },
      { path: '/nutrition/:mealType', element: <MealCategoryRoute /> },
      { path: '/record', element: <RecordRoute /> },
      { path: '/record/:id', element: <RecordRoute /> },
      { path: '/workout/:id', element: <WorkoutDetailRoute /> },
      { path: '/meal', element: <MealRoute /> },
      { path: '/meal/:id', element: <MealRoute /> },
      { path: '*', element: <HomeRoute /> },
    ],
  },
]);

// ============ ルート単位のラッパ(既存 screen を薄く包み、router hooks を供給) ============
function HomeRoute() {
  const navigate = useNavigate();
  return (
    <HomeScreen
      onOpenNutrition={(d) => navigate(`/nutrition?d=${d}`)}
      onOpenTraining={() => navigate('/training')}
      onOpenRecovery={() => navigate('/body')}
      onResume={() => navigate('/record')}
      onOpenWeeklyReports={() => navigate('/weekly-reports')}
      onOpenWeeklyReport={(ws) => navigate(`/weekly-reports/${ws}`)}
    />
  );
}

function TrainingRoute() {
  const navigate = useNavigate();
  return (
    <TrainingScreen
      onOpenWorkout={(id) => navigate(`/workout/${id}`)}
      onOpenRoutines={() => navigate('/routines')}
    />
  );
}

function WorkoutDetailRoute() {
  const { id } = useParams();
  const navigate = useNavigate();
  return (
    <WorkoutDetail
      id={id ?? ''}
      onBack={() => navigate(-1)}
      onEdit={(wid) => navigate(`/record/${wid}`)}
    />
  );
}

function RoutinesRoute() {
  const navigate = useNavigate();
  return (
    <RoutinesListScreen onOpen={(id) => navigate(`/routines/${id}`)} onBack={() => navigate(-1)} />
  );
}

function RoutineDetailRoute() {
  const { id } = useParams();
  const navigate = useNavigate();
  return <RoutineDetailScreen id={id ?? ''} onBack={() => navigate(-1)} />;
}

function WeeklyReportsRoute() {
  const navigate = useNavigate();
  return (
    <WeeklyReportsScreen
      onOpen={(ws) => navigate(`/weekly-reports/${ws}`)}
      onBack={() => navigate(-1)}
    />
  );
}

function WeeklyReportDetailRoute() {
  const { weekStart } = useParams();
  const navigate = useNavigate();
  return <WeeklyReportDetailScreen weekStart={weekStart ?? ''} onBack={() => navigate(-1)} />;
}

function RecoveryRoute() {
  const [sp, setSp] = useSearchParams();
  const date = sp.get('d') ?? todayJst();
  return <RecoveryScreen date={date} onDateChange={(d) => setSp({ d }, { replace: true })} />;
}

function NutritionRoute() {
  const [sp, setSp] = useSearchParams();
  const navigate = useNavigate();
  const date = sp.get('d') ?? todayJst();
  return (
    <NutritionScreen
      date={date}
      onDateChange={(d) => setSp({ d }, { replace: true })}
      onRecordMeal={() => navigate('/meal')}
      onStartFromPreset={(id) => navigate(`/meal?preset=${id}`)}
      onOpenSettings={() => navigate('/settings')}
      onOpenCategory={(mealType, d) => navigate(`/nutrition/${mealType}?d=${d}`)}
    />
  );
}

function SettingsRoute() {
  const navigate = useNavigate();
  return <SettingsScreen onBack={() => navigate(-1)} />;
}

function MealCategoryRoute() {
  const { mealType } = useParams();
  const [sp] = useSearchParams();
  const navigate = useNavigate();
  const date = sp.get('d') ?? todayJst();
  return (
    <MealCategoryDetail
      mealType={mealType ?? 'Anytime'}
      date={date}
      onBack={() => navigate(-1)}
      onEditMeal={(id) => navigate(`/meal/${id}`)}
      onRecordMeal={() => navigate('/meal')}
    />
  );
}

/** 記録/食事の編集画面。未保存があるとき離脱を useBlocker で遮り破棄確認。保存後は navigate(-1) で元の画面へ。 */
function RecordRoute() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [dirty, setDirty] = useState(false);
  const saved = useRef(false);
  const blocker = useBlocker(() => dirty && !saved.current);
  return (
    <>
      <RecordScreen
        editWorkoutId={id ?? null}
        onDirty={setDirty}
        onSaved={() => {
          saved.current = true;
          navigate(-1);
        }}
      />
      {blocker.state === 'blocked' && (
        <DiscardGuard onDiscard={() => blocker.proceed()} onCancel={() => blocker.reset()} />
      )}
    </>
  );
}

function MealRoute() {
  const { id } = useParams();
  const [sp] = useSearchParams();
  const navigate = useNavigate();
  const [dirty, setDirty] = useState(false);
  const saved = useRef(false);
  const blocker = useBlocker(() => dirty && !saved.current);
  return (
    <>
      <MealScreen
        editMealId={id ?? null}
        initialPresetId={sp.get('preset')}
        onDirty={setDirty}
        onSaved={() => {
          saved.current = true;
          navigate(-1);
        }}
      />
      {blocker.state === 'blocked' && (
        <DiscardGuard onDiscard={() => blocker.proceed()} onCancel={() => blocker.reset()} />
      )}
    </>
  );
}

// ============ レイアウト(ヘッダ + Outlet + ボトムナビ + 記録チューザー) ============
function Layout() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [chooser, setChooser] = useState(false);
  const [sheet, setSheet] = useState<'weight' | 'bloodPressure' | null>(null);
  const qc = useQueryClient();
  const mainRef = useRef<HTMLElement>(null);
  // 編集中フォーム(記録/食事)では誤発火で入力を乱さないよう無効。
  const editing = pathname.startsWith('/record') || pathname.startsWith('/meal');
  // 下スワイプ: 未送信キューを送り → GH 手動同期(pull + push 再送) → 全クエリ再取得。
  const refreshAll = async () => {
    await flushOutbox().catch(() => undefined);
    await api.sync().catch(() => undefined); // 同期失敗でも D1 の再取得はする(エラーは同期バナーが出す)
    await qc.invalidateQueries();
  };
  const tab: Tab | null =
    pathname === '/'
      ? 'home'
      : pathname.startsWith('/training')
        ? 'training'
        : pathname.startsWith('/nutrition')
          ? 'nutrition'
          : pathname.startsWith('/body')
            ? 'body'
            : null;
  return (
    <div className="flex h-full flex-col">
      <Header onSettings={() => navigate('/settings')} />
      <main
        ref={mainRef}
        className="relative flex-1 overflow-y-auto overscroll-y-contain px-5 pb-28 pt-3"
      >
        <PullToRefresh scrollRef={mainRef} enabled={!editing} onRefresh={refreshAll}>
          <div key={pathname} className="rise">
            <Suspense fallback={<Loading />}>
              <Outlet />
            </Suspense>
          </div>
        </PullToRefresh>
      </main>
      {chooser && (
        <LogChooser
          onClose={() => setChooser(false)}
          onPick={(v) => {
            setChooser(false);
            if (v === 'weight' || v === 'bloodPressure') setSheet(v);
            else navigate(v === 'meal' ? '/meal' : '/record');
          }}
        />
      )}
      {sheet === 'weight' && <WeightLogSheet onClose={() => setSheet(null)} />}
      {sheet === 'bloodPressure' && <BloodPressureLogSheet onClose={() => setSheet(null)} />}
      <BottomNav
        tab={tab}
        onTab={(v) => navigate(v === 'home' ? '/' : `/${v}`)}
        onPlus={() => setChooser(true)}
      />
    </div>
  );
}

type Tab = 'home' | 'training' | 'nutrition' | 'body';

/** 未保存の記録から離脱しようとしたときの破棄確認(データ消失防止)。共通 Modal を使う。 */
function DiscardGuard({ onDiscard, onCancel }: { onDiscard: () => void; onCancel: () => void }) {
  return (
    <Modal onClose={onCancel}>
      <div className="text-center">
        <h2 className="font-display text-base font-bold">記録を破棄しますか?</h2>
        <p className="mt-1.5 text-sm text-muted">入力中の内容は保存されていません。</p>
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="flex-1 rounded-xl border border-line py-2.5 text-sm font-semibold text-muted"
          >
            続ける
          </button>
          <button
            type="button"
            onClick={onDiscard}
            className="flex-1 rounded-xl bg-accent py-2.5 text-sm font-bold text-card"
          >
            破棄する
          </button>
        </div>
      </div>
    </Modal>
  );
}

function Header({ onSettings }: { onSettings: () => void }) {
  return (
    <header className="safe-top sticky top-0 z-20 border-b border-line bg-paper/85 backdrop-blur-md">
      <div className="relative mx-auto flex max-w-md items-center justify-center gap-2 px-5 pb-3 pt-4">
        <BrandLogo />
        <button
          type="button"
          aria-label="設定"
          onClick={onSettings}
          className="absolute right-3 flex h-9 w-9 items-center justify-center rounded-full text-faint active:bg-line/60"
        >
          <Settings className="h-[18px] w-[18px]" strokeWidth={2.2} />
        </button>
      </div>
    </header>
  );
}

function BottomNav({
  tab,
  onTab,
  onPlus,
}: {
  tab: Tab | null;
  onTab: (v: Tab) => void;
  onPlus: () => void;
}) {
  return (
    <nav className="safe-bottom fixed inset-x-0 bottom-0 z-20 border-t border-line bg-card/95 backdrop-blur-md">
      <div className="mx-auto grid max-w-md grid-cols-5 items-stretch px-2">
        <NavTab Icon={House} label="ホーム" active={tab === 'home'} onClick={() => onTab('home')} />
        <NavTab
          Icon={Dumbbell}
          label="トレーニング"
          active={tab === 'training'}
          onClick={() => onTab('training')}
        />
        <div className="flex items-center justify-center">
          <button
            type="button"
            aria-label="記録する"
            onClick={onPlus}
            className="-mt-6 flex h-14 w-14 items-center justify-center rounded-2xl bg-accent text-card shadow-[0_8px_24px_-6px] shadow-accent/60 transition-transform active:scale-95"
          >
            <Plus strokeWidth={2.5} className="h-7 w-7" />
          </button>
        </div>
        <NavTab
          Icon={Utensils}
          label="食事"
          active={tab === 'nutrition'}
          onClick={() => onTab('nutrition')}
        />
        <NavTab
          Icon={HeartPulse}
          label="からだ"
          active={tab === 'body'}
          onClick={() => onTab('body')}
        />
      </div>
    </nav>
  );
}

function NavTab({
  Icon,
  label,
  active,
  onClick,
}: {
  Icon: typeof House;
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex flex-col items-center gap-1 py-2.5 text-[10px] font-semibold tracking-wide transition-colors ${
        active ? 'text-accent' : 'text-faint'
      }`}
    >
      <Icon strokeWidth={active ? 2.4 : 2} className="h-[22px] w-[22px]" />
      {label}
    </button>
  );
}

function LogChooser({
  onClose,
  onPick,
}: {
  onClose: () => void;
  onPick: (v: 'record' | 'meal' | 'weight' | 'bloodPressure') => void;
}) {
  return (
    <Sheet onClose={onClose}>
      <h2 className="mb-3 font-display text-lg font-bold tracking-tight">何を記録する?</h2>
      <div className="grid grid-cols-2 gap-3">
        <ChooserButton Icon={Dumbbell} label="ワークアウト" onClick={() => onPick('record')} />
        <ChooserButton Icon={Utensils} label="食事" onClick={() => onPick('meal')} />
        <ChooserButton Icon={Scale} label="体重" onClick={() => onPick('weight')} />
        <ChooserButton Icon={Stethoscope} label="血圧" onClick={() => onPick('bloodPressure')} />
      </div>
    </Sheet>
  );
}

function ChooserButton({
  Icon,
  label,
  onClick,
}: {
  Icon: typeof House;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex flex-col items-center gap-2 rounded-2xl border border-line bg-card py-5 font-semibold transition active:scale-[0.98]"
    >
      <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-accent-soft text-accent">
        <Icon className="h-6 w-6" strokeWidth={2.2} />
      </span>
      {label}
    </button>
  );
}

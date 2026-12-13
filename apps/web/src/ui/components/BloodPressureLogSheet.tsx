import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../lib/api';
import { invalidateBloodPressure } from '../lib/invalidate';
import { Sheet } from './Overlay';

const INPUT =
  'tnum w-full rounded-xl border border-line bg-paper px-3 py-2.5 text-sm font-semibold outline-none focus:border-accent focus:bg-card';

/** 血圧(+任意で脈拍)の記録 Sheet。中央+ボタンから開く。D1 のみ(GH API に血圧の型が無い)。 */
export function BloodPressureLogSheet({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [sys, setSys] = useState<number | null>(null);
  const [dia, setDia] = useState<number | null>(null);
  const [pulse, setPulse] = useState<number | null>(null);
  // 冪等キーはシートを開いた時点で1つ決め、保存の再試行でも使い回す(二重記録防止)。
  const [clientRequestId] = useState(() => crypto.randomUUID());
  const valid = sys != null && dia != null && sys > dia;
  const save = useMutation({
    mutationFn: () =>
      api.logBloodPressure({
        systolicMmhg: sys as number,
        diastolicMmhg: dia as number,
        pulseBpm: pulse ?? undefined,
        clientRequestId,
      }),
    onSuccess: () => {
      invalidateBloodPressure(qc);
      onClose();
    },
  });
  const field = (
    label: string,
    value: number | null,
    set: (v: number | null) => void,
    autoFocus = false,
  ) => (
    <label className="flex-1">
      <span className="mb-1 block text-[11px] font-semibold text-faint">{label}</span>
      <input
        type="number"
        inputMode="numeric"
        // biome-ignore lint/a11y/noAutofocus: シート展開直後の主入力にフォーカスは妥当
        autoFocus={autoFocus}
        value={value ?? ''}
        onChange={(e) => set(e.target.value === '' ? null : Number(e.target.value))}
        className={INPUT}
      />
    </label>
  );
  return (
    <Sheet onClose={onClose}>
      <div className="mb-3 font-display text-base font-bold">血圧を記録</div>
      <div className="flex gap-3">
        {field('上 (mmHg)', sys, setSys, true)}
        {field('下 (mmHg)', dia, setDia)}
        {field('脈拍 (bpm) 任意', pulse, setPulse)}
      </div>
      {save.error && (
        <p className="mt-2 text-[11px] text-accent">保存できませんでした。値を確認してください。</p>
      )}
      <button
        type="button"
        disabled={!valid || save.isPending}
        onClick={() => save.mutate()}
        className="mt-4 w-full rounded-xl bg-accent py-2.5 text-sm font-bold text-card disabled:opacity-40"
      >
        {save.isPending ? '保存中…' : '保存'}
      </button>
    </Sheet>
  );
}

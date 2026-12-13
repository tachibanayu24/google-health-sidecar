import { LogBloodPressureInputSchema } from '@ghs/core/domain/inputs';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { api } from '../lib/api';
import { invalidateBloodPressure } from '../lib/invalidate';
import { NumberField } from './NumberField';
import { Sheet } from './Overlay';

/** 血圧(+任意で脈拍)の記録 Sheet。中央+ボタンから開く。D1 のみ(GH API に血圧の型が無い)。 */
export function BloodPressureLogSheet({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [sys, setSys] = useState<number | null>(null);
  const [dia, setDia] = useState<number | null>(null);
  const [pulse, setPulse] = useState<number | null>(null);
  // 冪等キーは入力値ごとに1つ。同じ値の再試行では使い回し(二重記録防止)、値を直したら振り直す
  // (前回の保存がサーバでは成功していた場合に、直した値が冪等ヒットで捨てられないように)。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 値が変わったら振り直すのが目的
  const clientRequestId = useMemo(() => crypto.randomUUID(), [sys, dia, pulse]);
  // 検証は API/MCP と同じ契約(core の schema)。上下が揃うまではエラーを出さない。
  const parsed =
    sys != null && dia != null
      ? LogBloodPressureInputSchema.safeParse({
          systolicMmhg: sys,
          diastolicMmhg: dia,
          pulseBpm: pulse ?? undefined,
          clientRequestId,
        })
      : null;
  const save = useMutation({
    mutationFn: api.logBloodPressure,
    onSuccess: () => {
      invalidateBloodPressure(qc);
      onClose();
    },
  });
  const error =
    parsed && !parsed.success
      ? parsed.error.issues[0]?.message
      : save.error
        ? '保存できませんでした。'
        : null;
  return (
    <Sheet onClose={onClose}>
      <div className="mb-3 font-display text-base font-bold">血圧を記録</div>
      <div className="flex gap-3">
        <NumberField
          label="上 (mmHg)"
          value={sys}
          onChange={setSys}
          inputMode="numeric"
          autoFocus
        />
        <NumberField label="下 (mmHg)" value={dia} onChange={setDia} inputMode="numeric" />
        <NumberField
          label="脈拍 (bpm) 任意"
          value={pulse}
          onChange={setPulse}
          inputMode="numeric"
        />
      </div>
      {error && <p className="mt-2 text-[11px] font-semibold text-accent">{error}</p>}
      <button
        type="button"
        disabled={!parsed?.success || save.isPending}
        onClick={() => parsed?.success && save.mutate(parsed.data)}
        className="mt-4 w-full rounded-xl bg-accent py-2.5 text-sm font-bold text-card disabled:opacity-40"
      >
        {save.isPending ? '保存中…' : '保存'}
      </button>
    </Sheet>
  );
}

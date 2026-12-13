/** 記録シート共通の数値入力欄(ラベル + number input)。空欄は null。 */
export function NumberField({
  label,
  value,
  onChange,
  inputMode = 'decimal',
  autoFocus = false,
}: {
  label: string;
  value: number | null;
  onChange: (v: number | null) => void;
  inputMode?: 'decimal' | 'numeric';
  autoFocus?: boolean;
}) {
  return (
    <label className="flex-1">
      <span className="mb-1 block text-[11px] font-semibold text-faint">{label}</span>
      <input
        type="number"
        inputMode={inputMode}
        // biome-ignore lint/a11y/noAutofocus: シート展開直後の主入力にフォーカスは妥当
        autoFocus={autoFocus}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
        className="tnum w-full rounded-xl border border-line bg-paper px-3 py-2.5 text-sm font-semibold outline-none focus:border-accent focus:bg-card"
      />
    </label>
  );
}

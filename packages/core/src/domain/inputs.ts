import { z } from 'zod';
import { LoadMode, MealInputMethod, MealType, SetType, WeightUnit } from './enums';

/**
 * API/MCP の書込入力スキーマ(§9.8)。web routes と MCP の双方がここを唯一の契約として参照し、
 * service 層に渡す前に safeParse で弾く(不正入力は 500 ではなく 400)。z.infer は service の
 * 入力 interface と構造的に一致する(LogMealInput / SaveWorkoutInput)。
 */

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'date は YYYY-MM-DD')
  .optional();
// 上限は「秒」の妥当域(西暦5138年)。ミリ秒を渡す off-by-1000 を入口で弾く。
const epochSec = z
  .number()
  .int()
  .nonnegative()
  .max(99_999_999_999, 'Unix 秒で指定してください(ミリ秒ではない)');

/** 1食品の栄養入力(食事記録・プリセットで共通)。 */
export const MealItemInputSchema = z.object({
  foodName: z.string().min(1).max(120),
  quantity: z.number().positive().optional(),
  unit: z.string().max(20).optional(),
  caloriesKcal: z.number().min(0).max(20000),
  proteinG: z.number().min(0).max(2000).optional(),
  fatG: z.number().min(0).max(2000).optional(),
  carbsG: z.number().min(0).max(2000).optional(),
  fiberG: z.number().min(0).max(500).optional(),
  sugarG: z.number().min(0).max(2000).optional(),
  sodiumMg: z.number().min(0).max(100000).optional(),
});

export const LogMealInputSchema = z.object({
  date: isoDate,
  loggedAtSec: epochSec.optional(),
  mealType: MealType,
  note: z.string().max(500).optional(),
  inputMethod: MealInputMethod.optional(),
  presetId: z.string().min(1).optional(),
  clientRequestId: z.string().min(1).max(64).optional(),
  items: z.array(MealItemInputSchema).min(1, '食事には最低1品必要').max(50),
});
export type LogMealInputParsed = z.infer<typeof LogMealInputSchema>;

const SetInputSchema = z.object({
  setType: SetType.optional(),
  loadMode: LoadMode.optional(),
  entryValue: z.number().min(0).max(2000).nullable().optional(),
  entryUnit: WeightUnit.optional(),
  reps: z.number().int().min(0).max(1000).nullable().optional(),
  rpe: z.number().min(0).max(10).nullable().optional(),
  restSec: z.number().int().min(0).max(7200).nullable().optional(),
  performedAtSec: epochSec.nullable().optional(),
});

export const SaveWorkoutInputSchema = z.object({
  date: isoDate,
  title: z.string().max(120).optional(),
  startedAtSec: epochSec.optional(),
  endedAtSec: epochSec.optional(),
  bodyweightKg: z.number().positive().max(500).nullable().optional(),
  status: z.enum(['in_progress', 'completed']).optional(),
  clientRequestId: z.string().min(1).max(64).optional(),
  exercises: z
    .array(
      z.object({
        exerciseId: z.string().min(1),
        note: z.string().max(500).optional(),
        sets: z.array(SetInputSchema).max(50),
      }),
    )
    .min(1, 'ワークアウトには最低1種目必要')
    .max(40),
});
export type SaveWorkoutInputParsed = z.infer<typeof SaveWorkoutInputSchema>;

/** 血圧の手入力(mmHg / bpm)。DB の CHECK 制約と同じ範囲を入口で弾く。 */
const BloodPressureFields = z.object({
  systolicMmhg: z
    .number()
    .int('上は整数で入力してください')
    .min(50, '上は 50〜300 の範囲で入力してください')
    .max(300, '上は 50〜300 の範囲で入力してください')
    .describe('収縮期(上)mmHg'),
  diastolicMmhg: z
    .number()
    .int('下は整数で入力してください')
    .min(30, '下は 30〜200 の範囲で入力してください')
    .max(200, '下は 30〜200 の範囲で入力してください')
    .describe('拡張期(下)mmHg'),
  pulseBpm: z
    .number()
    .int('脈拍は整数で入力してください')
    .min(20, '脈拍は 20〜250 の範囲で入力してください')
    .max(250, '脈拍は 20〜250 の範囲で入力してください')
    .optional(),
  note: z.string().trim().max(200).optional(),
  date: isoDate.describe(
    '測定日(JST YYYY-MM-DD)。省略時は今日。過去日は timeJst か measuredAtSec が必須',
  ),
  timeJst: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'timeJst は HH:mm')
    .optional()
    .describe('測定時刻(JST HH:mm)。measuredAtSec とは併用不可'),
  measuredAtSec: epochSec.optional().describe('測定時刻の Unix 秒(ミリ秒ではない)'),
  clientRequestId: z.string().min(1).max(64).optional(),
});
/** MCP の inputSchema 用(refine 後は .shape が取れないため素の shape を公開)。 */
export const LogBloodPressureInputShape = BloodPressureFields.shape;
export const LogBloodPressureInputSchema = BloodPressureFields.refine(
  (v) => v.systolicMmhg > v.diastolicMmhg,
  { message: '上(収縮期)は下(拡張期)より大きい値にしてください', path: ['systolicMmhg'] },
);
export type LogBloodPressureInput = z.infer<typeof LogBloodPressureInputSchema>;

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app, { REGISTRARS } from './index';

/**
 * ツール登録の contract(回帰ガード)。buildServer を機能群の register 関数に分解した際の
 * 唯一のリスク=register の呼び忘れ/重複によるサイレントなツール集合変化を検出する。
 * 期待集合を変えるとき(ツール追加/削除)はここも更新する=意図的な変更だけが通る。
 */
const EXPECTED_TOOLS = [
  // read(20)
  'get_settings',
  'get_exercise_history',
  'get_muscle_volume',
  'get_muscle_calendar',
  'get_training_frequency',
  'get_recent_sessions',
  'get_recent_prs',
  'get_weekly_summary',
  'get_week_review_data',
  'get_weekly_report',
  'get_weekly_reports',
  'get_readiness',
  'get_nutrition_status',
  'get_nutrition_score',
  'get_plateau_indicators',
  'get_meal_recovery_correlation',
  'search_exercises',
  'autocomplete_foods',
  'get_smoking_daily',
  'get_day',
  // write(12)
  'log_meal',
  'log_workout',
  'log_weight',
  'log_blood_pressure',
  'set_nutrition_target',
  'get_meal_presets',
  'save_meal_preset',
  'log_preset',
  'delete_meal_preset',
  'log_meal_photo',
  'set_workout_note',
  'save_weekly_report',
  // destructive(1)
  'delete_recent_log',
  // routines(4)
  'get_routines',
  'get_routine',
  'save_routine',
  'delete_routine',
];

describe('MCP tool registration contract', () => {
  it('REGISTRARS は期待37ツールを過不足・重複なく登録する', () => {
    const names: string[] = [];
    // registerTool の name だけ記録するモック(コールバックは実行しない=DB/env 不要)。
    const mockServer = { registerTool: (name: string) => names.push(name) };
    const fakeEnv = {} as never;
    for (const register of REGISTRARS) {
      (register as (s: unknown, e: unknown) => void)(mockServer, fakeEnv);
    }
    expect(names.length).toBe(EXPECTED_TOOLS.length); // 重複・欠落なし(register 呼び忘れ検出)
    expect([...names].sort()).toEqual([...EXPECTED_TOOLS].sort());
  });
});

describe('/mcp の認証ガード', () => {
  const CIDRS = '160.79.104.0/21,153.61.208.0/20';
  const request = (
    env: Record<string, string>,
    { ip, secret = 'test-secret' }: { ip?: string; secret?: string },
  ) =>
    app.request(
      '/mcp',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'x-mcp-secret': secret,
          ...(ip ? { 'cf-connecting-ip': ip } : {}),
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-06-18',
            capabilities: {},
            clientInfo: { name: 'test', version: '0' },
          },
        }),
      },
      { MCP_SHARED_SECRET: 'test-secret', ...env },
    );
  const enforced = { ENFORCE_IP_ALLOWLIST: 'true', ANTHROPIC_OUTBOUND_CIDR: CIDRS };

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('強制時、許可範囲の IP は initialize に応答する', async () => {
    for (const ip of ['160.79.104.5', '153.61.216.5']) {
      const res = await request(enforced, { ip });
      expect(res.status, ip).toBe(200);
      expect(await res.text()).toContain('"serverInfo"');
    }
  });
  it('強制時、範囲外・IPv6・IP 不明は 403', async () => {
    for (const ip of ['8.8.8.8', '2607:6bc0::1', undefined]) {
      expect((await request(enforced, { ip })).status, ip).toBe(403);
    }
  });
  it('強制時、CIDR が未設定・空・書式不正なら 403', async () => {
    const { ANTHROPIC_OUTBOUND_CIDR: _, ...unset } = enforced;
    for (const env of [
      unset,
      { ...enforced, ANTHROPIC_OUTBOUND_CIDR: '' },
      { ...enforced, ANTHROPIC_OUTBOUND_CIDR: '160.79.104.0/' },
    ]) {
      expect((await request(env, { ip: '160.79.104.5' })).status).toBe(403);
    }
  });
  it('強制しないときは、範囲外を記録して通す', async () => {
    const res = await request({ ANTHROPIC_OUTBOUND_CIDR: CIDRS }, { ip: '8.8.8.8' });
    expect(res.status).toBe(200);
    expect(console.warn).toHaveBeenCalledOnce();
  });
  it('シークレットが違えば、許可範囲の IP でも 401', async () => {
    const res = await request(enforced, { ip: '160.79.104.5', secret: 'wrong' });
    expect(res.status).toBe(401);
  });
});

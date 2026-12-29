import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProviderAuthError } from '../util/errors';
import { refreshAccessToken } from './googleOAuth';

const client = { clientId: 'id', clientSecret: 'secret' };

function stubResponse(body: string, status = 200) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(body, { status })),
  );
}

async function refreshError(): Promise<Error> {
  try {
    await refreshAccessToken(client, 'refresh');
  } catch (e) {
    return e as Error;
  }
  throw new Error('例外が発生しなかった');
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Google のトークン応答のエラー', () => {
  it('形が想定外のとき、応答の値を含めず、不正な項目名を示す', async () => {
    stubResponse(JSON.stringify({ access_token: 'LEAKED', refresh_token: 'LEAKED' }));
    const e = await refreshError();
    expect(e).toBeInstanceOf(ProviderAuthError);
    expect(e.message).not.toContain('LEAKED');
    expect(e.message).toContain('expires_in');
  });
  it('JSON でないとき、応答の本文を含めない', async () => {
    stubResponse('LEAKED');
    const e = await refreshError();
    expect(e).toBeInstanceOf(ProviderAuthError);
    expect(e.message).not.toContain('LEAKED');
  });
  it('失敗の応答は、ステータスとエラーコードだけを示す', async () => {
    stubResponse(JSON.stringify({ error: 'invalid_grant', error_description: 'LEAKED' }), 400);
    const e = await refreshError();
    expect(e).toBeInstanceOf(ProviderAuthError);
    expect(e.message).toContain('400');
    expect(e.message).toContain('invalid_grant'); // tokenStore が再認証の要否を判定する
    expect(e.message).not.toContain('LEAKED');
  });
  it('失敗の応答のエラーコードが想定外の形なら含めない', async () => {
    for (const body of ['LEAKED', 'null', JSON.stringify({ error: 'LEAKED 1' })]) {
      stubResponse(body, 502);
      const e = await refreshError();
      expect(e).toBeInstanceOf(ProviderAuthError);
      expect(e.message).toContain('502');
      expect(e.message).not.toContain('LEAKED');
    }
  });
});

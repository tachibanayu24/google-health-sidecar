import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { Env, HonoEnv } from '../env';
import { requireAuth } from './gate';
import { auth } from './routes';
import { issueSession } from './session';

const KEY = 'test-signing-key-test-signing-key';
const app = new Hono<HonoEnv>();
app.route('/auth', auth);
app.use('/api/*', requireAuth);
app.get('/api/me', (c) => c.json(c.get('user')));

async function me(env: Partial<Env>, email = 'you@example.com') {
  const token = await issueSession({ sub: '1', email }, KEY);
  return app.request(
    'https://app.example.com/api/me',
    { headers: { Cookie: `ghs_session=${token}` } },
    { SESSION_SIGNING_KEY: KEY, ...env },
  );
}

describe('requireAuth', () => {
  it('ALLOWED_EMAIL と一致するセッションだけを通す', async () => {
    expect((await me({ ALLOWED_EMAIL: 'you@example.com' })).status).toBe(200);
    expect((await me({ ALLOWED_EMAIL: 'you@example.com' }, 'other@example.com')).status).toBe(403);
  });

  it('ALLOWED_EMAIL が未設定なら全員拒否する', async () => {
    expect((await me({})).status).toBe(401);
    expect((await me({}, '')).status).toBe(401);
  });
});

describe('/auth/login', () => {
  const redirectUri = async (env: Partial<Env>) => {
    const res = await app.request('http://localhost:5173/auth/login', {}, {
      GOOGLE_CLIENT_ID: 'client',
      ...env,
    } as Env);
    return new URL(res.headers.get('Location') ?? '').searchParams.get('redirect_uri');
  };

  it('redirect_uri は PUBLIC_ORIGIN を優先し、未設定ならリクエストのオリジンを使う', async () => {
    expect(await redirectUri({ PUBLIC_ORIGIN: 'https://app.example.com' })).toBe(
      'https://app.example.com/auth/callback',
    );
    expect(await redirectUri({})).toBe('http://localhost:5173/auth/callback');
  });
});

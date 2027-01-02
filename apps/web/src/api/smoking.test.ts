import { expect, it } from 'vitest';
import type { Env } from '../env';
import worker from '../index';

const token = 'a'.repeat(48);
const request = (path: string, method: string, auth: string, enabled = true) =>
  worker.fetch(
    new Request(`https://example.test/api/${path}`, {
      method,
      headers: { Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' },
      body: method === 'POST' ? '[]' : undefined,
    }),
    { SMOKING_WRITE_TOKEN: enabled ? token : undefined } as Env,
    {} as ExecutionContext,
  );
it('喫煙専用の認証では参照や他の書き込みができません', async () => {
  expect((await request('smoking/sync', 'POST', token, false)).status).toBe(503);
  expect((await request('smoking/sync', 'POST', 'invalid')).status).toBe(401);
  expect((await request('smoking/sync', 'POST', token)).status).toBe(400);
  expect((await request('smoking', 'GET', token)).status).toBe(401);
  expect((await request('body/blood-pressure', 'POST', token)).status).toBe(401);
});

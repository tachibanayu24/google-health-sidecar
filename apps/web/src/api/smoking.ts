import { makeContext } from '@ghs/core';
import { saveSmoking, smokingBatch } from '@ghs/core/services/smoking';
import { Hono } from 'hono';
import { bearerAuth } from 'hono/bearer-auth';
import { bodyLimit } from 'hono/body-limit';
import type { HonoEnv } from '../env';

export const smoking = new Hono<HonoEnv>();
smoking.post(
  '/sync',
  async (c, next) => {
    const token = c.env.SMOKING_WRITE_TOKEN;
    if (!token || token.length < 32) return c.json({ error: 'disabled' }, 503);
    return bearerAuth<HonoEnv>({ token })(c, next);
  },
  bodyLimit({ maxSize: 16384 }),
  async (c) => {
    const parsed = smokingBatch.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_batch' }, 400);
    await saveSmoking(makeContext(c.env).db, parsed.data);
    return c.json({ accepted: parsed.data.length });
  },
);

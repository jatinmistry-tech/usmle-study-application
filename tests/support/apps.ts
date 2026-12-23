// Explicit dependency injection for legacy study-service tests. Security tests use production authentication.
import type { RequestHandler } from 'express';
import { createApp as api } from '../../apps/api/src/app.js';
import { createApp as bff } from '../../apps/bff/src/app.js';
import { HttpError } from '../../apps/api/src/errors.js';
export function createApp(...args: Parameters<typeof api>) {
  const [store, key, options = {}] = args;
  const authentication: RequestHandler = async (req, _res, next) => {
    const id = req.header('authorization')?.replace(/^Bearer /, '');
    if (!id || !/^[a-f\d-]{36}$/i.test(id)) throw new HttpError(401, 'Authentication required');
    if (options.prisma) await options.prisma.user.upsert({ where: { id }, create: { id, name: 'Test student', email: `${id}@test.invalid` }, update: {} });
    req.applicationUser = { id, name: 'Test student', email: `${id}@test.invalid`, role: 'STUDENT', isActive: true };
    next();
  };
  return api(store, key, { ...options, authentication });
}
export function createBff(options: Parameters<typeof bff>[0]) {
  return bff({ ...options, verifyToken: async token => {
    if (!/^[a-f\d-]{36}$/i.test(token)) throw new Error('Invalid fixture');
    return { sub: token };
  } });
}

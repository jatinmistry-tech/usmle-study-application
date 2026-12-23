import { timingSafeEqual } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import { HttpError } from './errors.js';
import { tokenVerifier, type VerifyToken, type AuthConfig } from '@usmle/shared/auth';
import type { PrismaClient, UserRole } from './generated/prisma/client.js';
import { createHash } from 'node:crypto';
export function secretMatches(supplied: string, expected: string): boolean {
  return Buffer.byteLength(supplied) === Buffer.byteLength(expected) && timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
}
export function requireAdmin(key: string): RequestHandler {
  return (req, _res, next) => {
    if (!req.header('x-admin-key')) { requireRole('ADMIN')(req, _res, next); return; }
    if (!key || !secretMatches(req.header('x-admin-key') ?? '', key)) throw new HttpError(403, 'Admin key required', 'FORBIDDEN');
    next();
  };
}
export interface ApplicationUser { id: string; name: string; email: string; role: UserRole; isActive: boolean }
declare module 'express-serve-static-core' { interface Request { applicationUser?: ApplicationUser } }
export function userId(req: Request): string {
  if (!req.applicationUser) throw new HttpError(401, 'Authentication required', 'UNAUTHORIZED');
  return req.applicationUser.id;
}
export function requireRole(...roles: UserRole[]): RequestHandler {
  return (req, _res, next) => {
    userId(req);
    if (!req.applicationUser!.isActive || !roles.includes(req.applicationUser!.role)) throw new HttpError(403, 'Access denied', 'FORBIDDEN');
    next();
  };
}
export function authenticate(prisma?: PrismaClient, config?: AuthConfig, verify: VerifyToken = tokenVerifier(config)): RequestHandler {
  return async (req, _res, next) => {
    const match = /^Bearer ([^\s]+)$/i.exec(req.header('authorization') ?? '');
    if (!match) throw new HttpError(401, 'Authentication required', 'UNAUTHORIZED');
    let claims;
    try { claims = await verify(match[1]!); } catch { throw new HttpError(401, 'Invalid or expired access token', 'UNAUTHORIZED'); }
    if (!claims.sub || claims.sub.length > 255) throw new HttpError(401, 'Invalid access token', 'UNAUTHORIZED');
    if (!prisma) throw new HttpError(503, 'User database is required');
    let user = await prisma.user.findUnique({ where: { authProviderId: claims.sub } });
    if (!user) {
      // Only signed, namespaced claims populated by a trusted Auth0 Action are accepted.
      const email = claims['https://stepwise.study/email'];
      const verified = claims['https://stepwise.study/email_verified'] === true;
      const safeEmail = verified && typeof email === 'string' && email.length <= 320 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email.toLowerCase() : null;
      const fallback = `auth0-${createHash('sha256').update(claims.sub).digest('hex')}@identity.invalid`;
      // Never link by email, including verified email. A collision requires a restricted manual review.
      if (safeEmail && await prisma.user.findUnique({ where: { email: safeEmail } })) throw new HttpError(409, 'An account with this email exists. Contact support to link your account.');
      try {
        user = await prisma.user.create({ data: { authProviderId: claims.sub, name: 'Student', email: safeEmail ?? fallback, role: 'STUDENT', isActive: true } });
      } catch (error) {
        if ((error as { code?: string }).code !== 'P2002') throw error;
        user = await prisma.user.findUnique({ where: { authProviderId: claims.sub } });
        if (!user) throw new HttpError(409, 'Account provisioning conflict. Contact support.');
      }
    }
    if (!user.isActive) throw new HttpError(403, 'Account is inactive', 'FORBIDDEN');
    req.applicationUser = { id: user.id, name: user.name, email: user.email, role: user.role, isActive: user.isActive };
    next();
  };
}

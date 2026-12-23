import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey, type JWTPayload } from 'jose';
export interface AuthConfig { issuer: string; audience: string }
export type VerifyToken = (token: string) => Promise<JWTPayload>;
export function authConfig(env: Record<string, string | undefined>): AuthConfig | undefined {
  const issuer = env.AUTH0_ISSUER_BASE_URL;
  const audience = env.AUTH0_AUDIENCE;
  if (!issuer && !audience && env.NODE_ENV !== 'production') return undefined;
  if (!issuer || !audience) throw new Error('Set AUTH0_ISSUER_BASE_URL and AUTH0_AUDIENCE');
  const url = new URL(issuer);
  if (url.protocol !== 'https:' || url.origin + '/' !== issuer) throw new Error('Auth0 issuer must be an HTTPS origin with a trailing slash');
  return { issuer, audience };
}
export function tokenVerifier(config?: AuthConfig, key?: JWTVerifyGetKey): VerifyToken {
  if (!config) return async () => { throw new Error('Authentication is not configured'); };
  const jwks = key ?? createRemoteJWKSet(new URL('.well-known/jwks.json', config.issuer), { timeoutDuration: 5000 });
  return async token => {
    const { payload } = await jwtVerify(token, jwks, { issuer: config.issuer, audience: config.audience, algorithms: ['RS256'], requiredClaims: ['sub', 'exp', 'iat'] });
    if (!payload.sub || payload.sub.length > 255) throw new Error('Invalid subject');
    return payload;
  };
}

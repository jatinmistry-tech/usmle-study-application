import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import request from 'supertest';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { tokenVerifier } from '@usmle/shared/auth';
import { authenticate } from '../src/auth.js';
import { createApp } from '../src/app.js';
import { createApp as createBff } from '../../bff/src/app.js';
import { PrismaStore } from '../src/store.js';
import { createPrismaClient } from '../src/prisma.js';
import { questions } from '../src/questions.js';
const config = { issuer: 'https://test.auth0.com/', audience: 'https://study.test/api' };
const keys = await generateKeyPair('RS256');
const jwk = await exportJWK(keys.publicKey);
const verify = tokenVerifier(config, createLocalJWKSet({ keys: [{ ...jwk, kid: 'test-key', alg: 'RS256', use: 'sig' }] }));
function token(sub: string, claims = {}, issuer = config.issuer, audience = config.audience, expiry = '5m') {
  return new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'test-key' }).setSubject(sub).setIssuer(issuer).setAudience(audience).setIssuedAt().setExpirationTime(expiry).sign(keys.privateKey);
}
let db: PGlite;
let socket: PGLiteSocketServer;
let prisma: ReturnType<typeof createPrismaClient>;
let app: ReturnType<typeof createApp>;
const first = questions[0]!;
describe('Auth0 identity and private study records', () => {
  beforeAll(async () => {
    db = await PGlite.create();
    socket = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 0 }); await socket.start();
    const url = `postgresql://postgres:postgres@${socket.getServerConn()}/postgres?sslmode=disable`;
    await promisify(execFile)(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('../prisma/cli.ts', import.meta.url)), 'migrate', 'deploy'], {
      cwd: fileURLToPath(new URL('..', import.meta.url)), env: { ...process.env, DIRECT_URL: url }, timeout: 30000,
    });
    prisma = createPrismaClient(url, 1);
    await prisma.subject.create({ data: { id: first.subjectId!, name: 'Test subject' } });
    await prisma.topic.create({ data: { id: first.topicId!, subjectId: first.subjectId!, name: 'Test topic' } });
    await prisma.question.create({ data: { id: first.id, topicId: first.topicId!, questionText: first.prompt, explanation: first.explanation,
      options: { create: first.options.map(o => ({ id: o.id, optionText: o.text, isCorrect: o.id === first.correctOptionId })) } } });
    app = createApp(new PrismaStore(prisma), 'service-key', { prisma, authentication: authenticate(prisma, config, verify) });
  }, 30000);
  afterAll(async () => { await prisma?.$disconnect(); await socket?.stop(); await db?.close(); });
  const api = (jwt?: string) => ({ 'x-api-key': 'service-key', ...(jwt ? { Authorization: `Bearer ${jwt}` } : {}) });
  it('fails closed with missing configuration and rejects missing, malformed, expired, wrong-issuer/audience and forged tokens', async () => {
    for (const jwt of [undefined, 'garbage', await token('auth0|bad', {}, config.issuer, config.audience, '-1s'), await token('auth0|bad', {}, 'https://evil.test/'), await token('auth0|bad', {}, config.issuer, 'another-api')]) {
      await request(app).get('/api/me').set(api(jwt)).expect(401);
    }
    const valid = await token('auth0|bad');
    const parts = valid.split('.'); parts[2] = 'a'.repeat(parts[2]!.length);
    await request(app).get('/api/me').set(api(parts.join('.'))).expect(401);
    await expect(tokenVerifier()(valid)).rejects.toThrow();
  });
  it('provisions a student, returns a safe profile, and ignores forged identity and role headers/metadata', async () => {
    const jwt = await token('auth0|student', { role: 'ADMIN', userId: randomUUID(), email: 'untrusted@example.com', email_verified: true });
    const result = await request(app).get('/api/me').set(api(jwt)).set('x-session-id', randomUUID()).set('x-user-id', randomUUID()).set('x-role', 'ADMIN').expect(200);
    expect(result.body).toMatchObject({ name: 'Student', role: 'STUDENT', isActive: true });
    expect(result.body.email).toMatch(/@identity.invalid$/);
    expect(result.body).not.toHaveProperty('authProviderId');
    await request(app).post('/api/subjects').set(api(jwt)).send({ name: 'Forbidden' }).expect(403);
    await prisma.user.update({ where: { id: result.body.id }, data: { isActive: false } });
    await request(app).get('/api/me').set(api(jwt)).expect(403);
  });
  it('only accepts verified namespaced email and never links an existing email automatically', async () => {
    const email = 'verified@example.test';
    const jwt = await token('auth0|verified', { 'https://stepwise.study/email': email, 'https://stepwise.study/email_verified': true });
    expect((await request(app).get('/api/me').set(api(jwt)).expect(200)).body.email).toBe(email);
    const other = await token('auth0|collision', { 'https://stepwise.study/email': email, 'https://stepwise.study/email_verified': true });
    await request(app).get('/api/me').set(api(other)).expect(409);
    expect(await prisma.user.findUnique({ where: { authProviderId: 'auth0|collision' } })).toBeNull();
  });
  it('isolates bookmarks, attempt detail, explanations, statistics and progress using internal UUIDs', async () => {
    const a = await token('auth0|a'); const b = await token('auth0|b');
    const owner = (await request(app).get('/api/me').set(api(a)).expect(200)).body.id;
    const bookmark = (await request(app).post('/api/bookmarks').set(api(a)).send({ questionId: first.id }).expect(201)).body;
    const attempt = (await request(app).post('/api/answers').set(api(a)).send({ questionId: first.id, optionId: first.correctOptionId }).expect(200)).body;
    const attacker = { ...api(b), 'x-session-id': owner, 'x-user-id': owner, 'x-role': 'ADMIN' };
    expect((await request(app).get('/api/bookmarks').set(attacker).expect(200)).body.data).toEqual([]);
    expect((await request(app).get('/api/attempts').set(attacker).expect(200)).body.data).toEqual([]);
    expect((await request(app).get('/api/progress').set(attacker).expect(200)).body.answered).toBe(0);
    expect((await request(app).get('/api/statistics').set(attacker).expect(200)).body.totalAttempts).toBe(0);
    await request(app).delete(`/api/bookmarks/${bookmark.id}`).set(attacker).expect(404);
    for (const suffix of ['', '/explanation']) await request(app).get(`/api/attempts/${attempt.attemptId}${suffix}`).set(attacker).expect(404);
    expect((await request(app).get('/api/progress').set(api(a)).expect(200)).body.answered).toBe(1);
    await request(app).get('/api/subjects').set(api()).expect(200);
    await request(app).get('/api/questions').set(api()).expect(200);
  });
  it('takes role changes from the database and allows only ADMIN on existing content writes', async () => {
    const jwt = await token('auth0|editor', { role: 'ADMIN' });
    const user = (await request(app).get('/api/me').set(api(jwt)).expect(200)).body;
    await prisma.user.update({ where: { id: user.id }, data: { role: 'CONTENT_EDITOR' } });
    await request(app).post('/api/subjects').set(api(jwt)).send({ name: 'Denied editor write' }).expect(403);
    await prisma.user.update({ where: { id: user.id }, data: { role: 'ADMIN' } });
    await request(app).post('/api/subjects').set(api(jwt)).send({ name: 'Approved admin write' }).expect(201);
  });
  it('validates at the BFF, forwards only the bearer credential and service key, and restricts CORS', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}'));
    const bff = createBff({ webOrigin: 'https://web.test', apiKey: 'service-key', verifyToken: verify, fetcher });
    await request(bff).get('/bff/me').expect(401);
    await request(bff).get('/bff/me').set('Authorization', 'Bearer bogus').expect(401);
    await request(bff).get('/bff/me').set('Authorization', `Bearer ${await token('auth0|a', {}, config.issuer, config.audience, '-1s')}`).expect(401);
    expect(fetcher).not.toHaveBeenCalled();
    const jwt = await token('auth0|a');
    await request(bff).get('/bff/me').set('Authorization', `Bearer ${jwt}`).set('x-session-id', randomUUID()).set('x-role', 'ADMIN').expect(200);
    const headers = fetcher.mock.calls[0]![1]!.headers;
    expect(headers).toMatchObject({ Authorization: `Bearer ${jwt}`, 'x-api-key': 'service-key' });
    expect(headers).not.toHaveProperty('x-session-id'); expect(headers).not.toHaveProperty('x-role');
    await request(bff).get('/bff/me').set('Origin', 'https://evil.test').expect(403);
    const preflight = await request(bff).options('/bff/me').set('Origin', 'https://web.test').set('Access-Control-Request-Method', 'GET').set('Access-Control-Request-Headers', 'authorization').expect(204);
    expect(preflight.headers['access-control-allow-headers']).toContain('Authorization');
  });
});

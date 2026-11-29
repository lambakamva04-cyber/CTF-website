// Request bodies, origin checks, error shapes and security headers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HttpError, checkOrigin, errorResponse, json, readJson } from '../src/http.js';
import { securityHeaders, withSecurityHeaders } from '../src/security.js';
import { newRef } from '../src/bookings.js';
import worker from '../src/index.js';

const post = (body, headers = { 'content-type': 'application/json' }) => new Request('https://omg.example/api/x', { method: 'POST', body, headers });
const status = async (promise) => { try { await promise; return 0; } catch (e) { return e.status; } };

test('readJson accepts a JSON object and nothing else', async () => {
  assert.deepEqual(await readJson(post('{"a":1}')), { a: 1 });
  assert.equal(await status(readJson(post('[1,2]'))), 400);
  assert.equal(await status(readJson(post('null'))), 400);
  assert.equal(await status(readJson(post('"text"'))), 400);
  assert.equal(await status(readJson(post('{bad json'))), 400);
  assert.equal(await status(readJson(post('{"a":1}', { 'content-type': 'text/plain' }))), 415);
  assert.equal(await status(readJson(post('a=1', { 'content-type': 'application/x-www-form-urlencoded' }))), 415);
  assert.equal(await status(readJson(post(JSON.stringify({ a: 'x'.repeat(9000) })))), 413);
});

test('readJson: optional bodies, prototype keys, invalid UTF-8', async () => {
  assert.deepEqual(await readJson(new Request('https://omg.example/', { method: 'POST' }), { optional: true }), {});
  const proto = await readJson(post('{"__proto__":{"admin":true}}'));
  assert.equal({}.admin, undefined);
  assert.equal(Object.getPrototypeOf(proto), Object.prototype);
  const badUtf8 = new Request('https://omg.example/', { method: 'POST', body: new Uint8Array([0x7b, 0xff, 0x7d]), headers: { 'content-type': 'application/json' } });
  assert.equal(await status(readJson(badUtf8)), 400);
});

test('state-changing requests must come from the site itself', () => {
  const url = new URL('https://omg.example/api/bookings');
  const req = (origin) => new Request(url, { method: 'POST', headers: origin ? { origin } : {} });
  assert.doesNotThrow(() => checkOrigin(req('https://omg.example'), url));
  for (const bad of [null, 'https://evil.example', 'null', 'https://omg.example.evil.example', 'http://omg.example']) {
    assert.throws(() => checkOrigin(req(bad), url), (e) => e.status === 403);
  }
});

test('errors are JSON, carry Retry-After, and never leak internals', async () => {
  const limited = errorResponse(new HttpError(429, 'rate_limited', 'Slow down.', { retryAfter: 42 }));
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '42');
  assert.deepEqual(await limited.json(), { ok: false, error: 'rate_limited', message: 'Slow down.', retryAfter: 42 });
  const original = console.error;
  console.error = () => {};
  const crash = errorResponse(new Error('SQLITE_ERROR near "DROP": secret detail'));
  console.error = original;
  const body = await crash.text();
  assert.equal(crash.status, 500);
  assert.ok(!body.includes('SQLITE') && !body.includes('secret'));
  const allow = errorResponse(new HttpError(405, 'method_not_allowed', 'No.', { allow: 'GET' }));
  assert.equal(allow.headers.get('allow'), 'GET');
  assert.ok(!(await allow.json()).allow);
});

test('security headers on every response', () => {
  const page = securityHeaders(new URL('https://omg.example/'));
  assert.match(page['content-security-policy'], /script-src 'self'(;|$)/);
  assert.match(page['content-security-policy'], /frame-ancestors 'none'/);
  assert.match(page['content-security-policy'], /upgrade-insecure-requests/);
  assert.equal(page['x-frame-options'], 'DENY');
  assert.equal(page['x-content-type-options'], 'nosniff');
  assert.equal(page['strict-transport-security'], 'max-age=31536000');
  assert.equal(page['x-robots-tag'], undefined);
  const local = securityHeaders(new URL('http://127.0.0.1:8787/'));
  assert.ok(!local['content-security-policy'].includes('upgrade-insecure-requests'));
  assert.equal(local['strict-transport-security'], undefined);
  const adminPage = securityHeaders(new URL('https://omg.example/admin/'));
  assert.equal(adminPage['cache-control'], 'no-store');
  assert.equal(adminPage['x-robots-tag'], 'noindex, nofollow');
  assert.equal(securityHeaders(new URL('https://omg.example/api/reviews'))['x-robots-tag'], 'noindex, nofollow');
  assert.equal(securityHeaders(new URL('https://omg.example/administrator'))['x-robots-tag'], undefined);
});

test('withSecurityHeaders keeps status and body, caches images', async () => {
  const out = withSecurityHeaders(json({ ok: true }, 201), new URL('https://omg.example/api/x'));
  assert.equal(out.status, 201);
  assert.deepEqual(await out.json(), { ok: true });
  assert.equal(out.headers.get('cache-control'), 'no-store');
  const img = withSecurityHeaders(new Response('png', { status: 200 }), new URL('https://omg.example/img/logo.webp'));
  assert.equal(img.headers.get('cache-control'), 'public, max-age=604800');
});

test('booking references are OMG- and four unambiguous characters', () => {
  const refs = new Set();
  for (let i = 0; i < 2000; i += 1) {
    const ref = newRef();
    assert.match(ref, /^OMG-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}$/);
    refs.add(ref);
  }
  assert.ok(refs.size > 1900);
});

test('www. addresses forward to the bare domain, keeping the path and query', async () => {
  const res = await worker.fetch(new Request('https://www.ohmyglam.online/admin/?tab=calendar'), {}, {});
  assert.equal(res.status, 301);
  assert.equal(res.headers.get('location'), 'https://ohmyglam.online/admin/?tab=calendar');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff', 'security headers on the redirect too');
});

test('http:// goes to https:// in one redirect, www. included; local development stays on http', async () => {
  const res = await worker.fetch(new Request('http://ohmyglam.online/?utm_source=ig'), {}, {});
  assert.equal(res.status, 301);
  assert.equal(res.headers.get('location'), 'https://ohmyglam.online/?utm_source=ig');
  const www = await worker.fetch(new Request('http://www.ohmyglam.online/admin/'), {}, {});
  assert.equal(www.headers.get('location'), 'https://ohmyglam.online/admin/', 'one hop, not two');
  const { freshDb } = await import('./d1.js');
  const assets = { fetch: async () => new Response('page', { status: 200, headers: { 'content-type': 'text/plain' } }) };
  const local = await worker.fetch(new Request('http://127.0.0.1:8787/robots.txt'), { ...freshDb().env, ASSETS: assets }, {});
  assert.equal(local.status, 200, 'no redirect on 127.0.0.1');
});

test('the calendar feed still answers on http://: an iPhone turns webcal:// into http://', async () => {
  const { freshDb } = await import('./d1.js');
  const res = await worker.fetch(new Request(`http://ohmyglam.online/calendar/${'a'.repeat(48)}.ics`), freshDb().env, {});
  assert.notEqual(res.status, 301, 'not redirected');
  assert.equal(res.status, 404, 'answered by the feed (an unknown link)');
});

test('the "not found" page always answers 404, also at its own address', async () => {
  const assets = { fetch: async () => new Response('<h1>That page isn’t here</h1>', { status: 200, headers: { 'content-type': 'text/html' } }) };
  for (const path of ['/404', '/404.html']) {
    const res = await worker.fetch(new Request(`https://ohmyglam.online${path}`), { ASSETS: assets }, {});
    assert.equal(res.status, 404, path);
  }
});

test('every page answers at one address: /makeup/ goes to /makeup, and so on', async () => {
  for (const page of ['menu', 'makeup', 'hair', 'bridal', 'gallery', 'reviews', 'book']) {
    const res = await worker.fetch(new Request(`https://ohmyglam.online/${page}/`), {}, {});
    assert.equal(res.status, 301, page);
    assert.equal(res.headers.get('location'), `https://ohmyglam.online/${page}`);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff', 'security headers on the redirect too');
  }
});

test("ohmyglam.online/review sends the visitor to OMG's Google review form (a 302, so it can change)", async () => {
  for (const path of ['/review', '/review/']) {
    const res = await worker.fetch(new Request(`https://ohmyglam.online${path}`), {}, {});
    assert.equal(res.status, 302, path);
    assert.equal(res.headers.get('location'), 'https://g.page/r/CQ2oMS3SaYYwECE/review', path);
    assert.ok(res.headers.get('content-security-policy'), `${path} keeps the security headers`);
  }
});

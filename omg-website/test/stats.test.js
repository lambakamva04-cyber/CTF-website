// Visitor stats (src/stats.js): who is counted and who isn't, where visits come
// from, the admin page's totals and the clean-up, a sent booking request as the
// last step, and the "Ask for a review" mark on a finished booking.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../src/stats.js';
import { create } from '../src/bookings.js';
import { listBlocks, reviewAsked } from '../src/admin.js';
import { purge } from '../src/index.js';
import { sha256Hex } from '../src/ratelimit.js';
import { UTC_OFFSET_MINUTES } from '../public/js/catalog.js';
import { addDays, nowInZone } from '../public/js/slots.js';
import { freshDb } from './d1.js';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const INSTAGRAM = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22B83 Instagram 358.0.0.30.89 (iPhone15,2; iOS 18_1; en_ZA; en-ZA; scale=3.00; 1179x2556)';
const FACEBOOK = `${ANDROID} [FB_IAB/FB4A;FBAV/421.0.0.12.62;]`;
const today = () => nowInZone(UTC_OFFSET_MINUTES).date;

const pageRequest = (headers = {}, method = 'GET') => new Request('https://ohmyglam.online/', {
  method, headers: { 'user-agent': IPHONE, 'sec-fetch-dest': 'document', ...headers },
});

async function signedIn(db) {
  const token = 'S'.repeat(43);
  db.prepare('INSERT INTO sessions (token_hash, expires_at) VALUES (?, ?)').run(await sha256Hex(token), Date.now() + 60_000);
  return `__Host-omg_admin=${token}`;
}

test('stats: robots, link previews, prefetches and OMG herself are not counted', () => {
  const robots = [
    'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
    'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
    'WhatsApp/2.24.25.78 A',
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36',
    'curl/8.5.0',
    'node',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)',
    'AdsBot-Google (+http://www.google.com/adsbot.html)',
    '',
  ];
  for (const ua of robots) {
    assert.ok(S.isRobot(ua), ua);
    assert.equal(S.shouldCount(pageRequest({ 'user-agent': ua })), false, ua);
  }
  const people = [IPHONE, ANDROID, DESKTOP, INSTAGRAM, FACEBOOK,
    'Mozilla/5.0 (Linux; Android 13; CUBOT KINGKONG 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36'];
  for (const ua of people) {
    assert.equal(S.isRobot(ua), false, ua);
    assert.ok(S.shouldCount(pageRequest({ 'user-agent': ua })), ua);
  }
  assert.equal(S.shouldCount(pageRequest({}, 'HEAD')), false, 'HEAD');
  assert.equal(S.shouldCount(pageRequest({ 'sec-fetch-dest': 'iframe' })), false, 'inside another page');
  assert.equal(S.shouldCount(pageRequest({ 'sec-purpose': 'prefetch;prerender' })), false, 'prerendered ahead of time');
  assert.equal(S.shouldCount(pageRequest({ purpose: 'prefetch' })), false, 'prefetched ahead of time');
  assert.equal(S.shouldCount(pageRequest({ cookie: 'theme=dark; __Host-omg_admin=abc' })), false, 'OMG, signed in on this device');
  assert.ok(S.shouldCount(new Request('https://ohmyglam.online/', { headers: { 'user-agent': IPHONE } })), 'a browser that sends no Sec-Fetch headers');
});

test('stats: where a visit came from, and on what', () => {
  const cases = [
    ['https://www.google.com/', IPHONE, null, 'google'],
    ['https://www.google.co.za/', ANDROID, null, 'google'],
    ['android-app://com.google.android.googlequicksearchbox/', ANDROID, null, 'google'],
    ['https://maps.google.com/', ANDROID, null, 'google'],
    ['', INSTAGRAM, null, 'instagram'],
    ['https://l.instagram.com/', IPHONE, null, 'instagram'],
    ['', FACEBOOK, null, 'facebook'],
    ['https://m.facebook.com/', ANDROID, null, 'facebook'],
    ['https://www.tiktok.com/', IPHONE, null, 'tiktok'],
    ['https://web.whatsapp.com/', DESKTOP, null, 'whatsapp'],
    ['https://www.bing.com/', DESKTOP, null, 'search'],
    ['https://duckduckgo.com/', DESKTOP, null, 'search'],
    ['https://weddings.example.co.za/vendors', DESKTOP, null, 'other'],
    ['', IPHONE, null, 'direct'],
    ['not a web address', IPHONE, null, 'direct'],
    ['', IPHONE, 'instagram', 'instagram'],
    ['https://www.google.com/', IPHONE, 'whatsapp', 'whatsapp'],
    ['', IPHONE, 'GBP', 'google'],
  ];
  for (const [referer, ua, tag, want] of cases) assert.equal(S.sourceOf(referer, ua, tag), want, `${referer || '(no referrer)'} ${tag || ''}`);
  assert.equal(S.deviceOf(IPHONE), 'phone');
  assert.equal(S.deviceOf(ANDROID), 'phone');
  assert.equal(S.deviceOf('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'), 'tablet');
  assert.equal(S.deviceOf('Mozilla/5.0 (Linux; Android 13; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'), 'tablet');
  assert.equal(S.deviceOf(DESKTOP), 'computer');
});

test('stats: visits, page views, sources and booking steps add up on the admin page; kept 400 days', async () => {
  const { db, env } = freshDb();
  const home = new URL('https://ohmyglam.online/');
  const visit = (url, headers = {}) => new Request(url, { headers: { 'user-agent': IPHONE, ...headers } });
  await S.countView(env, visit(home, { referer: 'https://www.google.com/' }), home, 'home');
  await S.countView(env, visit('https://ohmyglam.online/menu', { referer: 'https://ohmyglam.online/' }), new URL('https://ohmyglam.online/menu'), 'menu');
  const tagged = new URL('https://ohmyglam.online/bridal?utm_source=instagram');
  await S.countView(env, visit(tagged, { 'user-agent': DESKTOP }), tagged, 'bridal');
  await S.countView(env, visit(home), home, 'home');
  await S.countStep(env, 'calendar');
  await S.countStep(env, 'calendar');
  await S.countStep(env, 'time');
  db.prepare("INSERT INTO stats (day, kind, key, count) VALUES (?, 'visit', 'all', 5)").run(addDays(today(), -10));

  const cookie = await signedIn(db);
  const stats = async (days, withCookie = cookie) => (await S.adminStats({
    env, client: 'admin', params: [],
    url: new URL(`https://ohmyglam.online/api/admin/stats?days=${days}`),
    request: new Request(`https://ohmyglam.online/api/admin/stats?days=${days}`, { headers: withCookie ? { cookie: withCookie } : {} }),
  })).json();

  const week = await stats(7);
  assert.deepEqual(week.totals, { visits: 3, pageViews: 4, calendar: 2, time: 1, requests: 0 }, 'moving from / to /menu is a page view, not a visit');
  assert.equal(week.daily.length, 7);
  assert.equal(week.daily.at(-1).day, today());
  assert.equal(week.daily.at(-1).visits, 3);
  assert.equal(week.daily[0].visits, 0, 'days with nothing are there, at 0');
  assert.deepEqual(week.sources, [{ key: 'google', count: 1 }, { key: 'instagram', count: 1 }, { key: 'direct', count: 1 }]);
  assert.deepEqual(week.pages, [{ key: 'home', count: 2 }, { key: 'bridal', count: 1 }, { key: 'menu', count: 1 }]);
  assert.deepEqual(week.devices, [{ key: 'phone', count: 2 }, { key: 'computer', count: 1 }]);
  assert.equal((await stats(30)).totals.visits, 8, 'the day 10 days ago is in the 30-day view');
  await assert.rejects(stats(365), (e) => e.status === 400 && e.extra.field === 'days');
  await assert.rejects(stats(7, ''), (e) => e.status === 401, 'only for OMG');

  // The daily clean-up keeps 400 days.
  const keep = addDays(today(), -S.KEEP_DAYS);
  db.prepare("INSERT INTO stats (day, kind, key, count) VALUES (?, 'visit', 'all', 1), (?, 'visit', 'all', 1)").run(keep, addDays(keep, -1));
  await purge(env);
  assert.deepEqual(db.prepare("SELECT day FROM stats WHERE day < ? ORDER BY day").all(addDays(today(), -30)).map((r) => r.day), [keep]);
});

test('stats: the calendar reports its two steps; robots and OMG are ignored, nothing else is accepted, and it is rate-limited', async () => {
  const { db, env } = freshDb();
  const report = (body, headers = {}) => S.step({
    env, client: 'visitor',
    request: new Request('https://ohmyglam.online/api/stats/step', {
      method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': IPHONE, ...headers }, body: JSON.stringify(body),
    }),
  });
  assert.equal((await report({ step: 'calendar' })).status, 200);
  assert.equal((await report({ step: 'time' })).status, 200);
  assert.equal((await report({ step: 'time' }, { 'user-agent': 'curl/8.5.0' })).status, 200, 'a robot gets the same answer, and is not counted');
  assert.equal((await report({ step: 'time' }, { cookie: '__Host-omg_admin=x' })).status, 200, 'OMG testing her own site is not counted');
  await assert.rejects(report({ step: 'request' }), (e) => e.status === 400 && e.extra.field === 'step', 'a sent request is counted by the Worker itself');
  await assert.rejects(report({ step: '<img src=x>' }), (e) => e.status === 400);
  const counted = () => db.prepare("SELECT key, count FROM stats WHERE kind = 'step' ORDER BY key").all().map((r) => [r.key, r.count]);
  assert.deepEqual(counted(), [['calendar', 1], ['time', 1]]);
  for (let i = 0; i < 28; i += 1) await report({ step: 'calendar' });
  await assert.rejects(report({ step: 'calendar' }), (e) => e.status === 429, '30 an hour from one visitor');
});

test('a sent booking request is the last step; a finished booking remembers that the client was asked for a review', async () => {
  const { db, env } = freshDb();
  const date = addDays(today(), -1);
  const later = [];
  const sent = await create({
    env, client: 'c', waitUntil: (p) => later.push(p), url: new URL('https://ohmyglam.online/api/bookings'),
    request: new Request('https://ohmyglam.online/api/bookings', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://ohmyglam.online' },
      body: JSON.stringify({ name: 'Thandi Mokoena', phone: '0821234567', service: 'full-glam', date: addDays(today(), 3), time: '10:00', elapsed: 9000 }),
    }),
  });
  assert.equal(sent.status, 201);
  await Promise.all(later);
  assert.equal(db.prepare("SELECT count FROM stats WHERE kind = 'step' AND key = 'request'").get().count, 1);

  // Yesterday's appointment, confirmed on the admin page (a booking linked to the client's request).
  const { id: requestId } = db.prepare("SELECT id FROM booking_requests WHERE name = 'Thandi Mokoena'").get();
  db.prepare("UPDATE booking_requests SET status = 'confirmed', date = ? WHERE id = ?").run(date, requestId);
  const { id: blockId } = db.prepare("INSERT INTO blocks (date, start, end, kind, label, request_id, created_at) VALUES (?, '10:00', '11:30', 'booking', 'Thandi Mokoena', ?, ?) RETURNING id").get(date, requestId, Date.now());
  const { id: offId } = db.prepare("INSERT INTO blocks (date, start, end, kind, label, created_at) VALUES (?, '13:00', '14:00', 'closed', 'Lunch', ?) RETURNING id").get(date, Date.now());

  const cookie = await signedIn(db);
  const ask = (id, withCookie = cookie) => reviewAsked({
    env, client: 'admin', params: [String(id)], url: new URL(`https://ohmyglam.online/api/admin/blocks/${id}/review-asked`),
    request: new Request(`https://ohmyglam.online/api/admin/blocks/${id}/review-asked`, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://ohmyglam.online', ...(withCookie ? { cookie: withCookie } : {}) }, body: '{}',
    }),
  });
  const list = async () => (await (await listBlocks({
    env, client: 'admin', params: [], url: new URL(`https://ohmyglam.online/api/admin/blocks?from=${date}&to=${date}`),
    request: new Request(`https://ohmyglam.online/api/admin/blocks?from=${date}&to=${date}`, { headers: { cookie } }),
  })).json()).blocks;

  assert.equal((await list()).find((b) => b.id === blockId).reviewAskedAt, null, 'not asked yet');
  await assert.rejects(ask(blockId, ''), (e) => e.status === 401, 'only OMG');
  const res = await ask(blockId);
  assert.equal(res.status, 200);
  const booking = (await list()).find((b) => b.id === blockId);
  assert.ok(booking.reviewAskedAt > Date.now() - 60_000, 'remembered');
  assert.equal(booking.phone, '0821234567', "the client's number is still there to message");
  await assert.rejects(ask(offId), (e) => e.status === 404, 'time off has nobody to ask');
  await assert.rejects(ask(99999), (e) => e.status === 404);
});

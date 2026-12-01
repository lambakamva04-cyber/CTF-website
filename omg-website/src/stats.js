// Visitor counts for the admin page's Stats tab.
//
// The Worker counts every page a person opens; the booking calendar reports
// two steps (reaching the calendar, picking a time) and a saved booking request
// counts itself. Only totals per day are kept: no IP address, cookie, user
// agent or anything else about a visitor is stored, so nothing here is
// personal information. Kept for KEEP_DAYS days (src/index.js, purge).
//
// Left out: search engines and other robots, link previews (WhatsApp,
// Facebook), pages a browser fetches ahead of time, and OMG's own visits from a
// device signed in to the admin page.

import { UTC_OFFSET_MINUTES } from '../public/js/catalog.js';
import { addDays, nowInZone } from '../public/js/slots.js';
import { COOKIE as ADMIN_COOKIE, guard } from './admin.js';
import { invalid, json, readJson } from './http.js';
import { enforce } from './ratelimit.js';

/** A little over a year, so a month can be set beside the same month last year. */
export const KEEP_DAYS = 400;

/** Where a visit came from, in the order the Stats tab lists them when tied. */
export const SOURCES = ['google', 'instagram', 'facebook', 'tiktok', 'whatsapp', 'direct', 'search', 'other'];

/** The booking steps the calendar reports. ('request' is counted by the Worker when one is saved.) */
const STEPS = ['calendar', 'time'];

// "bot" only as a word or before / ; ) - , so a phone named "Cubot" still counts.
const ROBOTS = /^(node|deno|bun)\b|bot[/;)-]|bot$|\bbot\b|crawl|spider|slurp|preview|externalhit|externalagent|whatsapp|telegram|discord|slack|linkedin|skype|embedly|pinterest|curl|wget|python|httpx|okhttp|node-fetch|undici|axios|go-http|java\/|headless|lighthouse|pagespeed|pingdom|uptime|monitor|scanner|ahrefs|semrush|mj12|petal|yandex|baidu|bytespider|gptbot|chatgpt|claude|perplexity|ccbot|amazonbot|applebot|adsbot|mediapartners|inspectiontool|read-aloud|feedfetcher/i;

export function isRobot(userAgent) {
  return !userAgent || ROBOTS.test(userAgent);
}

/** Requests the counts leave out wherever they come from: robots, and OMG's own signed-in devices. */
function leftOut(request) {
  if (isRobot(request.headers.get('user-agent') || '')) return true;
  return (request.headers.get('cookie') || '').split(';').some((part) => part.trim().startsWith(`${ADMIN_COOKIE}=`));
}

/** Whether this request for a page is a person opening it (not a robot, a prefetch or OMG herself). */
export function shouldCount(request) {
  if (request.method !== 'GET' || leftOut(request)) return false;
  const dest = request.headers.get('sec-fetch-dest');
  if (dest && dest !== 'document') return false;
  const purpose = `${request.headers.get('sec-purpose') || ''} ${request.headers.get('purpose') || ''}`;
  return !/prefetch|prerender/i.test(purpose);
}

/**
 * Where a visit came from. A tag on the link wins (?utm_source=instagram, for
 * a link in a bio), then the app the page opened in (Instagram, Facebook and
 * TikTok name themselves), then the site that linked here. With no referrer at
 * all it is "direct": a link from WhatsApp, a saved or typed address.
 */
export function sourceOf(referer, userAgent, tag) {
  const t = String(tag || '').toLowerCase();
  if (/^(ig|insta)/.test(t)) return 'instagram';
  if (/^(fb|facebook)/.test(t)) return 'facebook';
  if (/^(tt|tiktok)/.test(t)) return 'tiktok';
  if (/^(wa|whatsapp)/.test(t)) return 'whatsapp';
  if (/^(gbp|gmb|google|maps)/.test(t)) return 'google';
  const ua = String(userAgent || '');
  if (/Instagram/.test(ua)) return 'instagram';
  if (/FBAN|FBAV|FB_IAB|FBIOS/.test(ua)) return 'facebook';
  if (/musical_ly|TikTok|BytedanceWebview/i.test(ua)) return 'tiktok';
  let host;
  try {
    host = new URL(referer).hostname.toLowerCase();
  } catch {
    return 'direct';
  }
  // Google search, Maps, the Business Profile and the Google app (android-app://com.google…).
  if (/google/.test(host)) return 'google';
  if (/(^|\.)instagram\.com$/.test(host)) return 'instagram';
  if (/(^|\.)(facebook\.com|fb\.com|fb\.me)$/.test(host)) return 'facebook';
  if (/(^|\.)tiktok\.com$/.test(host)) return 'tiktok';
  if (/(^|\.)(whatsapp\.com|wa\.me)$/.test(host)) return 'whatsapp';
  if (/(^|\.)(bing\.com|duckduckgo\.com|yahoo\.com|ecosia\.org|brave\.com|yandex\.[a-z.]+)$/.test(host)) return 'search';
  return 'other';
}

export function deviceOf(userAgent) {
  const ua = String(userAgent || '');
  if (/iPad|Tablet|Kindle|Silk/i.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua))) return 'tablet';
  if (/Mobi|iPhone|iPod|Android/.test(ua)) return 'phone';
  return 'computer';
}

const today = (nowMs) => nowInZone(UTC_OFFSET_MINUTES, nowMs).date;

/** One more of each [kind, key] for `day`: one upsert each, all in one round trip. */
function add(env, day, rows) {
  const upsert = env.DB.prepare('INSERT INTO stats (day, kind, key, count) VALUES (?1, ?2, ?3, 1) ON CONFLICT (day, kind, key) DO UPDATE SET count = count + 1');
  return env.DB.batch(rows.map(([kind, key]) => upsert.bind(day, kind, key)));
}

/**
 * A person opened `page`. A page opened from outside the site (or with no
 * referrer) starts a visit, with its source and device; moving between the
 * site's own pages only adds a page view.
 */
export function countView(env, request, url, page, nowMs = Date.now()) {
  const userAgent = request.headers.get('user-agent') || '';
  const referer = request.headers.get('referer') || '';
  let fromHere = false;
  try {
    fromHere = new URL(referer).host === url.host;
  } catch {
    // No referrer: a visit of its own.
  }
  const rows = [['page', page]];
  if (!fromHere) {
    rows.push(['visit', 'all'], ['source', sourceOf(referer, userAgent, url.searchParams.get('utm_source'))], ['device', deviceOf(userAgent)]);
  }
  return add(env, today(nowMs), rows);
}

/** One more `step` today: 'calendar', 'time' or 'request'. */
export function countStep(env, step, nowMs = Date.now()) {
  return add(env, today(nowMs), [['step', step]]);
}

/** POST /api/stats/step { step }: the booking calendar reports how far a visitor got. */
export async function step({ env, request, client }) {
  const body = await readJson(request);
  if (!STEPS.includes(body.step)) throw invalid('step', 'Unknown step.');
  if (!leftOut(request)) {
    await enforce(env, 'statsStep', client);
    await enforce(env, 'statsStepAll', 'all');
    await countStep(env, body.step);
  }
  return json({ ok: true });
}

const RANGES = [7, 30, 90];

/** GET /api/admin/stats?days=7|30|90: the totals for the last `days` days, today included. */
export async function adminStats(ctx) {
  await guard(ctx);
  const days = Number(ctx.url.searchParams.get('days') || 30);
  if (!RANGES.includes(days)) throw invalid('days', 'Pick 7, 30 or 90 days.');
  const to = today(Date.now());
  const from = addDays(to, -(days - 1));
  const { results } = await ctx.env.DB.prepare('SELECT day, kind, key, count FROM stats WHERE day >= ?1 AND day <= ?2')
    .bind(from, to)
    .all();
  const daily = new Map();
  for (let day = from; day <= to; day = addDays(day, 1)) daily.set(day, 0);
  const sums = { visit: {}, page: {}, source: {}, device: {}, step: {} };
  for (const row of results) {
    if (!sums[row.kind]) continue;
    sums[row.kind][row.key] = (sums[row.kind][row.key] || 0) + Number(row.count);
    if (row.kind === 'visit' && row.key === 'all') daily.set(row.day, (daily.get(row.day) || 0) + Number(row.count));
  }
  const order = (key) => (SOURCES.includes(key) ? SOURCES.indexOf(key) : SOURCES.length);
  const list = (sum) => Object.entries(sum)
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count || order(a.key) - order(b.key) || a.key.localeCompare(b.key));
  return json({
    ok: true,
    days,
    from,
    to,
    totals: {
      visits: sums.visit.all || 0,
      pageViews: Object.values(sums.page).reduce((total, count) => total + count, 0),
      calendar: sums.step.calendar || 0,
      time: sums.step.time || 0,
      requests: sums.step.request || 0,
    },
    daily: [...daily].map(([day, visits]) => ({ day, visits })),
    sources: list(sums.source),
    pages: list(sums.page),
    devices: list(sums.device),
  });
}

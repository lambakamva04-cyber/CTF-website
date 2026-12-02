// OMG – Oh! My Glam: static site, booking and reviews API, admin API.
//
// Every request comes here first (run_worker_first), so every response,
// whether a page, an image or JSON, leaves with the security headers.

import { UTC_OFFSET_MINUTES } from '../public/js/catalog.js';
import { addDays, nowInZone } from '../public/js/slots.js';
import * as admin from './admin.js';
import * as bookings from './bookings.js';
import * as calendar from './calendar.js';
import * as content from './content.js';
import { HttpError, checkOrigin, errorResponse, notFound } from './http.js';
import * as push from './push.js';
import { clientId } from './ratelimit.js';
import * as reviews from './reviews.js';
import * as stats from './stats.js';
import { withSecurityHeaders } from './security.js';

const ID = '(\\d{1,9})';
const SERVICE = '([a-z0-9][a-z0-9-]{0,38}[a-z0-9])';
const FEED = /^\/calendar\/([^/]{1,100})\.ics$/;
/** The site's pages by address: '/' → 'home', '/bridal' → 'bridal' (content.PAGES). */
const PAGE_AT = Object.fromEntries(Object.entries(content.PAGES).map(([page, { path }]) => [path, page]));
const ROUTES = [
  ['GET', '/api/availability', bookings.availability],
  ['POST', '/api/bookings', bookings.create],
  ['GET', '/api/reviews', reviews.list],
  ['POST', '/api/reviews', reviews.create],
  ['POST', '/api/stats/step', stats.step],
  ['POST', '/api/admin/login', admin.login],
  ['POST', '/api/admin/setup', admin.setup],
  ['POST', '/api/admin/logout', admin.logout],
  ['GET', '/api/admin/session', admin.session],
  ['GET', '/api/admin/requests', admin.listRequests],
  ['POST', `/api/admin/requests/${ID}/confirm`, admin.confirmRequest],
  ['POST', `/api/admin/requests/${ID}/decline`, admin.declineRequest],
  ['GET', '/api/admin/blocks', admin.listBlocks],
  ['POST', '/api/admin/blocks', admin.createBlock],
  ['DELETE', `/api/admin/blocks/${ID}`, admin.deleteBlock],
  ['POST', `/api/admin/blocks/${ID}/review-asked`, admin.reviewAsked],
  ['GET', '/api/admin/reviews', admin.listReviews],
  ['POST', `/api/admin/reviews/${ID}/approve`, admin.approveReview],
  ['DELETE', `/api/admin/reviews/${ID}`, admin.deleteReview],
  ['GET', '/api/admin/push/key', push.key],
  ['POST', '/api/admin/push/subscribe', push.subscribe],
  ['POST', '/api/admin/push/unsubscribe', push.unsubscribe],
  ['POST', '/api/admin/push/test', push.test],
  ['GET', '/api/admin/push/latest', push.latest],
  ['GET', '/api/admin/stats', stats.adminStats],
  ['GET', '/api/admin/site', content.getSite],
  ['POST', '/api/admin/site/services', content.createService],
  ['POST', `/api/admin/site/services/${SERVICE}`, content.updateService],
  ['DELETE', `/api/admin/site/services/${SERVICE}`, content.deleteService],
  ['POST', '/api/admin/site/services-order', content.orderServices],
  ['POST', '/api/admin/site/text', content.updateText],
  ['POST', '/api/admin/site/photos', content.uploadPhoto],
  ['POST', `/api/admin/site/photos/${ID}`, content.updatePhoto],
  ['DELETE', `/api/admin/site/photos/${ID}`, content.deletePhoto],
  ['POST', '/api/admin/site/photos-order', content.orderPhotos],
  ['GET', '/api/admin/calendar-sync', calendar.getSync],
  ['POST', '/api/admin/calendar-sync/feed-reset', calendar.resetFeed],
  ['POST', '/api/admin/calendar-sync/import', calendar.connectImport],
  ['DELETE', '/api/admin/calendar-sync/import', calendar.disconnectImport],
  ['POST', '/api/admin/calendar-sync/sync', calendar.syncNow],
].map(([method, path, handler]) => ({ method, pattern: new RegExp(`^${path}$`), handler }));

async function api(request, env, url, ctx) {
  try {
    const candidates = ROUTES.filter((r) => r.pattern.test(url.pathname));
    if (!candidates.length) throw notFound();
    const method = request.method.toUpperCase();
    const route = candidates.find((r) => r.method === method);
    if (!route) {
      throw new HttpError(405, 'method_not_allowed', 'That is not allowed here.', {
        allow: [...new Set(candidates.map((r) => r.method))].join(', '),
      });
    }
    if (method !== 'GET') checkOrigin(request, url);
    const params = url.pathname.match(route.pattern).slice(1);
    const client = await clientId(env, request);
    const waitUntil = ctx ? (promise) => ctx.waitUntil(promise) : undefined;
    return await route.handler({ request, env, url, params, client, waitUntil });
  } catch (error) {
    return errorResponse(error);
  }
}

/** The private feed of bookings that OMG's calendar app subscribes to (src/calendar.js). */
async function calendarFeed(request, env, token) {
  try {
    return await calendar.feed(request, env, token, await clientId(env, request));
  } catch (error) {
    console.error('calendar_feed_failed', String(error && error.message));
    return new Response('Try again later', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '300' } });
  }
}

/**
 * Daily clean-up, so personal data does not outlive its purpose: requests
 * nobody confirmed, client details 30 days after the appointment, old
 * calendar entries, expired sessions and spent rate-limit counters.
 */
export async function purge(env, nowMs = Date.now()) {
  const today = nowInZone(UTC_OFFSET_MINUTES, nowMs).date;
  const monthAgo = addDays(today, -30);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM rate_limits WHERE expires_at < ?1').bind(nowMs),
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?1').bind(nowMs),
    env.DB.prepare("DELETE FROM booking_requests WHERE status = 'pending' AND (date < ?1 OR created_at < ?2)").bind(today, nowMs - 30 * 86_400_000),
    env.DB.prepare('UPDATE blocks SET label = NULL, request_id = NULL WHERE date < ?1').bind(monthAgo),
    env.DB.prepare("DELETE FROM booking_requests WHERE status = 'confirmed' AND date < ?1").bind(monthAgo),
    env.DB.prepare('DELETE FROM blocks WHERE date < ?1').bind(addDays(today, -180)),
    env.DB.prepare('DELETE FROM stats WHERE day < ?1').bind(addDays(today, -stats.KEEP_DAYS)),
  ]);
}

/**
 * WhatsApp, Facebook and Instagram only show a link's preview image when its
 * URL is absolute. The page says "/og.jpg"; make that absolute for whichever
 * domain served it (workers.dev now, OMG's own domain later), so nobody has to
 * edit the page when the domain changes.
 */
function absoluteShareImage(response, url) {
  if (response.status !== 200 || !response.body) return response;
  if (!(response.headers.get('content-type') || '').startsWith('text/html')) return response;
  const absolute = {
    element(meta) {
      const value = meta.getAttribute('content');
      if (value && value.startsWith('/') && !value.startsWith('//')) meta.setAttribute('content', url.origin + value);
    },
  };
  return new HTMLRewriter()
    .on('meta[property="og:image"]', absolute)
    .on('meta[name="twitter:image"]', absolute)
    .transform(response);
}

/**
 * A page of the site (content.PAGES: the home page or the bridal page), made
 * from public/index.html with the current services, prices, photos and contact
 * details written in (src/content.js). If they can't be read, the file's own
 * content is served in the page's shape, which is complete but may be older.
 */
async function sitePage(request, env, url, page) {
  // The page is rewritten as it is served, so a stored copy's validators say
  // nothing about it: always fetch the file whole.
  const headers = new Headers(request.headers);
  headers.delete('if-none-match');
  headers.delete('if-modified-since');
  const asset = await env.ASSETS.fetch(new Request(new URL('/', url), { method: request.method, headers }));
  if (asset.status !== 200 || !asset.body || !(asset.headers.get('content-type') || '').startsWith('text/html')) {
    return absoluteShareImage(asset, url);
  }
  const shell = content.pageShell(asset, page);
  let out;
  try {
    out = content.renderPage(shell, await content.loadSite(env), url, page);
  } catch (error) {
    console.error('site_content_unavailable', String(error && error.message));
    out = absoluteShareImage(shell, url);
  }
  out = content.pageLinks(out, page);
  // The full menu's extra pages repeat what the one-page site shows: Google
  // gets the one-page site and the service pages, not two copies of each.
  if (!content.PAGES[page].index) {
    out = new Response(out.body, out);
    out.headers.set('x-robots-tag', 'noindex, follow');
  }
  return out;
}

/** /llms.txt: the page's facts for AI assistants, from the same rows as the page. */
async function llmsTxt(env, url) {
  try {
    return new Response(content.llmsTxt(await content.loadSite(env), url.origin), {
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-cache', 'x-robots-tag': 'noindex' },
    });
  } catch (error) {
    console.error('llms_txt_unavailable', String(error && error.message));
    return new Response('Try again later', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '300' } });
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // One address for everything: https://ohmyglam.online. http:// and www.
    // go there in one permanent redirect; local development stays on http.
    // The calendar feed is the one exception to https: an iPhone turns the
    // webcal:// link OMG subscribed with into http://, and a calendar app that
    // doesn't follow the redirect would silently stop showing her bookings.
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    const upgrade = url.protocol === 'http:' && !local && !FEED.test(url.pathname);
    if (url.hostname.startsWith('www.') || upgrade) {
      url.hostname = url.hostname.replace(/^www\./, '');
      if (upgrade) url.protocol = 'https:';
      return withSecurityHeaders(Response.redirect(url.toString(), 301), url);
    }
    let response;
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) response = await api(request, env, url, ctx);
    else if (url.pathname.startsWith('/media/')) response = await content.media(request, env, url.pathname.slice('/media/'.length));
    // ohmyglam.online/review: a short link for WhatsApp messages and printed
    // cards, straight to the review form on OMG's Google Business Profile. A
    // 302, not a 301: browsers keep a 301 for good, and the reviews may come
    // back to the site one day.
    else if (url.pathname === '/review' || url.pathname === '/review/') response = Response.redirect(`${content.GOOGLE_PROFILE}/review`, 302);
    else if (PAGE_AT[url.pathname]) {
      response = await sitePage(request, env, url, PAGE_AT[url.pathname]);
      // A person opening a page counts for the admin page's Stats tab (src/stats.js), after the page has gone out.
      if (response.status === 200 && ctx && ctx.waitUntil && stats.shouldCount(request)) {
        ctx.waitUntil(stats.countView(env, request, url, PAGE_AT[url.pathname]).catch((error) => console.error('stats_count_failed', String(error && error.message))));
      }
    }
    // /makeup/ is /makeup, and so on.
    else if (PAGE_AT[url.pathname.replace(/\/$/, '')] && url.pathname !== '/') response = Response.redirect(new URL(url.pathname.replace(/\/$/, ''), url).toString(), 301);
    else if (FEED.test(url.pathname)) response = await calendarFeed(request, env, url.pathname.match(FEED)[1]);
    else if (url.pathname === '/llms.txt') response = await llmsTxt(env, url);
    else if (url.pathname === '/404' || url.pathname === '/404.html') {
      // The "not found" page is not a page of its own: always answer 404.
      const page = await env.ASSETS.fetch(new URL('/404', url));
      response = new Response(page.body, { status: 404, headers: page.headers });
    }
    else response = absoluteShareImage(await env.ASSETS.fetch(request), url);
    return withSecurityHeaders(response, url);
  },

  // Every 15 minutes: read OMG's own calendar for busy times. Once a day, in
  // the 01:00 UTC run (03:00 in South Africa), also the clean-up. One schedule
  // for both: the free plan allows five per account.
  async scheduled(controller, env, ctx) {
    const at = new Date(controller.scheduledTime);
    const jobs = [calendar.syncCalendar(env)];
    if (at.getUTCHours() === 1 && at.getUTCMinutes() < 15) jobs.push(purge(env));
    ctx.waitUntil(Promise.allSettled(jobs).then((results) => {
      for (const r of results) if (r.status === 'rejected') console.error('scheduled_job_failed', String(r.reason && r.reason.message));
    }));
  },
};

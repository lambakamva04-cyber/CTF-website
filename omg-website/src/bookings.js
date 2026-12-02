// The public calendar: what is busy in a month, and booking requests.

import {
  BOOKING_WINDOW, HOURS, UTC_OFFSET_MINUTES,
  bookingMessage, formatDateLong, serviceLabel, whatsappUrl,
} from '../public/js/catalog.js';
import {
  addDays, addMonths, formatRanges, isDate, isMonth, mergeRanges, monthOf, notBeforeFor, nowInZone,
  overlaps, parseRanges, toHHMM, toMinutes,
} from '../public/js/slots.js';
import { busyOn, externalBusy } from './calendar-busy.js';
import { bookableService, sitePhone } from './content.js';
import { HttpError, invalid, json, readJson } from './http.js';
import { alertInBackground } from './push.js';
import { enforce } from './ratelimit.js';
import { countStep } from './stats.js';
import { dateValue, looksAutomated, personName, phoneNumber, serviceId, startTime } from './validate.js';

const REF_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** A "HH:MM" column as minutes since midnight, in SQL. */
const MINUTES = (column) => `(CAST(substr(${column}, 1, 2) AS INTEGER) * 60 + CAST(substr(${column}, 4, 2) AS INTEGER))`;

/**
 * Saves a booking request only if its time is still free: no other pending
 * request and nothing in the calendar (bookings, time off) overlaps it. One
 * statement, so two clients choosing the same time at the same moment can't
 * both get it: the second saves nothing. ?9 and ?10 are its start and end in
 * minutes; ranges are half-open, so 10:00–11:30 and 11:30–13:00 both fit.
 */
const INSERT_IF_FREE =
  'INSERT INTO booking_requests (ref, name, phone, service, date, start, minutes, status, created_at) '
  + "SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, 'pending', ?8 "
  + `WHERE NOT EXISTS (SELECT 1 FROM booking_requests WHERE status = 'pending' AND date = ?5 AND ${MINUTES('start')} < ?10 AND ${MINUTES('start')} + minutes > ?9) `
  + `AND NOT EXISTS (SELECT 1 FROM blocks WHERE date = ?5 AND ${MINUTES('start')} < ?10 AND ${MINUTES('"end"')} > ?9)`;

/** Stores a pending request if its time is free; false if someone has it. */
export async function holdTime(env, { ref, name, phone, service, date, time, minutes }) {
  const start = toMinutes(time);
  const result = await env.DB.prepare(INSERT_IF_FREE)
    .bind(ref, name, phone, service, date, time, minutes, Date.now(), start, start + minutes)
    .run();
  return Number(result.meta?.changes) === 1;
}

/** Pending requests' times as busy ranges: [[start, end], ...] in minutes. */
const heldRanges = (rows) => rows.map((row) => [toMinutes(row.start), toMinutes(row.start) + Number(row.minutes)]);

/** "OMG-" and four characters nobody can misread (no 0/O, 1/I/L). */
export function newRef() {
  let out = '';
  while (out.length < 4) {
    for (const byte of crypto.getRandomValues(new Uint8Array(8))) {
      // 248 = 31 × 8: discarding bytes above it keeps every character equally likely.
      if (byte < 248 && out.length < 4) out += REF_ALPHABET[byte % REF_ALPHABET.length];
    }
  }
  return `OMG-${out}`;
}

/**
 * GET /api/availability?month=YYYY-MM: busy time ranges only, nothing
 * personal. Busy means booked, requested and waiting for OMG's answer, time
 * off here, or busy in OMG's own calendar.
 */
export async function availability({ env, url, client }) {
  await enforce(env, 'read', client);
  const month = url.searchParams.get('month');
  const now = nowInZone(UTC_OFFSET_MINUTES);
  const first = monthOf(now.date);
  if (!isMonth(month) || month < first || month > addMonths(first, 12)) {
    throw invalid('month', 'Pick a month from now to a year ahead.');
  }
  const [{ results }, held, external] = await Promise.all([
    env.DB.prepare('SELECT date, start, end FROM blocks WHERE date >= ?1 AND date <= ?2').bind(`${month}-01`, `${month}-31`).all(),
    env.DB.prepare("SELECT date, start, minutes FROM booking_requests WHERE status = 'pending' AND date >= ?1 AND date <= ?2").bind(`${month}-01`, `${month}-31`).all(),
    externalBusy(env),
  ]);
  const byDate = new Map();
  const add = (date, ranges) => {
    if (!byDate.has(date)) byDate.set(date, []);
    byDate.get(date).push(...ranges);
  };
  for (const row of results) add(row.date, parseRanges([[row.start, row.end]]));
  for (const row of held.results) add(row.date, heldRanges([row]));
  for (const date of Object.keys(external)) if (date.startsWith(`${month}-`) && isDate(date)) add(date, busyOn(external, date));
  const busy = {};
  for (const date of [...byDate.keys()].sort()) {
    const ranges = formatRanges(byDate.get(date));
    if (ranges.length) busy[date] = ranges;
  }
  return json({ ok: true, month, today: now.date, now: toHHMM(now.minutes), busy });
}

function created(input, service, ref, phone) {
  return json(
    {
      ok: true,
      ref,
      whatsappUrl: whatsappUrl(bookingMessage({ ...input, service, ref }), phone),
      summary: {
        name: input.name,
        phone: input.phone,
        service: serviceLabel(service),
        when: `${formatDateLong(input.date)} at ${input.time}`,
      },
    },
    201,
  );
}

/** POST /api/bookings: stores a pending request, which holds its time, and returns the WhatsApp link. */
export async function create(ctx) {
  const { env, request, client } = ctx;
  await enforce(env, 'bookingTry', client);
  const body = await readJson(request);
  const input = {
    name: personName(body.name),
    phone: phoneNumber(body.phone),
    service: serviceId(body.service),
    date: dateValue(body.date),
    time: startTime(body.time),
  };
  const service = await bookableService(env, input.service);
  if (!service) throw invalid('service', 'Please pick a service.');
  const phone = await sitePhone(env);

  const now = nowInZone(UTC_OFFSET_MINUTES);
  if (input.date < now.date || input.date > addDays(now.date, BOOKING_WINDOW.maxDaysAhead)) {
    throw invalid('date', 'Please pick a date from today to a year ahead.');
  }
  const start = toMinutes(input.time);
  const open = toMinutes(HOURS.open);
  const close = toMinutes(HOURS.close);
  if (start < open || start + service.minutes > close || (start - open) % HOURS.step !== 0) {
    throw invalid('time', 'Please pick one of the times shown.');
  }
  if (start < notBeforeFor(input.date, now, BOOKING_WINDOW.minNoticeMinutes)) {
    throw invalid('time', 'That time is too soon. Please pick a later one.');
  }

  // Bots get an answer that looks real, and nothing is stored.
  if (looksAutomated(body)) return created(input, service, newRef(), phone);

  // A double tap or a resend within 10 minutes reuses the first request. This
  // comes first: that request already holds the time.
  const recent = await env.DB.prepare(
    "SELECT ref FROM booking_requests WHERE phone = ?1 AND date = ?2 AND start = ?3 AND status = 'pending' AND created_at > ?4 LIMIT 1",
  )
    .bind(input.phone, input.date, input.time, Date.now() - 600_000)
    .first();
  if (recent) return created(input, service, recent.ref, phone);

  // A request holds its time until OMG answers, so nobody can book over a
  // booking, time off, her own calendar, or someone else's request.
  const taken = () => new HttpError(409, 'taken', 'Sorry, that time has just been booked. Please pick another.');
  const [{ results }, held, external] = await Promise.all([
    env.DB.prepare('SELECT start, end FROM blocks WHERE date = ?1').bind(input.date).all(),
    env.DB.prepare("SELECT start, minutes FROM booking_requests WHERE status = 'pending' AND date = ?1").bind(input.date).all(),
    externalBusy(env),
  ]);
  const busy = mergeRanges([...parseRanges(results.map((row) => [row.start, row.end])), ...heldRanges(held.results), ...busyOn(external, input.date)]);
  if (busy.some(([s, e]) => overlaps(start, start + service.minutes, s, e))) throw taken();

  await enforce(env, 'booking', client, 'You have sent a few booking requests already. Please wait a while, or message us on WhatsApp.');
  await enforce(env, 'bookingAll', 'all', 'We are receiving a lot of requests right now. Please message us on WhatsApp instead.');

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const ref = newRef();
    let saved;
    try {
      saved = await holdTime(env, { ...input, ref, minutes: service.minutes });
    } catch (error) {
      if (!String(error && error.message).includes('UNIQUE')) throw error;
      continue;
    }
    // Someone took this time between the check above and now.
    if (!saved) throw taken();
    alertInBackground(ctx);
    // A request sent: the last step of the booking, for the admin page's Stats tab.
    if (ctx.waitUntil) ctx.waitUntil(countStep(env, 'request').catch((error) => console.error('stats_count_failed', String(error && error.message))));
    return created(input, service, ref, phone);
  }
  throw new Error('could not allocate a booking reference');
}


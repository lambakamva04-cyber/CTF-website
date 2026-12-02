/*
 * Subscription detection. Pure functions, no network and no DOM, so the same file
 * runs in the browser (window.SubDetect) and under `node --test`.
 *
 * Pipeline: an email or a statement row becomes an *event* (fromEmail, fromStatement),
 * and analyze() groups events by merchant into subscriptions with an amount, a
 * billing cycle, a status and a confidence.
 */
(function (root) {
  'use strict';

  const DAY = 86400000;
  const CYCLE_DAYS = { week: 7, month: 30.44, quarter: 91.3, half: 182.6, year: 365.25 };
  const PER_MONTH = { week: 52 / 12, month: 1, quarter: 1 / 3, half: 1 / 6, year: 1 / 12 };

  const GOOGLE_PLAY = 'https://play.google.com/store/account/subscriptions';

  // Merchants with a known cancel page. `d` matches the sender's domain,
  // `w` matches words on a bank or Google Pay statement line.
  const KNOWN = [
    { name: 'Netflix', d: ['netflix.com'], w: ['NETFLIX'], cancel: 'https://www.netflix.com/cancelplan', cat: 'Streaming' },
    { name: 'Spotify', d: ['spotify.com'], w: ['SPOTIFY'], cancel: 'https://www.spotify.com/account/subscription/', cat: 'Music' },
    { name: 'YouTube Premium', d: ['youtube.com'], w: ['YOUTUBE'], cancel: 'https://www.youtube.com/paid_memberships', cat: 'Streaming' },
    { name: 'Disney+', d: ['disneyplus.com'], w: ['DISNEY'], cancel: 'https://www.disneyplus.com/account', cat: 'Streaming' },
    { name: 'Showmax', d: ['showmax.com'], w: ['SHOWMAX'], cat: 'Streaming' },
    { name: 'DStv', d: ['dstv.com', 'multichoice.co.za', 'multichoice.com'], w: ['DSTV', 'MULTICHOICE'], cat: 'TV' },
    { name: 'Apple', d: ['apple.com', 'itunes.com', 'email.apple.com'], w: ['APPLE.COM', 'APPLE COM', 'ITUNES'], cancel: 'https://apps.apple.com/account/subscriptions', cat: 'App store' },
    { name: 'Google Play', d: [], w: ['GOOGLE PLAY', 'GOOGLE *'], cancel: GOOGLE_PLAY, cat: 'App store' },
    { name: 'Google One', d: [], w: ['GOOGLE ONE', 'GOOGLE STORAGE'], cancel: 'https://one.google.com/settings', cat: 'Storage' },
    { name: 'Microsoft', d: ['microsoft.com', 'email.microsoft.com'], w: ['MICROSOFT', 'MSFT', 'XBOX'], cancel: 'https://account.microsoft.com/services', cat: 'Software' },
    { name: 'Adobe', d: ['adobe.com'], w: ['ADOBE'], cancel: 'https://account.adobe.com/plans', cat: 'Software' },
    { name: 'Canva', d: ['canva.com'], w: ['CANVA'], cancel: 'https://www.canva.com/settings/billing-and-teams', cat: 'Software' },
    { name: 'ChatGPT', d: ['openai.com', 'tm.openai.com'], w: ['OPENAI', 'CHATGPT'], cancel: 'https://chatgpt.com/#settings/Subscription', cat: 'AI' },
    { name: 'Claude', d: ['anthropic.com', 'mail.anthropic.com'], w: ['ANTHROPIC', 'CLAUDE'], cancel: 'https://claude.ai/settings/billing', cat: 'AI' },
    { name: 'GitHub', d: ['github.com'], w: ['GITHUB'], cancel: 'https://github.com/settings/billing', cat: 'Software' },
    { name: 'Dropbox', d: ['dropbox.com', 'dropboxmail.com'], w: ['DROPBOX'], cancel: 'https://www.dropbox.com/account/plan', cat: 'Storage' },
    { name: 'LinkedIn Premium', d: ['linkedin.com'], w: ['LINKEDIN'], cancel: 'https://www.linkedin.com/premium/manage', cat: 'Software' },
    { name: 'Zoom', d: ['zoom.us'], w: ['ZOOM.US', 'ZOOM VIDEO'], cancel: 'https://zoom.us/billing', cat: 'Software' },
    { name: 'Audible', d: ['audible.com', 'audible.co.uk'], w: ['AUDIBLE'], cancel: 'https://www.audible.com/account/overview', cat: 'Books' },
    { name: 'AWS', d: ['aws.com', 'amazonaws.com'], w: ['AWS', 'AMAZON WEB SERVICES'], cancel: 'https://console.aws.amazon.com/billing/home#/account', cat: 'Cloud' },
    { name: 'Cloudflare', d: ['cloudflare.com', 'notify.cloudflare.com'], w: ['CLOUDFLARE'], cancel: 'https://dash.cloudflare.com/?to=/:account/billing/subscriptions', cat: 'Cloud' },
    { name: 'Twilio', d: ['twilio.com'], w: ['TWILIO'], cat: 'Cloud' },
    { name: 'Vapi', d: ['vapi.ai'], w: ['VAPI'], cat: 'AI' },
    { name: 'Manus', d: ['manus.im'], w: ['MANUS'], cat: 'AI' },
    { name: 'Higgsfield', d: ['higgsfield.ai'], w: ['HIGGSFIELD'], cat: 'AI' },
    { name: 'Vercel', d: ['vercel.com'], w: ['VERCEL'], cat: 'Cloud' },
    { name: 'Notion', d: ['notion.so', 'makenotion.com'], w: ['NOTION'], cat: 'Software' },
    { name: 'Duolingo', d: ['duolingo.com'], w: ['DUOLINGO'], cat: 'Apps' },
    { name: 'Amazon Prime', d: [], w: ['AMAZON PRIME', 'PRIME VIDEO'], cat: 'Shopping' },
  ];

  // Companies that bill on behalf of others: the merchant is in the sender name or subject.
  const BILLERS = ['stripe.com', 'paddle.com', 'polar.sh', 'lemonsqueezy.com', 'fastspring.com', 'gumroad.com', 'paypal.com', 'chargebee.com', 'recurly.com', 'payfast.co.za', 'payfast.io', 'peachpayments.com', 'yoco.com'];

  const RX = {
    failed: /payment (?:has )?failed|payment (?:was |has been )?declined|card (?:was |has been )?declined|unable to (?:process|charge)|could(?:n.?t| not) (?:charge|process)|unsuccessful payment|payment (?:was )?unsuccessful|past due|overdue|update your payment/i,
    cancelled: /(?:subscription|membership|plan|account)\b[^.\n]{0,50}?(?:has been |was |is now |is )?(?:cancel+ed|ended|terminated|expired)\b|cancel+ation (?:confirm|request|is complete)|sorry to see you go|you(?:'|’)?ve cancel+ed|you have cancel+ed/i,
    trial: /trial (?:ends|ending|will end|expires|is ending|has ended|has expired|expired|is over|period ends)|your (?:free )?trial\b|(?:\d+|one|two|three|seven) days? (?:left )?(?:in|of) your (?:free )?trial|\d+ day trial has/i,
    renewal: /will (?:auto(?:matically)?[- ]?)?renew|renews? (?:on|soon|in)|upcoming (?:renewal|payment|charge)|auto-?renew|next (?:billing|payment|charge) (?:date|is|on)|will be charged|renewal (?:reminder|notice)/i,
    charge: /\binvoice\b|\breceipt\b|billing statement|payment (?:received|confirm|successful|processed|complete)|thank(?:s| you) for your (?:payment|purchase|order)|you(?:'|’)?ve (?:been )?(?:charged|paid)|you (?:have been |were )?charged|has been charged|order confirm|\brenewed\b|renewal (?:confirm|successful|complete)|debit order|tax invoice|automatic payment|you(?:'|’)?ve sent a payment|payment to\b|purchase confirmed|\bcharged\b|\bpaid\b/i,
    subscription: /subscri|membership|\bplan\b|monthly|annual|yearly|per month|\/\s?mo\b|recurring|renew|billing (?:period|cycle)/i,
    marketing: /webinar|\d+% off|\bsale\b|newsletter|introducing|register now|save your spot|\bsummit\b|what(?:'|’)?s new|new feature|tips (?:for|to)|last chance|don(?:'|’)?t miss|join us|we(?:'|’)?re hiring/i,
    noise: /verify your email|confirm your (?:email|account)|password reset|reset your password|sign[- ]?in (?:code|attempt)|new device signed in|security alert|one-time (?:code|password)|verification code|terms of service|privacy policy|dmarc|report domain/i,
  };

  // ------------------------------------------------------------------ helpers

  function clean(s) {
    return String(s || '')
      .replace(/[\u200b-\u200f\u2028\u2029\u034f\ufeff\u00ad]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function slug(s) {
    return clean(s).toLowerCase().replace(/\.(com|net|org|io|ai|co\.za|co)$/, '').replace(/[^a-z0-9+]+/g, ' ').trim();
  }

  function parseFrom(from) {
    const s = clean(from);
    const m = /^"?([^"<]*?)"?\s*<([^>]+)>$/.exec(s);
    if (m) return { name: m[1].trim(), email: m[2].trim().toLowerCase() };
    return { name: '', email: s.replace(/[<>]/g, '').toLowerCase() };
  }

  function hostOf(email) {
    const at = email.lastIndexOf('@');
    return at < 0 ? '' : email.slice(at + 1).toLowerCase();
  }

  function baseDomain(host) {
    const parts = host.split('.').filter(Boolean);
    if (parts.length > 2 && /^(co|com|org|net|gov|ac|edu)$/.test(parts[parts.length - 2]) && parts[parts.length - 1].length === 2) {
      return parts.slice(-3).join('.');
    }
    return parts.slice(-2).join('.');
  }

  function knownByDomain(host) {
    if (!host) return null;
    for (const k of KNOWN) {
      for (const d of k.d) if (host === d || host.endsWith('.' + d)) return k;
    }
    return null;
  }

  function knownByName(name) {
    const n = slug(name);
    return KNOWN.find((k) => slug(k.name) === n) || null;
  }

  function knownByWords(text) {
    const up = ' ' + String(text || '').toUpperCase().replace(/\s+/g, ' ') + ' ';
    // Longer, more specific words first ("GOOGLE ONE" before "GOOGLE *").
    let best = null, bestLen = 0;
    for (const k of KNOWN) {
      for (const w of k.w) {
        if (w.length > bestLen && up.includes(w)) { best = k; bestLen = w.length; }
      }
    }
    return best;
  }

  function titleCase(s) {
    return s.toLowerCase().replace(/(^|[\s(+&/-])([a-z])/g, (m, a, b) => a + b.toUpperCase());
  }

  function cleanDisplayName(n) {
    return clean(n)
      .replace(/\b(team|billing|support|no-?reply|notifications?|accounts?|payments?|receipts?|invoic(?:e|es|ing)|customer service|service|inc\.?|ltd\.?|llc|pty|gmbh|\(pty\))\b/gi, '')
      .replace(/[|•·,:-]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // ------------------------------------------------------------ text parsing

  const AMOUNT_RXS = [
    // "Total in ZAR: 199.00" (AWS style)
    { rx: /total in ([A-Z]{3})\s*:\s*(\d[\d,\s]*(?:\.\d{1,2})?)/gi, cur: 1, val: 2 },
    // "ZAR 199.00", "USD12.50"
    { rx: /\b(ZAR|USD|EUR|GBP|AUD|CAD|NGN|KES|INR)\s?(\d{1,3}(?:[ ,]\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)(?!\d)/g, cur: 1, val: 2 },
    // "199.00 ZAR"
    { rx: /(\d{1,3}(?:[ ,]\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)\s?(ZAR|USD|EUR|GBP)\b/g, cur: 2, val: 1 },
    // "R199.00", "R 1 299", "$12.03", "€9", "£4.99"
    { rx: /(?<![A-Za-z0-9])(R|\$|€|£)\s?(\d{1,3}(?:[ ,]\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)(?!\d)/g, cur: 1, val: 2 },
  ];
  const SYMBOL = { R: 'ZAR', $: 'USD', '€': 'EUR', '£': 'GBP' };

  function amountsIn(text) {
    const out = [];
    const t = String(text || '');
    for (const a of AMOUNT_RXS) {
      a.rx.lastIndex = 0;
      let m;
      while ((m = a.rx.exec(t))) {
        const raw = m[a.val].replace(/[ ,](?=\d{3}\b)/g, '').replace(/,/g, '');
        const value = parseFloat(raw);
        if (!isFinite(value) || value > 1e6) continue;
        let cur = m[a.cur].toUpperCase();
        cur = SYMBOL[m[a.cur]] || cur;
        if (out.some((o) => o.index === m.index)) continue;
        out.push({ value, currency: cur, index: m.index });
      }
    }
    return out.sort((x, y) => x.index - y.index);
  }

  function pickAmount(text) {
    const all = amountsIn(text);
    if (!all.length) return null;
    const t = String(text);
    let best = null, bestScore = -1;
    for (const a of all) {
      const before = t.slice(Math.max(0, a.index - 45), a.index).toLowerCase();
      let score = 0;
      if (/\btotal\b/.test(before)) score = 4;
      else if (/amount|charged|price|due|paid|payment|cost|billed|renew/.test(before)) score = 3;
      else if (/subtotal|tax|vat|discount|credit|balance|saved|save|off\b/.test(before)) score = 0;
      else score = 1;
      if (score > bestScore) { best = a; bestScore = score; }
    }
    return { value: best.value, currency: best.currency };
  }

  function periodIn(text) {
    const t = String(text || '');
    if (/\b(?:per|a|every|\/)\s?(?:month|mo)\b|\bmonthly\b|month-to-month|billed monthly/i.test(t)) return 'month';
    if (/\b(?:per|a|every|\/)\s?(?:year|yr)\b|\bannual(?:ly)?\b|\byearly\b|billed annually/i.test(t)) return 'year';
    if (/\b(?:per|a|every|\/)\s?(?:week|wk)\b|\bweekly\b/i.test(t)) return 'week';
    if (/\bquarterly\b|per quarter/i.test(t)) return 'quarter';
    return null;
  }

  function cardIn(text) {
    const m = /(?:card|visa|mastercard|account)[^.\n]{0,30}?(?:ending|ends)\s*(?:in|with)?\s*[*x•.\s]*(\d{4})\b/i.exec(String(text || ''));
    return m ? m[1] : null;
  }

  function classify(text) {
    const t = String(text || '');
    if (RX.noise.test(t) && !RX.charge.test(t)) return 'other';
    if (RX.failed.test(t)) return 'failed';
    if (RX.cancelled.test(t)) return 'cancelled';
    const marketing = RX.marketing.test(t);
    if (RX.trial.test(t) && !marketing) return 'trial';
    if (RX.charge.test(t) && !(marketing && !/\binvoice\b|\breceipt\b|charged|paid/i.test(t))) return 'charge';
    if (RX.renewal.test(t) && !marketing) return 'renewal';
    return 'other';
  }

  // ---------------------------------------------------------------- merchant

  function merchantForEmail(from, subject, snippet) {
    const { name: disp, email } = parseFrom(from);
    const host = hostOf(email);
    const text = subject + ' ' + snippet;

    // Google sends receipts for many products from a few addresses.
    if (/(^|\.)google\.com$/.test(host)) {
      if (/google one|googleone/i.test(email + ' ' + text)) return meta(knownByName('Google One'));
      if (/workspace/i.test(email + ' ' + text)) {
        return { name: 'Google Workspace', cancel: 'https://admin.google.com/ac/billing/subscriptions', cat: 'Software' };
      }
      if (/youtube/i.test(text)) return meta(knownByName('YouTube Premium'));
      if (/googleplay|payments-noreply|google play/i.test(email + ' ' + text)) {
        const product = playProduct(text);
        return { name: product ? product + ' (Google Play)' : 'Google Play', cancel: GOOGLE_PLAY, cat: 'App store', store: 'Google Play' };
      }
      return { name: 'Google', cancel: 'https://myaccount.google.com/payments-and-subscriptions', cat: 'Google' };
    }

    const viaMatch = /^(.+?)\s*\(via [^)]+\)$/i.exec(disp);
    if (viaMatch) return byName(viaMatch[1]);

    if (BILLERS.some((b) => host === b || host.endsWith('.' + b))) {
      const fromSubject =
        /(?:receipt|invoice|payment|automatic payment|order)\s+(?:from|to)\s+([^#[(\n]{2,40}?)(?:\s*[#[(-]|\s+for\b|$)/i.exec(subject) ||
        /your ([A-Z][\w .&+'-]{1,30}?) (?:subscription|membership|plan|payment|invoice|receipt|order|trial)\b/.exec(subject);
      if (fromSubject) return byName(fromSubject[1]);
      const n = cleanDisplayName(disp);
      if (n && !/^(stripe|paddle|polar|paypal|gumroad|lemon squeezy|fastspring)$/i.test(n)) return byName(n);
    }

    const k = knownByDomain(host);
    if (k) return meta(k);

    const n = cleanDisplayName(disp);
    if (n && n.length <= 40 && !/@/.test(n)) return byName(n);

    const label = baseDomain(host).split('.')[0] || 'Unknown sender';
    return byName(titleCase(label));
  }

  function playProduct(text) {
    // e.g. "Spotify Premium (Spotify AB) R59.99/month" in a Google Play receipt.
    const m = /([A-Z][\w+'.& -]{1,40}?)\s*\(([^)]{2,40})\)\s*(?:R|\$|€|£|ZAR|USD)\s?\d/.exec(text);
    return m ? clean(m[1]).replace(/^(?:(?:item|items|price|description|product)\s+)+/i, '') || null : null;
  }

  function byName(name) {
    const n = clean(name);
    const k = knownByName(n) || knownByWords(n);
    if (k && slug(k.name).split(' ')[0] === slug(n).split(' ')[0]) return meta(k);
    return { name: n };
  }

  function meta(k) {
    return k ? { name: k.name, cancel: k.cancel || null, cat: k.cat || null } : { name: 'Unknown' };
  }

  // ------------------------------------------------------------------ events

  /**
   * msg: { id, threadId, from, subject, date (ms), snippet, body? }
   * Returns an event, or null when the email says nothing about money or plans.
   */
  function fromEmail(msg) {
    const subject = clean(msg.subject);
    const snippet = clean(msg.snippet);
    const body = clean(msg.body || '').slice(0, 6000);
    const head = subject + ' \n ' + snippet;
    const text = head + (body ? ' \n ' + body : '');
    const kind = classify(head + (body ? ' ' + body.slice(0, 1500) : ''));
    const hasSub = RX.subscription.test(text);
    if (kind === 'other' && !hasSub) return null;
    if (kind === 'other' && (RX.marketing.test(head) || RX.noise.test(head))) return null;
    const m = merchantForEmail(msg.from, subject, snippet);
    const amount = pickAmount(head) || (body ? pickAmount(body) : null);
    const sender = parseFrom(msg.from).email;
    return {
      source: 'gmail',
      key: slug(m.name),
      name: m.name,
      cancel: m.cancel || null,
      cat: m.cat || null,
      store: m.store || null,
      kind,
      date: +msg.date,
      amount,
      period: periodIn(text),
      card: cardIn(text),
      hasSub,
      subject: subject.slice(0, 160),
      id: msg.id || null,
      threadId: msg.threadId || null,
      sender,
    };
  }

  function needsBody(msg) {
    const head = clean(msg.subject) + ' ' + clean(msg.snippet);
    const kind = classify(head);
    return (kind === 'charge' || kind === 'renewal' || kind === 'failed') && !pickAmount(head);
  }

  // ---------------------------------------------------- statements (CSV import)

  function parseCsv(text) {
    const src = String(text || '').replace(/^\ufeff/, '');
    const firstLine = src.split(/\r?\n/).find((l) => l.trim()) || '';
    const delim = [',', ';', '\t'].map((d) => [d, firstLine.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
    const rows = [];
    let row = [], field = '', q = false;
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      if (q) {
        if (c === '"') { if (src[i + 1] === '"') { field += '"'; i++; } else q = false; }
        else field += c;
      } else if (c === '"') q = true;
      else if (c === delim) { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && src[i + 1] === '\n') i++;
        row.push(field); field = '';
        if (row.some((f) => f.trim() !== '')) rows.push(row);
        row = [];
      } else field += c;
    }
    row.push(field);
    if (row.some((f) => f.trim() !== '')) rows.push(row);
    return rows;
  }

  const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };

  function parseDate(s) {
    const t = clean(s);
    let m;
    if ((m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(t))) return Date.UTC(+m[1], +m[2] - 1, +m[3]);
    if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/.exec(t))) {
      // South African statements put the day first.
      let y = +m[3]; if (y < 100) y += 2000;
      let d = +m[1], mo = +m[2];
      if (mo > 12 && d <= 12) { const x = d; d = mo; mo = x; }
      return Date.UTC(y, mo - 1, d);
    }
    if ((m = /^(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})/.exec(t)) && MONTHS[m[2].slice(0, 3).toLowerCase()] != null) {
      return Date.UTC(+m[3], MONTHS[m[2].slice(0, 3).toLowerCase()], +m[1]);
    }
    if ((m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})/.exec(t)) && MONTHS[m[1].slice(0, 3).toLowerCase()] != null) {
      return Date.UTC(+m[3], MONTHS[m[1].slice(0, 3).toLowerCase()], +m[2]);
    }
    const p = Date.parse(t.replace(/\s+(GMT|UTC)[+-]?\d{0,2}:?\d{0,2}$/i, ''));
    return isFinite(p) ? p : NaN;
  }

  function parseMoney(s) {
    const t = clean(s);
    if (!t) return null;
    const cur = /ZAR|\bR\b|R(?=\s?\d)/.test(t) ? 'ZAR' : /USD|\$/.test(t) ? 'USD' : /EUR|€/.test(t) ? 'EUR' : /GBP|£/.test(t) ? 'GBP' : null;
    const neg = /^\(.*\)$/.test(t) || /-\s?(?:R|\$|€|£|[A-Z]{3})?\s?\d|\d\s?-$/.test(t) || /\bDR\b/i.test(t);
    let num = t.replace(/[^\d.,]/g, '');
    if (/,\d{2}$/.test(num) && !/\.\d/.test(num)) num = num.replace(/\./g, '').replace(',', '.');
    num = num.replace(/,/g, '');
    const v = parseFloat(num);
    if (!isFinite(v)) return null;
    return { value: neg ? -v : v, currency: cur };
  }

  const STATEMENT_NOISE = /\b(POS|PURCHASE|PURCH|CARD|DEBIT ORDER|DEBIT|DR|PAYMENT|PMT|ONLINE|INT|INTL|INTERNATIONAL|TRANSACTION|TXN|RECURRING|SUBSCRIPTION|FEE|ACB|MAGTAPE|EFT|REF|VISA|MASTERCARD|CHEQUE|SAVINGS|ZA|ZAF|SOUTH AFRICA|JOHANNESBURG|CAPE TOWN|DURBAN|PRETORIA|SANDTON)\b/g;

  function statementName(desc) {
    const k = knownByWords(desc);
    if (k) return meta(k);
    const words = String(desc || '').toUpperCase()
      .replace(/PAYPAL \*|PP\*|SQ \*|\*/g, ' ')
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/\d+/g, ' ')
      .replace(/[^A-Z&+ ]/g, ' ')
      .replace(STATEMENT_NOISE, ' ')
      .split(/\s+/).filter((w) => w.length > 1);
    const name = titleCase(words.slice(0, 2).join(' ')) || 'Unknown';
    return { name };
  }

  /**
   * Turns a CSV (bank statement or Google Pay export) into charge events.
   * Returns { events, rows, skipped, error }.
   */
  function fromStatement(csvText, label) {
    const rows = parseCsv(csvText);
    const find = (cells, rx) => cells.findIndex((c) => rx.test(clean(c).toLowerCase()));
    let hi = -1, cols = null;
    for (let i = 0; i < Math.min(rows.length, 25); i++) {
      const r = rows[i];
      const date = find(r, /^(transaction )?(date|time)|posting date|^posted|value date/);
      const amount = find(r, /^amount|amount|^debit|debits|^value$|^price|^total/);
      if (date >= 0 && amount >= 0) {
        hi = i;
        cols = {
          date,
          amount,
          debit: find(r, /^debit|debits|money out/),
          desc: find(r, /description|details|narrative|merchant|payee|reference|transaction$/),
          product: find(r, /^product|^item/),
          status: find(r, /^status/),
          currency: find(r, /^currency/),
        };
        break;
      }
    }
    if (hi < 0) return { events: [], rows: 0, skipped: 0, error: 'No date and amount columns found in ' + (label || 'this file') + '.' };

    const parsed = [];
    let skipped = 0;
    for (const r of rows.slice(hi + 1)) {
      const when = parseDate(r[cols.date]);
      if (!isFinite(when)) { skipped++; continue; }
      if (cols.status >= 0 && /refund|cancel|declin|fail|revers|pending/i.test(r[cols.status] || '')) { skipped++; continue; }
      const money = parseMoney(cols.debit >= 0 && clean(r[cols.debit]) ? r[cols.debit] : r[cols.amount]);
      if (!money || money.value === 0) { skipped++; continue; }
      const desc = clean([cols.desc >= 0 ? r[cols.desc] : '', cols.product >= 0 ? r[cols.product] : ''].filter(Boolean).join(' '));
      const currency = (cols.currency >= 0 && /^[A-Z]{3}$/.test(clean(r[cols.currency]))) ? clean(r[cols.currency]) : (money.currency || 'ZAR');
      parsed.push({ when, desc, value: money.value, currency, fromDebit: cols.debit >= 0 && !!clean(r[cols.debit]) });
    }
    // Bank exports show money out as negative numbers; exports of purchases (Google Pay) are all positive.
    const negatives = parsed.filter((p) => p.value < 0).length;
    const outIsNegative = negatives > 0 && negatives >= parsed.length * 0.3;
    const events = [];
    for (const p of parsed) {
      let v = p.value;
      if (!p.fromDebit && outIsNegative) { if (v >= 0) continue; v = -v; }
      v = Math.abs(v);
      const m = statementName(p.desc);
      events.push({
        source: 'statement',
        key: slug(m.name),
        name: m.name,
        cancel: m.cancel || null,
        cat: m.cat || null,
        kind: 'charge',
        date: p.when,
        amount: { value: Math.round(v * 100) / 100, currency: p.currency },
        period: periodIn(p.desc),
        card: null,
        hasSub: /debit order|subscri|recurring|monthly/i.test(p.desc),
        subject: p.desc.slice(0, 160),
        id: null,
        threadId: null,
        sender: label || 'statement',
      });
    }
    return { events, rows: parsed.length, skipped, error: null };
  }

  // ------------------------------------------------------------------ analysis

  function median(xs) {
    const s = xs.slice().sort((a, b) => a - b);
    const n = s.length;
    return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN;
  }

  function cycleFromGap(days) {
    if (days >= 5 && days <= 9) return 'week';
    if (days >= 25 && days <= 36) return 'month';
    if (days >= 80 && days <= 100) return 'quarter';
    if (days >= 170 && days <= 195) return 'half';
    if (days >= 340 && days <= 390) return 'year';
    return null;
  }

  /** Groups events into subscriptions. `now` is a timestamp, for testable dates. */
  function analyze(events, now) {
    now = now || Date.now();
    const groups = new Map();
    for (const e of events) {
      if (!e || !e.key) continue;
      if (!groups.has(e.key)) groups.set(e.key, []);
      groups.get(e.key).push(e);
    }
    const subs = [];
    for (const [key, evs] of groups) {
      evs.sort((a, b) => a.date - b.date);
      const named = evs.find((e) => e.cancel) || evs[evs.length - 1];
      // One charge per day per merchant: receipts and invoices for the same payment collapse.
      const charges = [];
      for (const e of evs) {
        if (e.kind !== 'charge') continue;
        const prev = charges[charges.length - 1];
        if (prev && Math.abs(e.date - prev.date) < 2 * DAY) {
          if (!prev.amount && e.amount) charges[charges.length - 1] = e;
          continue;
        }
        charges.push(e);
      }
      const last = (k) => { for (let i = evs.length - 1; i >= 0; i--) if (evs[i].kind === k) return evs[i]; return null; };
      const lastCharge = charges.length ? charges[charges.length - 1] : null;

      let cycle = null, cycleFrom = null;
      if (charges.length >= 2) {
        const gaps = [];
        for (let i = 1; i < charges.length; i++) gaps.push((charges[i].date - charges[i - 1].date) / DAY);
        cycle = cycleFromGap(median(gaps));
        if (cycle) cycleFrom = 'dates';
      }
      if (!cycle) {
        const hinted = evs.map((e) => e.period).filter(Boolean);
        if (hinted.length) { cycle = hinted[hinted.length - 1]; cycleFrom = 'text'; }
      }

      const withAmount = charges.filter((c) => c.amount).concat(evs.filter((e) => e.kind !== 'charge' && e.amount));
      const amountEvent = charges.slice().reverse().find((c) => c.amount && c.amount.value > 0) ||
        charges.slice().reverse().find((c) => c.amount) || withAmount[withAmount.length - 1] || null;
      const amount = amountEvent ? amountEvent.amount : null;

      const lastFailed = last('failed'), lastCancelled = last('cancelled'), lastTrial = last('trial'), lastRenewal = last('renewal');
      const lastChargeDate = lastCharge ? lastCharge.date : 0;
      let status;
      if (lastCancelled && lastCancelled.date >= lastChargeDate) status = 'cancelled';
      else if (lastFailed && lastFailed.date >= lastChargeDate) status = 'failing';
      else if (lastTrial && !charges.length) status = 'trial';
      else if (charges.length) status = 'active';
      else if (lastRenewal) status = 'active';
      else status = 'unknown';
      if (status === 'active' && lastCharge && cycle && now - lastCharge.date > CYCLE_DAYS[cycle] * 2.2 * DAY) status = 'lapsed';
      if (status === 'active' && lastCharge && !cycle && now - lastCharge.date > 400 * DAY) status = 'lapsed';

      const subWords = evs.some((e) => e.hasSub);
      let confidence;
      if (cycleFrom === 'dates' || (charges.length >= 1 && (cycleFrom === 'text' || lastRenewal))) confidence = 'high';
      else if (charges.length >= 1 && subWords) confidence = 'medium';
      else if (status === 'trial' || status === 'failing' || status === 'cancelled' || lastRenewal) confidence = 'medium';
      else if (charges.length >= 2) confidence = 'medium';
      else if (charges.length === 1) confidence = 'low';
      else continue; // only vague mentions: not a subscription
      if (charges.length >= 2 && cycleFrom !== 'dates' && !subWords && !cycle) confidence = 'low';

      let next = null;
      if ((status === 'active' || status === 'failing') && lastCharge && cycle) {
        next = lastCharge.date + CYCLE_DAYS[cycle] * DAY;
        while (next < now - DAY) next += CYCLE_DAYS[cycle] * DAY;
      }
      if (status === 'trial' && lastTrial) next = null;

      const monthly = amount && cycle ? Math.round(amount.value * PER_MONTH[cycle] * 100) / 100 : null;
      const sources = [...new Set(evs.map((e) => e.source))];
      const cards = evs.map((e) => e.card).filter(Boolean);
      const replyTo = evs.slice().reverse().map((e) => e.sender).find((s) => s && /@/.test(s) && !/no-?reply|do-?not-?reply|notifications?@|notify|mailer|bounce|invoicing@|alerts?@/i.test(s)) || null;

      subs.push({
        key,
        name: named.name,
        cancel: named.cancel || null,
        cat: named.cat || null,
        store: named.store || null,
        status,
        confidence,
        amount,
        cycle,
        cycleFrom,
        monthly,
        lastCharge: lastCharge ? lastCharge.date : null,
        next,
        charges: charges.length,
        card: cards.length ? cards[cards.length - 1] : null,
        sources,
        replyTo,
        lastSeen: evs[evs.length - 1].date,
        events: evs.slice(-12).reverse().map((e) => ({
          date: e.date, kind: e.kind, subject: e.subject, amount: e.amount, threadId: e.threadId, source: e.source,
        })),
      });
    }
    const rank = { failing: 0, trial: 1, active: 2, unknown: 3, lapsed: 4, cancelled: 5 };
    subs.sort((a, b) => (rank[a.status] - rank[b.status]) || ((b.monthly || 0) - (a.monthly || 0)) || (b.lastSeen - a.lastSeen));
    return subs;
  }

  function gmailQueries(days) {
    const base = 'newer_than:' + days + 'd -in:spam -in:trash';
    return [
      base + ' subject:(invoice OR receipt OR "billing statement" OR payment OR renewal OR renew OR renewed OR renews OR subscription OR membership OR trial OR charged OR "debit order" OR "your plan" OR "order confirmation")',
      base + ' -category:promotions {"auto-renew" "automatically renew" "next billing" "billing period" "next payment" "recurring payment" "debit order" "will be charged" "has been charged" "your subscription" "automatic payment"}',
    ];
  }

  function totals(subs, skipKeys) {
    const out = {};
    for (const s of subs) {
      if (skipKeys && skipKeys(s)) continue;
      if (!(s.status === 'active' || s.status === 'failing') || !s.monthly || !s.amount) continue;
      out[s.amount.currency] = (out[s.amount.currency] || 0) + s.monthly;
    }
    return out;
  }

  const api = {
    KNOWN, RX, CYCLE_DAYS, PER_MONTH, GOOGLE_PLAY,
    clean, slug, parseFrom, classify, amountsIn, pickAmount, periodIn, cardIn,
    merchantForEmail, fromEmail, needsBody, parseCsv, parseDate, parseMoney, statementName,
    fromStatement, analyze, gmailQueries, totals,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SubDetect = api;
})(typeof self !== 'undefined' ? self : this);

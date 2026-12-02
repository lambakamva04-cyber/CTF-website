(() => {
  'use strict';

  const D = window.SubDetect;
  const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
  const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
  const MAX_MESSAGES = 1500;
  const MAX_BODIES = 200;
  const DAY = 86400000;
  const KEY = 'subsweep.v1';

  // ------------------------------------------------------------- helpers

  const $ = (s) => document.querySelector(s);
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    return el;
  }
  const read = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } };
  const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };

  function money(a, digits) {
    if (!a) return '—';
    const v = a.value;
    const fixed = (Math.round(v * 100) / 100).toFixed(digits == null ? 2 : digits);
    const [i, f] = fixed.split('.');
    const grouped = i.replace(/\B(?=(\d{3})+(?!\d))/g, a.currency === 'ZAR' ? ' ' : ',');
    const n = f ? grouped + '.' + f : grouped;
    if (a.currency === 'ZAR') return 'R' + n;
    if (a.currency === 'USD') return '$' + n;
    if (a.currency === 'EUR') return '€' + n;
    if (a.currency === 'GBP') return '£' + n;
    return a.currency + ' ' + n;
  }
  const CYCLE_WORD = { week: 'a week', month: 'a month', quarter: 'a quarter', half: 'every 6 months', year: 'a year' };
  const fmtDate = (t) => new Date(t).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: new Date(t).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  const fmtShort = (t) => new Date(t).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: '2-digit' });

  // ---------------------------------------------------------------- state

  // One store per device: Gmail events tagged by account (several accounts can be
  // scanned), imported statement events, and the user's pins and marks.
  const data = Object.assign({ events: [], scans: {}, imports: [], pins: {}, marks: {}, account: null, range: 400 }, read(KEY, {}));
  const save = () => {
    if (!write(KEY, data)) showAlert('This browser would not save the list, so it will be gone after you close the tab. Private browsing does this.');
  };
  let clientId = (window.SUBS_CONFIG && window.SUBS_CONFIG.googleClientId) || read('subsweep.clientId', '');
  let token = null, tokenExpires = 0, tokenClient = null, busy = false;
  let pendingAfterToken = null;
  let subs = [];

  // ------------------------------------------------------------------ auth

  function gisReady(timeoutMs) {
    return new Promise((resolve, reject) => {
      const start = Date.now();
      (function check() {
        if (window.google && google.accounts && google.accounts.oauth2) return resolve();
        if (Date.now() - start > timeoutMs) return reject(new Error('Google sign-in did not load. Check your connection, or turn off an ad blocker for this page.'));
        setTimeout(check, 100);
      })();
    });
  }

  async function signIn(then, chooseAccount) {
    hideAlert();
    if (!clientId) { showSetup(true); return; }
    try { await gisReady(10000); } catch (e) { showAlert(e.message); return; }
    if (!tokenClient) {
      tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: SCOPE,
        callback: onToken,
        error_callback: (err) => {
          busy = false; render();
          if (err && err.type === 'popup_closed') return;
          showAlert(err && err.type === 'popup_failed_to_open'
            ? 'The Google sign-in window was blocked. Allow pop-ups for this page and try again.'
            : 'Google sign-in failed: ' + ((err && (err.message || err.type)) || 'unknown error') + '.');
        },
      });
    }
    pendingAfterToken = then || 'scan';
    tokenClient.requestAccessToken(chooseAccount ? { prompt: 'select_account' } : { prompt: '', hint: data.account || undefined });
  }

  async function onToken(resp) {
    if (!resp || resp.error) {
      const why = resp && resp.error === 'access_denied' ? 'You declined access, so there is nothing to scan.' : 'Google sign-in failed: ' + ((resp && (resp.error_description || resp.error)) || 'unknown error') + '.';
      if (resp && /invalid_client|unauthorized|origin/i.test(resp.error + ' ' + (resp.error_description || ''))) {
        showAlert('Google rejected the Client ID or this address. Check that the client allows ' + location.origin + ' as a JavaScript origin.');
      } else showAlert(why);
      return;
    }
    if (!google.accounts.oauth2.hasGrantedAllScopes(resp, SCOPE)) {
      showAlert('Google did not grant read access to Gmail. Sign in again and tick “View your email messages and settings”.');
      return;
    }
    token = resp.access_token;
    tokenExpires = Date.now() + (Number(resp.expires_in || 3600) - 60) * 1000;
    try {
      const profile = await gmail('/profile');
      data.account = profile.emailAddress;
      save();
    } catch (e) {
      showAlert(e.message);
      return;
    }
    render();
    const next = pendingAfterToken; pendingAfterToken = null;
    if (next === 'scan') scan();
  }

  function signOut() {
    const t = token;
    token = null; tokenExpires = 0;
    if (t && window.google && google.accounts && google.accounts.oauth2) {
      try { google.accounts.oauth2.revoke(t, () => {}); } catch { /* already revoked */ }
    }
    render();
  }

  const signedIn = () => !!token && Date.now() < tokenExpires;

  // ----------------------------------------------------------------- gmail

  class AuthError extends Error {}

  async function gmail(path, params) {
    const url = new URL(API + path);
    for (const [k, v] of Object.entries(params || {})) {
      if (v == null) continue;
      if (Array.isArray(v)) v.forEach((x) => url.searchParams.append(k, x));
      else url.searchParams.set(k, v);
    }
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
      } catch (e) {
        if (attempt < 3) { await sleep(800 * (attempt + 1)); continue; }
        throw new Error('Could not reach Gmail. Check your connection and scan again.');
      }
      if (res.ok) return res.json();
      if (res.status === 401) { token = null; throw new AuthError('Your Google sign-in expired. Sign in again to keep scanning.'); }
      if ((res.status === 429 || res.status >= 500 || res.status === 403) && attempt < 5) {
        const body = res.status === 403 ? await res.text() : '';
        if (res.status === 403 && !/rate|quota|limit/i.test(body)) {
          throw new Error(/has not been used|disabled/i.test(body)
            ? 'The Gmail API is switched off for your Google Cloud project. Enable it (setup step 2) and scan again.'
            : 'Gmail refused the request. Make sure this Gmail address is a test user on your Google Cloud project.');
        }
        await sleep(Math.min(16000, 1000 * 2 ** attempt) + Math.random() * 300);
        continue;
      }
      throw new Error('Gmail error ' + res.status + '. Try the scan again in a minute.');
    }
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function pool(items, size, fn, onDone) {
    let i = 0, done = 0;
    const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
      while (i < items.length) {
        const item = items[i++];
        await fn(item);
        done++;
        if (onDone) onDone(done, items.length);
      }
    });
    await Promise.all(workers);
  }

  const parser = new DOMParser();
  const decodeEntities = (s) => parser.parseFromString('<!doctype html><body>' + s, 'text/html').body.textContent || '';

  function b64(data) {
    const bin = atob(data.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  function bodyText(payload) {
    let plain = '', html = '';
    (function walk(p) {
      if (!p) return;
      const type = p.mimeType || '';
      if (p.body && p.body.data) {
        if (type === 'text/plain') plain += b64(p.body.data) + '\n';
        else if (type === 'text/html') html += b64(p.body.data);
      }
      (p.parts || []).forEach(walk);
    })(payload);
    if (plain.trim()) return plain.slice(0, 20000);
    // An inert document: nothing in it runs or loads.
    if (html) return (parser.parseFromString(html, 'text/html').body.textContent || '').slice(0, 20000);
    return '';
  }

  async function scan() {
    if (busy) return;
    if (!signedIn()) return signIn('scan');
    busy = true; hideAlert(); render();
    const account = data.account;
    try {
      progress('Searching your email', 'Looking for receipts, invoices and renewal notices…', 0.03);
      const ids = new Map();
      for (const q of D.gmailQueries(data.range)) {
        let pageToken;
        do {
          const r = await gmail('/messages', { q, maxResults: 500, pageToken });
          (r.messages || []).forEach((m) => ids.set(m.id, m.threadId));
          pageToken = r.nextPageToken;
          progress('Searching your email', ids.size + ' emails to check so far', 0.08);
        } while (pageToken && ids.size < MAX_MESSAGES);
      }
      const list = [...ids.keys()].slice(0, MAX_MESSAGES);
      const msgs = [];
      await pool(list, 8, async (id) => {
        const m = await gmail('/messages/' + id, { format: 'metadata', metadataHeaders: ['From', 'Subject'] });
        const header = (n) => ((m.payload && m.payload.headers) || []).find((x) => x.name.toLowerCase() === n.toLowerCase());
        msgs.push({
          id: m.id, threadId: m.threadId, date: Number(m.internalDate),
          from: header('From') ? header('From').value : '',
          subject: header('Subject') ? header('Subject').value : '',
          snippet: decodeEntities(m.snippet || ''),
        });
      }, (done, total) => progress('Reading your email', done + ' of ' + total + ' emails', 0.1 + 0.6 * (done / total)));

      // Some senders (AWS, for one) only state the amount in the body.
      const needBody = msgs.filter((m) => D.needsBody(m)).sort((a, b) => b.date - a.date).slice(0, MAX_BODIES);
      await pool(needBody, 6, async (m) => {
        const full = await gmail('/messages/' + m.id, { format: 'full' });
        m.body = bodyText(full.payload);
      }, (done, total) => progress('Reading amounts', done + ' of ' + total + ' receipts', 0.7 + 0.28 * (done / total)));

      const fresh = msgs.map(D.fromEmail).filter(Boolean).map((e) => Object.assign(e, { account }));
      data.events = data.events.filter((e) => !(e.source === 'gmail' && e.account === account)).concat(fresh);
      data.scans[account] = { at: Date.now(), emails: msgs.length, range: data.range };
      save();
      progress('Done', msgs.length + ' emails checked', 1);
    } catch (e) {
      showAlert(e.message);
      if (e instanceof AuthError) token = null;
    } finally {
      busy = false;
      setTimeout(() => { $('#progress').hidden = true; }, 600);
      render();
    }
  }

  function progress(title, detail, fraction) {
    $('#progress').hidden = false;
    $('#progressTitle').textContent = title;
    $('#progressDetail').textContent = detail;
    $('#progressFill').style.width = Math.round(Math.max(0, Math.min(1, fraction)) * 100) + '%';
  }

  // ---------------------------------------------------------------- imports

  async function importFiles(files) {
    hideAlert();
    const notes = [];
    for (const f of files) {
      if (f.size > 8 * 1024 * 1024) { notes.push(f.name + ' is over 8 MB, so it was skipped.'); continue; }
      const text = await f.text();
      const r = D.fromStatement(text, f.name);
      if (r.error) { notes.push(r.error); continue; }
      const id = 'imp' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      r.events.forEach((e) => { e.importId = id; });
      data.events = data.events.concat(r.events);
      data.imports.push({ id, name: f.name, rows: r.rows, charges: r.events.length, at: Date.now() });
    }
    save();
    if (notes.length) showAlert(notes.join(' '));
    render();
  }

  function removeImport(id) {
    data.events = data.events.filter((e) => e.importId !== id);
    data.imports = data.imports.filter((i) => i.id !== id);
    save(); render();
  }

  // ------------------------------------------------------------- user marks

  const markOf = (k) => data.marks[k] || null;
  function setMark(k, status) {
    if (status) data.marks[k] = { status, at: Date.now() };
    else delete data.marks[k];
    save(); render();
  }
  function togglePin(k) {
    if (data.pins[k]) delete data.pins[k]; else data.pins[k] = Date.now();
    save(); render();
  }
  const chargedAfterCancel = (s) => { const m = markOf(s.key); return m && m.status === 'cancelled' && s.lastCharge && s.lastCharge > m.at; };

  // ------------------------------------------------------------------ render

  const openPanels = new Map(); // key -> 'cancel' | 'emails'

  function render() {
    subs = D.analyze(data.events, Date.now());
    renderAccount();
    const hasData = data.events.length > 0 || Object.keys(data.scans).length > 0;
    if (!clientId) $('#setup').hidden = false;
    $('#welcome').hidden = hasData || busy || !clientId;
    renderSummary(hasData);
    renderLists(hasData);
    renderImports();
  }

  function renderAccount() {
    const box = $('#account');
    box.replaceChildren();
    if (signedIn()) {
      box.append(
        h('span', { class: 'who', title: 'Signed in' }, h('i', { class: 'dot' }), h('span', null, data.account)),
        h('button', { class: 'btn small', type: 'button', onclick: signOut }, 'Sign out'),
      );
    } else if (clientId) {
      if (data.account) box.append(h('span', { class: 'who off', title: 'Last account scanned' }, h('i', { class: 'dot' }), h('span', null, data.account)));
      box.append(h('button', { class: 'btn primary small', type: 'button', onclick: () => signIn('none') }, data.account ? 'Sign in' : 'Sign in with Google'));
    }
  }

  function renderSummary(hasData) {
    const box = $('#summary');
    box.hidden = !hasData;
    if (!hasData) return;
    const skip = (s) => { const m = markOf(s.key); return m && (m.status === 'ignored' || m.status === 'cancelled'); };
    const tot = D.totals(subs.filter((s) => s.confidence !== 'low' || data.pins[s.key]), skip);
    const currencies = Object.keys(tot).sort((a, b) => (a === 'ZAR' ? -1 : b === 'ZAR' ? 1 : tot[b] - tot[a]));
    const live = subs.filter((s) => !skip(s) && s.confidence !== 'low' && (s.status === 'active' || s.status === 'failing' || s.status === 'trial'));
    const attention = attentionItems();
    const totals = h('div', { class: 'totals' });
    if (currencies.length) {
      currencies.forEach((c, i) => {
        totals.append(h('div', { class: 'total' }, h('div', { class: 'big' }, money({ value: tot[c], currency: c })), h('div', { class: 'lab' }, i === 0 ? 'a month on subscriptions found' : 'a month, billed in ' + c)));
      });
      const c0 = currencies[0];
      totals.append(h('div', { class: 'total year' }, h('div', { class: 'big' }, money({ value: tot[c0] * 12, currency: c0 }, 0)), h('div', { class: 'lab' }, 'a year at this rate')));
    } else {
      totals.append(h('div', { class: 'total' }, h('div', { class: 'big' }, '—'), h('div', { class: 'lab' }, 'No recurring charges with amounts found yet')));
    }
    const scans = Object.entries(data.scans).sort((a, b) => b[1].at - a[1].at);
    const facts = h('div', { class: 'facts' },
      h('span', null, h('strong', null, String(live.length)), ' active'),
      attention.length ? h('span', null, h('strong', null, String(attention.length)), ' need attention') : null,
      scans.length ? h('span', null, 'Scanned ' + scans.map(([acct, s]) => acct + ' (' + s.emails + ' emails, ' + fmtDate(s.at) + ')').join(', ')) : h('span', null, 'Gmail not scanned yet'),
    );
    const range = h('select', { id: 'range', 'aria-label': 'How far back to scan' },
      h('option', { value: '400', selected: data.range === 400 }, 'Last 13 months'),
      h('option', { value: '730', selected: data.range === 730 }, 'Last 2 years'));
    range.addEventListener('change', () => { data.range = Number(range.value); save(); });
    const scanRow = h('div', { class: 'scanrow' },
      h('button', { class: 'btn primary', type: 'button', disabled: busy || null, onclick: () => scan() }, signedIn() ? (data.scans[data.account] ? 'Scan again' : 'Scan Gmail') : 'Sign in and scan'),
      range,
      signedIn() ? h('button', { class: 'btn', type: 'button', disabled: busy || null, onclick: () => { signOut(); signIn('scan', true); } }, 'Scan another Gmail') : null,
    );
    box.replaceChildren(totals, facts, scanRow);
  }

  function attentionItems() {
    const out = [];
    for (const s of subs) {
      const m = markOf(s.key);
      if (m && m.status === 'ignored') continue;
      if (chargedAfterCancel(s)) out.push({ s, tone: 'bad', text: 'charged ' + money(s.amount) + ' on ' + fmtDate(s.lastCharge) + ', after you marked it cancelled' });
      else if (m && m.status === 'cancelled') continue;
      else if (s.status === 'failing') out.push({ s, tone: 'bad', text: 'a payment failed. Fix the card or cancel it before it retries' });
      else if (s.status === 'trial') out.push({ s, tone: 'warn', text: 'free trial. Cancel now if you won’t pay for it' });
    }
    return out;
  }

  function renderLists(hasData) {
    const pinned = [], active = [], maybe = [], done = [];
    for (const s of subs) {
      const m = markOf(s.key);
      if (m && m.status === 'ignored') { done.push(s); continue; }
      if (data.pins[s.key]) { pinned.push(s); continue; }
      if ((m && m.status === 'cancelled' && !chargedAfterCancel(s)) || s.status === 'cancelled' || s.status === 'lapsed') { done.push(s); continue; }
      if (s.confidence === 'low') { maybe.push(s); continue; }
      active.push(s);
    }
    const att = attentionItems();
    $('#attentionBox').hidden = !att.length;
    $('#attention').replaceChildren(...att.map((a) => h('div', { class: 'att' + (a.tone === 'warn' ? ' warn' : '') },
      h('p', null, h('strong', null, a.s.name), ': ' + a.text + '.'),
      h('button', { class: 'btn small', type: 'button', onclick: () => { openPanels.set(a.s.key, 'cancel'); render(); focusCard(a.s.key); } }, 'Cancel it'))));

    fill('#pinnedBox', '#pinned', pinned, hasData && pinned.length > 0);
    fill('#activeBox', '#active', active, hasData);
    if (hasData && !active.length) $('#active').replaceChildren(h('p', { class: 'empty' }, Object.keys(data.scans).length ? 'No clear subscriptions found. Check the possible ones below, or import a bank statement.' : 'Scan Gmail or import a statement to fill this list.'));
    fill('#maybeBox', '#maybe', maybe, maybe.length > 0);
    $('#maybeCount').textContent = maybe.length ? String(maybe.length) : '';
    fill('#doneBox', '#done', done, done.length > 0);
    $('#doneCount').textContent = done.length ? String(done.length) : '';
  }

  function fill(boxSel, listSel, items, show) {
    $(boxSel).hidden = !show;
    $(listSel).replaceChildren(...items.map(card));
  }

  function focusCard(key) {
    const el = document.querySelector('.sub[data-key="' + CSS.escape(key) + '"]');
    if (!el) return;
    el.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1200);
  }

  function statusChip(s) {
    const m = markOf(s.key);
    if (m && m.status === 'ignored') return h('span', { class: 'chip' }, 'Hidden: not a subscription');
    if (chargedAfterCancel(s)) return h('span', { class: 'chip bad' }, 'Charged after you cancelled');
    if (m && m.status === 'cancelled') return h('span', { class: 'chip' }, 'You cancelled it ' + fmtDate(m.at));
    switch (s.status) {
      case 'failing': return h('span', { class: 'chip bad' }, 'Payment failing');
      case 'trial': return h('span', { class: 'chip warn' }, 'Free trial');
      case 'active': return h('span', { class: 'chip good' }, m && m.status === 'keep' ? 'Active, keeping' : 'Active');
      case 'lapsed': return h('span', { class: 'chip' }, 'No recent charge');
      case 'cancelled': return h('span', { class: 'chip' }, 'Cancelled');
      default: return h('span', { class: 'chip' }, 'Unclear');
    }
  }

  function card(s) {
    const m = markOf(s.key);
    const tone = chargedAfterCancel(s) || (s.status === 'failing' && !(m && m.status === 'cancelled')) ? 'bad' : s.status === 'trial' && !m ? 'warn' : null;
    const sources = s.sources.map((x) => (x === 'gmail' ? 'Gmail' : 'Statement')).join(' + ');
    const metaBits = [s.cat, sources, s.card ? 'card ending ' + s.card : null].filter(Boolean).join(' · ');
    const perCycle = s.amount ? (s.cycle ? CYCLE_WORD[s.cycle] : (s.charges > 1 ? 'per charge' : 'last charge')) : (s.status === 'trial' ? 'trial' : 'amount not found');

    const facts = h('div', { class: 'facts-row' },
      statusChip(s),
      s.lastCharge ? h('span', null, 'Last charged ' + fmtDate(s.lastCharge)) : null,
      s.next && !(m && (m.status === 'cancelled' || m.status === 'ignored')) ? h('span', null, 'Next about ' + fmtDate(s.next)) : null,
      h('span', null, s.charges + (s.charges === 1 ? ' charge' : ' charges') + ' found'),
      s.monthly && s.cycle !== 'month' ? h('span', null, '≈ ' + money({ value: s.monthly, currency: s.amount.currency }) + ' a month') : null,
      s.confidence === 'low' ? h('span', null, 'Not sure this repeats') : null,
    );

    const open = openPanels.get(s.key);
    const toggle = (what) => { openPanels.get(s.key) === what ? openPanels.delete(s.key) : openPanels.set(s.key, what); render(); focusCard(s.key); };
    const actions = h('div', { class: 'sub-actions' },
      h('button', { class: 'btn small', type: 'button', 'aria-pressed': String(!!data.pins[s.key]), onclick: () => togglePin(s.key) }, data.pins[s.key] ? '★ Pinned' : '☆ Pin'),
      m && m.status === 'ignored'
        ? h('button', { class: 'btn small', type: 'button', onclick: () => setMark(s.key, null) }, 'Show again')
        : h('button', { class: 'btn small', type: 'button', 'aria-expanded': String(open === 'cancel'), onclick: () => toggle('cancel') }, m && m.status === 'cancelled' ? 'Cancel steps' : 'Cancel…'),
      h('button', { class: 'btn small', type: 'button', 'aria-expanded': String(open === 'emails'), onclick: () => toggle('emails') }, 'Evidence (' + s.events.length + ')'),
      !(m && m.status) ? h('button', { class: 'btn small', type: 'button', onclick: () => setMark(s.key, 'keep') }, 'Keep') : null,
      !(m && m.status === 'ignored') ? h('button', { class: 'btn small', type: 'button', onclick: () => setMark(s.key, 'ignored') }, 'Not a subscription') : null,
      m && (m.status === 'keep' || m.status === 'cancelled') ? h('button', { class: 'btn small', type: 'button', onclick: () => setMark(s.key, null) }, 'Undo') : null,
    );

    const el = h('article', { class: 'sub', 'data-key': s.key, 'data-tone': tone },
      h('div', { class: 'sub-main' },
        h('div', { class: 'sub-id' },
          h('span', { class: 'mark', 'aria-hidden': 'true' }, (s.name.match(/[A-Za-z0-9]/) || ['?'])[0].toUpperCase()),
          h('div', null, h('h3', null, s.name), h('p', { class: 'meta' }, metaBits))),
        h('div', { class: 'sub-money' }, h('strong', null, money(s.amount)), h('span', null, perCycle))),
      facts,
      actions,
    );
    if (open === 'cancel') el.append(cancelBox(s));
    if (open === 'emails') el.append(evidence(s));
    return el;
  }

  function gmailLink(threadId, account) {
    return 'https://mail.google.com/mail/?authuser=' + encodeURIComponent(account || data.account || '') + '#all/' + encodeURIComponent(threadId);
  }

  function cancelBox(s) {
    const m = markOf(s.key);
    const latest = s.events.find((e) => e.threadId);
    const latestAccount = latest ? (data.events.find((e) => e.threadId === latest.threadId) || {}).account : null;
    const searchUrl = 'https://www.google.com/search?q=' + encodeURIComponent('how to cancel ' + s.name + ' subscription');
    const subject = 'Cancel my ' + s.name + ' subscription';
    const body = 'Hello,\n\nPlease cancel my ' + s.name + ' subscription for the account ' + (latestAccount || data.account || '[your email]') +
      ' with immediate effect, and stop all future charges' + (s.card ? ' to my card ending ' + s.card : '') +
      '.\n\nPlease confirm the cancellation in writing.\n\nThank you.';
    const compose = 'https://mail.google.com/mail/?authuser=' + encodeURIComponent(latestAccount || data.account || '') +
      '&view=cm&fs=1&to=' + encodeURIComponent(s.replyTo || '') + '&su=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
    const steps = h('ol', null,
      h('li', null,
        h('p', null, s.cancel ? 'Cancel on their site. This goes straight to the page.' : 'Find their cancel page.'),
        h('a', { class: 'btn primary small', href: s.cancel || searchUrl, target: '_blank', rel: 'noopener' },
          s.cancel ? (s.store === 'Google Play' ? 'Open Google Play subscriptions' : 'Open ' + s.name + ' cancel page') : 'Search how to cancel ' + s.name)),
      latest ? h('li', null,
        h('p', null, 'Or use the link in their latest email. Billing emails usually have a “manage” or “cancel” link.'),
        h('a', { class: 'btn small', href: gmailLink(latest.threadId, latestAccount), target: '_blank', rel: 'noopener' }, 'Open latest email')) : null,
      h('li', null,
        h('p', null, s.replyTo ? 'No cancel button? Email them. The message is written for you in Gmail.' : 'No cancel button? Email their support. The message is written for you; add their address.'),
        h('a', { class: 'btn small', href: compose, target: '_blank', rel: 'noopener' }, 'Write cancellation email')),
      h('li', null,
        h('p', null, m && m.status === 'cancelled' ? 'Marked cancelled on ' + fmtDate(m.at) + '. A later scan flags it if they charge you again.' : 'Done? Mark it, and a later scan flags it if they charge you again.'),
        m && m.status === 'cancelled'
          ? h('button', { class: 'btn small', type: 'button', onclick: () => setMark(s.key, null) }, 'Undo')
          : h('button', { class: 'btn small', type: 'button', onclick: () => { setMark(s.key, 'cancelled'); openPanels.delete(s.key); render(); } }, 'I’ve cancelled it')),
    );
    return h('div', { class: 'cancel-box' }, steps,
      h('p', { class: 'hint' }, 'If they keep charging after you cancel, ask your bank to stop the debit order or block the merchant on your card.'));
  }

  function evidence(s) {
    return h('ul', { class: 'evidence' }, s.events.map((e) => {
      const what = { charge: 'Charge', failed: 'Payment failed', cancelled: 'Cancelled', trial: 'Trial', renewal: 'Renewal notice', other: 'Mention' }[e.kind] || e.kind;
      const account = e.threadId ? (data.events.find((x) => x.threadId === e.threadId) || {}).account : null;
      return h('li', null,
        h('span', { class: 'd' }, fmtShort(e.date)),
        h('span', { class: 's' }, e.threadId
          ? h('a', { href: gmailLink(e.threadId, account), target: '_blank', rel: 'noopener' }, e.subject || what)
          : (e.subject || what), ' ', h('span', { class: 'hint' }, '· ' + what)),
        h('span', { class: 'a' }, e.amount ? money(e.amount) : ''));
    }));
  }

  function renderImports() {
    $('#imports').replaceChildren(...data.imports.map((i) => h('li', null,
      h('span', null, i.name + ' · ' + i.charges + ' charges read · ' + fmtDate(i.at)),
      h('button', { class: 'linkbtn', type: 'button', onclick: () => removeImport(i.id) }, 'Remove'))));
  }

  // ------------------------------------------------------------- messages

  function showAlert(msg) { const a = $('#alert'); a.textContent = msg; a.hidden = false; }
  function hideAlert() { $('#alert').hidden = true; }

  function showSetup(show) {
    $('#setup').hidden = !show;
    if (show) { $('#clientId').value = clientId || ''; $('#setup').scrollIntoView({ block: 'start' }); }
  }

  // ------------------------------------------------------------------ boot

  $('#originText').textContent = location.origin;
  $('#copyOrigin').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(location.origin); $('#copyOrigin').textContent = 'Copied'; }
    catch { const r = document.createRange(); r.selectNodeContents($('#originText')); getSelection().removeAllRanges(); getSelection().addRange(r); }
  });
  $('#clientForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('#clientId').value.trim();
    if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(v)) {
      $('#clientNote').textContent = 'That does not look like a Google Client ID. It ends in .apps.googleusercontent.com.';
      return;
    }
    clientId = v; tokenClient = null;
    write('subsweep.clientId', v);
    $('#setup').hidden = true;
    render();
  });
  $('#signInBig').addEventListener('click', () => signIn('scan'));
  $('#csvInput').addEventListener('change', (e) => { const files = [...e.target.files]; e.target.value = ''; if (files.length) importFiles(files); });
  $('#forget').addEventListener('click', () => {
    const b = $('#forget');
    if (b.dataset.confirm !== '1') { b.dataset.confirm = '1'; b.textContent = 'Press again to delete the list, pins and imports on this device'; return; }
    try { localStorage.removeItem(KEY); } catch { /* nothing stored */ }
    Object.assign(data, { events: [], scans: {}, imports: [], pins: {}, marks: {}, account: null });
    b.dataset.confirm = ''; b.textContent = 'Delete everything stored on this device';
    signOut();
  });
  $('#changeClient').addEventListener('click', () => showSetup(true));

  render();
})();

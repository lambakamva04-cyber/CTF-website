// Reviews left on the website: the approved list with the average out of 5.
// New reviews go to OMG's Google Business Profile (the buttons in index.html),
// so there is no form here any more.
//
// Every name and comment is put on the page as text, never as HTML.

import { formatMonth } from './catalog.js';

/** Reviews are rated out of this many stars (the Worker checks the same). */
const MAX_STARS = 5;

const section = document.getElementById('reviews');
if (section) setUp(section);

function setUp(section) {
  document.getElementById('rv-app').hidden = false;
  const $ = (id) => document.getElementById(id);
  const el = { summary: $('rv-summary'), list: $('rv-list'), more: $('rv-more'), note: $('rv-list-note') };
  let page = Number(el.list.dataset.page) || 0; // the Worker may have written page 1 already
  let loading = false;

  const SVG = 'http://www.w3.org/2000/svg';
  function starRow(value, label) {
    const row = document.createElement('span');
    row.className = 'rv-starrow';
    row.setAttribute('role', 'img');
    row.setAttribute('aria-label', label);
    for (let i = 1; i <= MAX_STARS; i += 1) {
      const fill = Math.max(0, Math.min(1, value - (i - 1)));
      const star = document.createElementNS(SVG, 'svg');
      star.setAttribute('class', 'rv-star');
      star.setAttribute('viewBox', '0 0 24 24');
      star.setAttribute('aria-hidden', 'true');
      const back = document.createElementNS(SVG, 'use');
      back.setAttribute('href', '#i-star');
      back.setAttribute('class', 'rv-star-back');
      star.append(back);
      if (fill > 0) {
        const id = `rv-clip-${Math.random().toString(36).slice(2)}`;
        const clip = document.createElementNS(SVG, 'clipPath');
        clip.setAttribute('id', id);
        const rect = document.createElementNS(SVG, 'rect');
        rect.setAttribute('width', String(24 * fill));
        rect.setAttribute('height', '24');
        clip.append(rect);
        const front = document.createElementNS(SVG, 'use');
        front.setAttribute('href', '#i-star');
        front.setAttribute('class', 'rv-star-front');
        front.setAttribute('clip-path', `url(#${id})`);
        star.append(clip, front);
      }
      row.append(star);
    }
    return row;
  }

  function renderSummary(data) {
    el.summary.replaceChildren();
    if (!data.count) {
      const empty = document.createElement('p');
      empty.className = 'rv-empty';
      empty.textContent = "OMG's client reviews are on Google. Had your glam done by Asanda? Leave yours there.";
      el.summary.append(empty);
      return;
    }
    const score = document.createElement('span');
    score.className = 'rv-score';
    score.textContent = data.average.toFixed(1);
    const out = document.createElement('span');
    out.className = 'rv-outof';
    out.textContent = `out of ${MAX_STARS}, from ${data.count} ${data.count === 1 ? 'review' : 'reviews'}`;
    el.summary.append(score, starRow(data.average, `Average ${data.average.toFixed(1)} out of ${MAX_STARS} stars`), out);
  }

  function card(review) {
    const item = document.createElement('li');
    item.className = 'rv-card';
    const head = document.createElement('div');
    head.className = 'rv-card-head';
    const name = document.createElement('strong');
    name.textContent = review.name;
    const when = document.createElement('span');
    when.className = 'rv-date';
    when.textContent = formatMonth(String(review.date).slice(0, 7));
    head.append(name, when);
    const comment = document.createElement('p');
    comment.className = 'rv-comment';
    comment.textContent = review.comment;
    item.append(head, starRow(review.rating, `${review.rating} out of ${MAX_STARS} stars`), comment);
    return item;
  }

  async function loadMore() {
    if (loading) return;
    loading = true;
    el.more.disabled = true;
    el.note.hidden = true;
    try {
      const res = await fetch(`/api/reviews?page=${page + 1}`, { headers: { accept: 'application/json' } });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || !data.ok) throw new Error((data && data.message) || 'Reviews could not be loaded just now.');
      page = data.page;
      if (page === 1) renderSummary(data);
      el.list.append(...data.reviews.map(card));
      el.more.hidden = !data.hasMore;
    } catch (error) {
      el.note.hidden = false;
      el.note.textContent = error.message;
    } finally {
      loading = false;
      el.more.disabled = false;
    }
  }
  el.more.addEventListener('click', loadMore);

  if (page) {
    el.more.hidden = el.list.dataset.more !== 'true';
  } else if ('IntersectionObserver' in window) {
    const watcher = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        watcher.disconnect();
        loadMore();
      }
    }, { rootMargin: '600px 0px' });
    watcher.observe(section);
  } else {
    loadMore();
  }
}

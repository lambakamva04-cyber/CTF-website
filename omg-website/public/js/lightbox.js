/* The photo viewer for "the glam". Tap a photo and it grows out of its own
   place in the gallery to full size, over a dimmed page. A swipe, the arrow
   keys or the side buttons move between the photos of that slide; past the
   first or last one the photo stretches and springs back. Escape, the close
   button, a tap beside the photo or the phone's back button closes it, and
   the photo shrinks back into its place.

   Without this script (or without <dialog>), the photos simply stay as they
   are in the page. */
(function () {
  var looks = document.querySelector('.looks');
  if (!looks || typeof HTMLDialogElement !== 'function') return;
  var shots = [].slice.call(looks.querySelectorAll('img.shot'));
  if (!shots.length) return;

  var calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  var EASE = 'cubic-bezier(.2, .8, .2, 1)';
  var list = [], index = 0, closing = false, inHistory = false, drag = null, dragged = false;

  function make(tag, className, attrs) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    Object.keys(attrs || {}).forEach(function (key) { node.setAttribute(key, attrs[key]); });
    return node;
  }
  function icon(name) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    var use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    use.setAttribute('href', '#' + name);
    svg.appendChild(use);
    return svg;
  }

  // ---- the viewer -------------------------------------------------------------
  var dialog = make('dialog', 'lightbox', { 'aria-label': 'Photo viewer' });
  var closeButton = make('button', 'lb-close', { type: 'button', 'aria-label': 'Close' });
  var prev = make('button', 'lb-nav lb-prev', { type: 'button', 'aria-label': 'Previous photo' });
  var next = make('button', 'lb-nav lb-next', { type: 'button', 'aria-label': 'Next photo' });
  var count = make('p', 'lb-count', { 'aria-live': 'polite' });
  var stage = make('div', 'lb-stage');
  var big = make('img', 'lb-img', { alt: '', draggable: 'false', decoding: 'async' });
  var caption = make('p', 'lb-caption', { 'aria-hidden': 'true' });
  closeButton.appendChild(icon('i-close'));
  prev.appendChild(icon('i-arrow'));
  next.appendChild(icon('i-arrow'));
  // The big photo joins the page only when the viewer first opens, so the page
  // never holds an image without a file and a description (search engines flag one).
  // The close button comes first, so it is where focus lands when the viewer opens.
  [closeButton, count, stage, prev, next, caption].forEach(function (node) { dialog.appendChild(node); });
  document.body.appendChild(dialog);

  // Each photo in the gallery becomes a button that opens the viewer.
  shots.forEach(function (img) {
    var button = make('button', 'shot-open', { type: 'button', 'aria-haspopup': 'dialog', 'aria-label': 'View larger: ' + img.alt });
    img.parentNode.insertBefore(button, img);
    button.appendChild(img);
    button.addEventListener('click', function () { open(img); });
  });

  // The largest file in a photo's srcset (the small one is what the gallery shows).
  function largest(img) {
    var best = img.getAttribute('src'), bestWidth = 0;
    (img.getAttribute('srcset') || '').split(',').forEach(function (part) {
      var bits = part.trim().split(/\s+/), width = parseInt(bits[1], 10);
      if (bits[0] && width > bestWidth) { bestWidth = width; best = bits[0]; }
    });
    return best;
  }

  // Size the big photo to fit the stage, from the width and height written on
  // the gallery photo, so it is the right size before the large file arrives.
  function fit() {
    var thumb = list[index];
    var width = Number(thumb.getAttribute('width')) || thumb.naturalWidth || 1;
    var height = Number(thumb.getAttribute('height')) || thumb.naturalHeight || 1;
    var room = stage.getBoundingClientRect();
    var scale = Math.min(room.width / width, room.height / height, 1);
    big.style.width = Math.round(width * scale) + 'px';
    big.style.height = Math.round(height * scale) + 'px';
  }

  function show(i) {
    index = i;
    var thumb = list[i];
    fit();
    // The gallery's own small copy shows at once underneath while the large one loads.
    var small = (thumb.currentSrc || '').replace(/["\\\n]/g, '');
    big.style.backgroundImage = small ? 'url("' + small + '")' : '';
    big.style.backgroundSize = 'cover';
    big.src = largest(thumb);
    big.alt = thumb.alt;
    caption.textContent = thumb.alt;
    count.textContent = (i + 1) + ' of ' + list.length;
    prev.disabled = i === 0;
    next.disabled = i === list.length - 1;
    // The photos either side are fetched now, so the next swipe shows a sharp photo at once.
    [i - 1, i + 1].forEach(function (j) { if (list[j]) new Image().src = largest(list[j]); });
  }

  function chrome(from, to, duration) {
    [closeButton, prev, next, count, caption].forEach(function (node) {
      node.animate([{ opacity: from }, { opacity: to }], { duration: duration, easing: 'ease-out', fill: 'both' });
    });
    try {
      dialog.animate([{ opacity: from }, { opacity: to }], { duration: duration + 60, easing: 'ease-out', fill: 'both', pseudoElement: '::backdrop' });
    } catch (e) { /* no backdrop animation in this browser: it simply appears */ }
  }

  // The transform that puts the big photo exactly over a gallery photo.
  function over(thumb) {
    var a = thumb.getBoundingClientRect(), b = big.getBoundingClientRect();
    if (!a.width || !b.width) return null;
    var dx = a.left + a.width / 2 - (b.left + b.width / 2);
    var dy = a.top + a.height / 2 - (b.top + b.height / 2);
    return 'translate(' + dx + 'px, ' + dy + 'px) scale(' + a.width / b.width + ', ' + a.height / b.height + ')';
  }

  function open(img) {
    if (dialog.open) return;
    var panel = img.closest('.looks-panel') || looks;
    list = [].slice.call(panel.querySelectorAll('img.shot'));
    if (!big.parentNode) stage.appendChild(big);
    dialog.showModal();
    document.documentElement.classList.add('has-lightbox');
    show(Math.max(0, list.indexOf(img)));
    // One history entry, so the phone's back button closes the viewer instead of leaving the page.
    try { history.pushState({ omgViewer: true }, ''); inHistory = true; } catch (e) { inHistory = false; }
    if (calm.matches) return;
    var from = over(img);
    if (!from) return;
    img.style.visibility = 'hidden'; // the same photo grows, not a copy of it
    big.animate([{ transform: from, borderRadius: '20px' }, { transform: 'none', borderRadius: '14px' }], { duration: 380, easing: EASE });
    chrome(0, 1, 260);
  }

  function close(fromHistory) {
    if (!dialog.open || closing) return;
    closing = true;
    var thumb = list[index];
    if (inHistory && !fromHistory) { inHistory = false; history.back(); }
    if (fromHistory) inHistory = false;
    function done() {
      shots.forEach(function (shot) { shot.style.visibility = ''; });
      dialog.close();
      document.documentElement.classList.remove('has-lightbox');
      // Finished animations hold their last frame ("fill"): clear them all for next time.
      (dialog.getAnimations ? dialog.getAnimations({ subtree: true }) : []).forEach(function (a) { a.cancel(); });
      closing = false;
      if (thumb && thumb.parentNode) thumb.parentNode.focus({ preventScroll: true });
    }
    if (calm.matches) { done(); return; }
    var a = thumb.getBoundingClientRect();
    var onScreen = a.width && a.bottom > 0 && a.top < window.innerHeight;
    var to = onScreen ? over(thumb) : null;
    chrome(1, 0, 200);
    var shrink;
    if (to) {
      shots.forEach(function (shot) { shot.style.visibility = shot === thumb ? 'hidden' : ''; });
      shrink = big.animate([{ transform: 'none' }, { transform: to, borderRadius: '20px' }], { duration: 320, easing: EASE, fill: 'forwards' });
    } else {
      shrink = big.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.94)' }], { duration: 220, easing: 'ease-in', fill: 'forwards' });
    }
    shrink.finished.then(done, done);
  }

  // ---- moving between photos ----------------------------------------------------
  // Past the first or last photo it follows the finger less and less, like a
  // stretched rubber band, and springs back when let go.
  function rubber(distance, size) {
    var pull = (1 - 1 / (Math.abs(distance) * 0.55 / size + 1)) * size;
    return distance < 0 ? -pull : pull;
  }

  function springBack(fromX) {
    big.style.transform = '';
    if (calm.matches || !fromX) return;
    big.animate([{ transform: 'translateX(' + fromX + 'px)' }, { transform: 'none' }], { duration: 420, easing: 'cubic-bezier(.2, .9, .25, 1.15)' });
  }

  function go(step, fromX) {
    var target = index + step;
    if (!list[target]) {
      // Nothing further this way: a short stretch and spring back says so.
      if (!calm.matches && !fromX) {
        big.animate([{ transform: 'none' }, { transform: 'translateX(' + (-step * 18) + 'px)' }, { transform: 'none' }], { duration: 320, easing: 'ease-out' });
      } else {
        springBack(fromX);
      }
      return;
    }
    big.style.transform = '';
    if (calm.matches) { show(target); return; }
    var width = stage.getBoundingClientRect().width;
    var out = big.animate([{ transform: 'translateX(' + (fromX || 0) + 'px)', opacity: 1 }, { transform: 'translateX(' + (-step * width * 0.6) + 'px)', opacity: 0 }], { duration: 170, easing: 'ease-in', fill: 'forwards' });
    out.finished.then(function () {
      out.cancel();
      show(target);
      big.animate([{ transform: 'translateX(' + (step * width * 0.4) + 'px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 260, easing: EASE });
    }, function () {});
  }

  closeButton.addEventListener('click', function () { close(false); });
  prev.addEventListener('click', function () { go(-1); });
  next.addEventListener('click', function () { go(1); });
  dialog.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
    if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
  });
  // Escape: close with the same animation, and take the history entry back off.
  dialog.addEventListener('cancel', function (e) { e.preventDefault(); close(false); });
  // A tap beside the photo closes the viewer (but not the end of a swipe).
  dialog.addEventListener('click', function (e) {
    if (dragged) { dragged = false; return; }
    if (e.target === dialog || e.target === stage) close(false);
  });
  window.addEventListener('popstate', function () { if (dialog.open && !closing) close(true); });
  window.addEventListener('resize', function () { if (dialog.open) fit(); });

  // Swipe, with the photo following the finger. Pinch-zoom is left to the browser.
  stage.addEventListener('pointerdown', function (e) {
    if (drag) { springBack(drag.dx); drag = null; return; } // a second finger: a pinch, not a swipe
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (window.visualViewport && window.visualViewport.scale > 1.01) return; // zoomed in: the finger pans
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, moving: false };
  });
  stage.addEventListener('pointermove', function (e) {
    if (!drag || e.pointerId !== drag.id) return;
    var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moving) {
      if (Math.abs(dy) > 14 && Math.abs(dy) > Math.abs(dx)) { drag = null; return; }
      if (Math.abs(dx) < 8) return;
      drag.moving = true;
      try { stage.setPointerCapture(e.pointerId); } catch (err) { /* already released */ }
    }
    var atEdge = (dx > 0 && index === 0) || (dx < 0 && index === list.length - 1);
    drag.dx = atEdge ? rubber(dx, stage.getBoundingClientRect().width) : dx;
    big.style.transform = 'translateX(' + drag.dx + 'px)';
  });
  function release(e) {
    if (!drag || e.pointerId !== drag.id) return;
    var d = drag;
    drag = null;
    if (!d.moving) return;
    dragged = true;
    setTimeout(function () { dragged = false; }, 50);
    var step = d.dx < -60 ? 1 : d.dx > 60 ? -1 : 0;
    if (step && list[index + step] && e.type === 'pointerup') go(step, d.dx);
    else springBack(d.dx);
  }
  stage.addEventListener('pointerup', release);
  stage.addEventListener('pointercancel', release);
})();

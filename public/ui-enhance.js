// TasteBox UI enhancements: loading skeletons, scroll-reveal animations, image fade-in,
// header shadow on scroll and loading state for submit buttons. Pure progressive enhancement:
// if anything here fails the app still works.
(function () {
  'use strict';
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var main = document.getElementById('mainView');

  /* ---- 1. Skeleton placeholder while the first view loads ---- */
  function skeletonHtml() {
    var cards = '';
    for (var i = 0; i < 8; i++) {
      cards += '<div class="sk-card"><div class="skeleton sk-img"></div><div class="sk-body">' +
        '<div class="skeleton sk-line w80"></div><div class="skeleton sk-line w60"></div>' +
        '<div class="skeleton sk-line w40"></div></div></div>';
    }
    return '<div class="sk-wrap" aria-hidden="true"><div class="skeleton sk-hero"></div>' +
      '<div class="sk-row"><div class="skeleton sk-chip"></div><div class="skeleton sk-chip"></div><div class="skeleton sk-chip"></div><div class="skeleton sk-chip"></div></div>' +
      '<div class="sk-grid">' + cards + '</div></div>';
  }
  var box = main && main.querySelector('.loading-box');
  if (box) box.insertAdjacentHTML('afterend', skeletonHtml());

  /* ---- 2. Scroll reveal for cards ---- */
  var io = null;
  if ('IntersectionObserver' in window && !reduce) {
    io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
      });
    }, { rootMargin: '0px 0px -6% 0px', threshold: 0.05 });
  }
  var REVEAL = '.dish-card2, .rest-card, .offer-card, .card';
  function enhance(root) {
    var nodes = root.querySelectorAll ? root.querySelectorAll(REVEAL + ', img') : [];
    var n = 0;
    nodes.forEach(function (el) {
      if (el.tagName === 'IMG') {
        if (!el.complete && !el.dataset.fx) {
          el.dataset.fx = '1';
          el.classList.add('img-loading');
          var done = function () { el.classList.remove('img-loading'); };
          el.addEventListener('load', done, { once: true });
          el.addEventListener('error', done, { once: true });
        }
        return;
      }
      if (el.dataset.fx) return;
      el.dataset.fx = '1';
      if (!io) return;
      el.classList.add('reveal');
      el.style.setProperty('--stagger', Math.min(n++ % 8, 7) * 45 + 'ms');
      io.observe(el);
    });
  }
  if (main && 'MutationObserver' in window) {
    var pending = false;
    new MutationObserver(function () {
      if (pending) return;
      pending = true;
      requestAnimationFrame(function () {
        pending = false;
        var sk = main.querySelector('.sk-wrap');
        if (sk && main.children.length > 2) sk.remove();
        enhance(main);
      });
    }).observe(main, { childList: true, subtree: true });
    enhance(main);
  }
  // Safety: never leave skeletons on screen
  setTimeout(function () { var sk = document.querySelector('.sk-wrap'); if (sk && main && main.children.length > 2) sk.remove(); }, 8000);

  /* ---- 3. Header shadow on scroll ---- */
  var bar = document.querySelector('.topbar');
  if (bar) {
    var tick = false;
    window.addEventListener('scroll', function () {
      if (tick) return; tick = true;
      requestAnimationFrame(function () { bar.classList.toggle('is-scrolled', window.scrollY > 6); tick = false; });
    }, { passive: true });
  }

  /* ---- 4. Submit buttons show a spinner while their form is busy ---- */
  document.addEventListener('submit', function (ev) {
    var btn = ev.target && ev.target.querySelector && ev.target.querySelector('button[type="submit"]');
    if (!btn || btn.classList.contains('is-loading')) return;
    btn.classList.add('is-loading');
    setTimeout(function () { btn.classList.remove('is-loading'); }, 1800);
  }, true);

  /* ---- 5. Smooth view change when the main area is rebuilt ---- */
  if (main && !reduce) {
    var last = '';
    new MutationObserver(function () {
      var key = (main.firstElementChild && main.firstElementChild.className) || '';
      if (key !== last) { last = key; main.classList.remove('view-enter'); void main.offsetWidth; main.classList.add('view-enter'); }
    }).observe(main, { childList: true });
  }
})();

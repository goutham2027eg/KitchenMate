/**
 * Kitchen Mate — React Bits Vanilla Port Engine
 * Faithful vanilla JS ports of components from DavidHDev/react-bits:
 *   - Magnet         (Animations/Magnet — uses CSS `translate`, never fights `transform`!)
 *   - SpotlightCard  (Components/SpotlightCard — Gaussian border illumination)
 *   - BlurText       (TextAnimations/BlurText — word-by-word de-blur reveal)
 *   - CountUp        (TextAnimations/CountUp — exact damped spring roll-up)
 *   - StarBorder     (Animations/StarBorder — tags key hero/AI cards)
 */
(function () {
  'use strict';

  var reducedMotion =
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function fxActive() {
    return !reducedMotion;
  }

  /* ======================================================================
   * 1. MAGNET (Animations/Magnet)
   *    Uses CSS `translate` property so it never fights liquid_glass.js `transform`!
   * ====================================================================== */

  var MagnetEngine = (function () {
    var SELECTOR = '.lak-btn-primary, .lak-btn-secondary, #kmNotifBellBtn, #themeToggleBtn';
    var wired = new WeakSet();
    var items = [];
    var pointer = { x: -9999, y: -9999 };
    var rafId = 0;

    function smoothstep(e0, e1, v) {
      var t = Math.min(1, Math.max(0, (v - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    }

    function register(root) {
      var scope = root && root.querySelectorAll ? root : document;
      var nodes = scope.querySelectorAll(SELECTOR);
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        if (wired.has(el)) continue;
        wired.add(el);
        el.classList.add('rb-magnet');
        items.push({ el: el, x: 0, y: 0, vx: 0, vy: 0 });
      }
    }

    function step() {
      rafId = 0;
      var active = fxActive();
      var anyMoving = false;
      var stiffness = 0.17;
      var damping = 0.72;

      for (var i = items.length - 1; i >= 0; i--) {
        var it = items[i];
        if (!it.el.isConnected) {
          items.splice(i, 1);
          continue;
        }
        var tx = 0;
        var ty = 0;
        if (active) {
          var rect = it.el.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            var cx = rect.left + rect.width / 2;
            var cy = rect.top + rect.height / 2;
            var dx = pointer.x - cx;
            var dy = pointer.y - cy;
            var outside = Math.hypot(
              Math.max(0, Math.abs(dx) - rect.width / 2),
              Math.max(0, Math.abs(dy) - rect.height / 2)
            );
            var pad = 42;
            if (outside < pad) {
              var pull = 1 - smoothstep(0, pad, outside);
              var maxOff = Math.min(7, rect.width * 0.08);
              tx = Math.max(-maxOff, Math.min(maxOff, dx * 0.14 * pull));
              ty = Math.max(-maxOff, Math.min(maxOff, dy * 0.18 * pull));
            }
          }
        }

        it.vx = (it.vx + (tx - it.x) * stiffness) * damping;
        it.vy = (it.vy + (ty - it.y) * stiffness) * damping;
        it.x += it.vx;
        it.y += it.vy;

        if (Math.abs(it.x) > 0.04 || Math.abs(it.y) > 0.04 || Math.abs(tx) > 0.04) {
          it.el.style.translate = it.x.toFixed(2) + 'px ' + it.y.toFixed(2) + 'px';
          anyMoving = true;
        } else if (it.el.style.translate) {
          it.el.style.translate = '';
          it.x = 0;
          it.y = 0;
          it.vx = 0;
          it.vy = 0;
        }
      }

      if (anyMoving && active) {
        rafId = window.requestAnimationFrame(step);
      }
    }

    function wake() {
      if (!rafId && fxActive()) rafId = window.requestAnimationFrame(step);
    }

    function init() {
      register(document);
      window.addEventListener(
        'pointermove',
        function (e) {
          if (e.pointerType === 'touch') return;
          pointer.x = e.clientX;
          pointer.y = e.clientY;
          wake();
        },
        { passive: true }
      );
      window.addEventListener('pointerleave', function () {
        pointer.x = -9999;
        pointer.y = -9999;
        wake();
      });
    }

    return { init: init, register: register };
  })();

  /* ======================================================================
   * 3. SPOTLIGHT CARD (Components/SpotlightCard)
   *    Gaussian proximity-aware illuminated border ring
   * ====================================================================== */

  var SpotlightEngine = (function () {
    var SELECTOR =
      '.kitchen-card, .food-card, .rescue-recipe-card, .settings-section-card, .lak-card, .km-dashboard-hero, .empty-state-card';
    var wired = new WeakSet();
    var cards = [];
    var pointer = { x: -9999, y: -9999 };
    var rafId = 0;

    function register(root) {
      var scope = root && root.querySelectorAll ? root : document;
      var nodes = scope.querySelectorAll(SELECTOR);
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        if (wired.has(el)) continue;
        if (el.closest('[id$="Modal"], #kmCommandPaletteModal, #kmConfirmModal, #jarvis-panel')) continue;
        wired.add(el);
        el.classList.add('rb-spotlight');
        if (window.getComputedStyle(el).position === 'static') {
          el.style.position = 'relative';
        }
        if (!el.querySelector(':scope > .rb-spotlight-ring')) {
          var ring = document.createElement('span');
          ring.className = 'rb-spotlight-ring';
          ring.setAttribute('aria-hidden', 'true');
          el.appendChild(ring);
        }
        cards.push(el);
      }
    }

    function update() {
      rafId = 0;
      if (!fxActive()) return;
      for (var i = cards.length - 1; i >= 0; i--) {
        var el = cards[i];
        if (!el.isConnected) {
          cards.splice(i, 1);
          continue;
        }
        var rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.bottom < -160 || rect.top > window.innerHeight + 160) continue;

        var ox = Math.max(0, Math.max(rect.left - pointer.x, pointer.x - rect.right));
        var oy = Math.max(0, Math.max(rect.top - pointer.y, pointer.y - rect.bottom));
        var dist = Math.hypot(ox, oy);
        var proximity = 120;
        if (dist > proximity) {
          if (el.dataset.rbSpotOn === '1') {
            el.style.setProperty('--rb-sa', '0');
            el.dataset.rbSpotOn = '0';
          }
          continue;
        }

        var g = dist / proximity;
        var alpha = Math.max(0, Math.min(1, Math.exp(-3.4 * g * g) * (1 - g * g * g)));
        el.style.setProperty('--rb-sx', (pointer.x - rect.left).toFixed(1) + 'px');
        el.style.setProperty('--rb-sy', (pointer.y - rect.top).toFixed(1) + 'px');
        el.style.setProperty('--rb-sa', alpha.toFixed(3));
        el.dataset.rbSpotOn = '1';
      }
    }

    function init() {
      register(document);
      window.addEventListener(
        'pointermove',
        function (e) {
          if (e.pointerType === 'touch') return;
          pointer.x = e.clientX;
          pointer.y = e.clientY;
          if (!rafId && fxActive()) rafId = window.requestAnimationFrame(update);
        },
        { passive: true }
      );
    }

    return { init: init, register: register };
  })();

  /* ======================================================================
   * 4. BLUR TEXT (TextAnimations/BlurText)
   *    Word-by-word de-blur entrance preserving inline HTML nodes (e.g. <br>)
   * ====================================================================== */

  var BlurTextEngine = (function () {
    var SELECTOR = '.km-page-title, .km-dashboard-hero h2, .rb-blur-text';

    function splitElement(el) {
      if (el.dataset.rbBlurDone === '1') return;
      el.dataset.rbBlurDone = '1';

      if (!fxActive()) {
        el.classList.add('rb-blur-ready');
        return;
      }

      var wordIndex = 0;
      var walkerNodes = Array.prototype.slice.call(el.childNodes);
      walkerNodes.forEach(function (node) {
        if (node.nodeType === 3) {
          var text = node.textContent || '';
          if (!text.trim()) return;
          var parts = text.split(/(\s+)/);
          var frag = document.createDocumentFragment();
          for (var i = 0; i < parts.length; i++) {
            var part = parts[i];
            if (!part) continue;
            if (/^\s+$/.test(part)) {
              frag.appendChild(document.createTextNode(part));
            } else {
              var span = document.createElement('span');
              span.className = 'rb-blur-word';
              span.style.setProperty('--rb-bw-delay', Math.min(wordIndex * 65, 520) + 'ms');
              span.textContent = part;
              frag.appendChild(span);
              wordIndex++;
            }
          }
          el.replaceChild(frag, node);
        }
      });

      window.requestAnimationFrame(function () {
        window.requestAnimationFrame(function () {
          el.classList.add('rb-blur-ready');
        });
      });
    }

    function run(root) {
      var scope = root && root.querySelectorAll ? root : document;
      var nodes = scope.querySelectorAll(SELECTOR);
      for (var i = 0; i < nodes.length; i++) {
        splitElement(nodes[i]);
      }
    }

    return { run: run };
  })();

  /* ======================================================================
   * 5. COUNT UP (TextAnimations/CountUp)
   *    Exact damped spring easing rolling KPI counters when live values load
   * ====================================================================== */

  var CountUpEngine = (function () {
    // Only dashboard/hero IDs set directly via textContent (kitchen.html already calls window.countUp)
    var IDS = [
      'dashTotalItems',
      'dashExpiringSoon',
      'dashCartCount',
      'dashFoodSaved',
      's3dHeroTotal',
      's3dHeroSoon',
      's3dHeroSaved',
    ];
    var animating = new WeakSet();
    var lastValue = new WeakMap();
    var observed = new WeakSet();

    function makeSpring(overshoot) {
      var log = Math.log(Math.min(0.5, Math.max(0.001, overshoot)));
      var zeta = -log / Math.sqrt(Math.PI * Math.PI + log * log);
      var damped = Math.PI / 0.52;
      var natural = damped / Math.sqrt(1 - zeta * zeta);
      function raw(t) {
        return (
          1 -
          Math.exp(-zeta * natural * t) *
            (Math.cos(damped * t) + ((zeta * natural) / damped) * Math.sin(damped * t))
        );
      }
      var residual = 1 - raw(1);
      return function (t) {
        return t >= 1 ? 1 : raw(t) + residual * t * t * t;
      };
    }

    var springEase = makeSpring(0.12);

    function animateEl(el, fromVal, toVal) {
      if (!fxActive() || fromVal === toVal) return;
      animating.add(el);
      var start = performance.now();
      var duration = 680;
      el.classList.remove('rb-count-pop');
      void el.offsetWidth;
      el.classList.add('rb-count-pop');

      function frame(now) {
        var t = Math.min(1, (now - start) / duration);
        var v = Math.round(fromVal + (toVal - fromVal) * springEase(t));
        el.textContent = String(Math.max(0, v));
        if (t < 1) {
          window.requestAnimationFrame(frame);
        } else {
          el.textContent = String(toVal);
          lastValue.set(el, toVal);
          animating.delete(el);
        }
      }
      window.requestAnimationFrame(frame);
    }

    function watch(el) {
      if (!el || observed.has(el)) return;
      observed.add(el);
      var initNum = parseInt((el.textContent || '').trim(), 10);
      lastValue.set(el, isNaN(initNum) ? 0 : initNum);

      var mo = new MutationObserver(function () {
        if (animating.has(el)) return;
        var nextNum = parseInt((el.textContent || '').trim(), 10);
        if (isNaN(nextNum)) return;
        var prevNum = lastValue.get(el) || 0;
        if (nextNum === prevNum) return;
        lastValue.set(el, nextNum);
        animateEl(el, prevNum, nextNum);
      });
      mo.observe(el, { childList: true, characterData: true, subtree: true });
    }

    function scan() {
      for (var i = 0; i < IDS.length; i++) {
        var el = document.getElementById(IDS[i]);
        if (el) watch(el);
      }
    }

    return { scan: scan };
  })();

  /* ======================================================================
   * 6. STAR BORDER TAGGER (Animations/StarBorder)
   * ====================================================================== */

  function tagStarBorders(root) {
    var scope = root && root.querySelectorAll ? root : document;
    var targets = scope.querySelectorAll('.km-dashboard-hero, #jarvis-context-alert');
    for (var i = 0; i < targets.length; i++) {
      targets[i].classList.add('rb-star-border');
    }
  }

  /* ======================================================================
   * 7. INIT & PJAX / DYNAMIC DOM HOOKS
   * ====================================================================== */

  function refresh(root) {
    var scope = root || document.getElementById('kmMainContent') || document;
    MagnetEngine.register(scope);
    SpotlightEngine.register(scope);
    BlurTextEngine.run(scope);
    CountUpEngine.scan();
    tagStarBorders(scope);
  }

  function init() {
    MagnetEngine.init();
    SpotlightEngine.init();
    BlurTextEngine.run(document);
    CountUpEngine.scan();
    tagStarBorders(document);

    // Re-bind cleanly after every PJAX soft navigation
    document.addEventListener('km:pageloaded', function () {
      refresh(document.getElementById('kmMainContent') || document);
    });

    // Catch dynamically injected pantry/recipe/cart cards
    var pending = 0;
    var observer = new MutationObserver(function (mutations) {
      for (var i = 0; i < mutations.length; i++) {
        var added = mutations[i].addedNodes;
        for (var j = 0; j < added.length; j++) {
          var n = added[j];
          if (
            n.nodeType === 1 &&
            !n.classList.contains('rb-spotlight-ring') &&
            !n.classList.contains('rb-blur-word')
          ) {
            if (!pending) {
              pending = window.requestAnimationFrame(function () {
                pending = 0;
                MagnetEngine.register(document);
                SpotlightEngine.register(document.getElementById('kmMainContent') || document);
                CountUpEngine.scan();
                tagStarBorders(document);
              });
            }
            return;
          }
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  window.kmReactBits = {
    version: '1.1.0',
    source: 'https://github.com/DavidHDev/react-bits',
    components: ['Magnet', 'SpotlightCard', 'BlurText', 'ShinyText', 'CountUp', 'StarBorder'],
    refresh: refresh,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

/**
 * Kitchen Mate — React Bits Vanilla Port Engine
 * Faithful vanilla JS ports of components from DavidHDev/react-bits:
 *   - ClickSpark     (Animations/ClickSpark)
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
    return !reducedMotion && !document.documentElement.classList.contains('s3d-off');
  }

  /* ======================================================================
   * 1. CLICK SPARK (Animations/ClickSpark)
   *    Exact 4-point starPath + cubic ease-out + subtle ring burst
   * ====================================================================== */

  var ClickSparkEngine = (function () {
    var canvas = null;
    var ctx = null;
    var bursts = [];
    var rafId = 0;
    var MAX_BURSTS = 18;
    var COLORS_LIGHT = ['#D5A36A', '#3C6E58', '#E88B2E', '#6AA88B'];
    var COLORS_DARK = ['#FDE68A', '#6AA88B', '#E2B683', '#F59E0B'];

    function easeOut(t) {
      return 1 - Math.pow(1 - t, 3);
    }

    function starPath(context, x, y, radius, rotation) {
      var pinch = radius * 0.16;
      context.beginPath();
      context.moveTo(x + Math.cos(rotation) * radius, y + Math.sin(rotation) * radius);
      for (var i = 1; i <= 4; i++) {
        var a = rotation + (i * Math.PI) / 2;
        var mid = a - Math.PI / 4;
        context.quadraticCurveTo(
          x + Math.cos(mid) * pinch,
          y + Math.sin(mid) * pinch,
          x + Math.cos(a) * radius,
          y + Math.sin(a) * radius
        );
      }
      context.closePath();
    }

    function ensureCanvas() {
      if (canvas) return;
      canvas = document.getElementById('rbClickSparkCanvas');
      if (!canvas) {
        canvas = document.createElement('canvas');
        canvas.id = 'rbClickSparkCanvas';
        canvas.setAttribute('aria-hidden', 'true');
        document.body.appendChild(canvas);
      }
      ctx = canvas.getContext('2d');
      resize();
      window.addEventListener('resize', resize, { passive: true });
    }

    function resize() {
      if (!canvas || !ctx) return;
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(window.innerWidth * dpr));
      canvas.height = Math.max(1, Math.floor(window.innerHeight * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function spawn(x, y) {
      if (!fxActive()) return;
      ensureCanvas();
      var dark =
        document.documentElement.classList.contains('dark') ||
        document.documentElement.getAttribute('data-theme') === 'dark';
      var palette = dark ? COLORS_DARK : COLORS_LIGHT;
      var count = 9;
      var sparks = [];
      for (var i = 0; i < count; i++) {
        var baseAngle = (i / count) * Math.PI * 2;
        var jitter = (Math.random() - 0.5) * 0.34;
        sparks.push({
          angle: baseAngle + jitter,
          reach: 26 + Math.random() * 18,
          size: 5.5 + Math.random() * 3.5,
          life: 390 + Math.random() * 140,
          spin: (Math.random() - 0.5) * 2.2,
          color: palette[i % palette.length],
          isStar: i % 3 === 0,
        });
      }
      bursts.push({ x: x, y: y, start: performance.now(), sparks: sparks });
      if (bursts.length > MAX_BURSTS) bursts.shift();
      if (!rafId) rafId = window.requestAnimationFrame(draw);
    }

    function draw(now) {
      rafId = 0;
      if (!ctx || !canvas) return;
      ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);

      for (var b = bursts.length - 1; b >= 0; b--) {
        var burst = bursts[b];
        var elapsed = now - burst.start;

        // Expanding soft ring
        var ringP = Math.min(1, elapsed / 360);
        if (ringP < 1) {
          var er = easeOut(ringP);
          ctx.save();
          ctx.beginPath();
          ctx.arc(burst.x, burst.y, 4 + er * 26, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(213, 163, 106, ' + (0.42 * (1 - ringP)).toFixed(3) + ')';
          ctx.lineWidth = Math.max(0.5, 2 * (1 - ringP));
          ctx.stroke();
          ctx.restore();
        }

        var alive = false;
        for (var i = 0; i < burst.sparks.length; i++) {
          var sp = burst.sparks[i];
          var t = elapsed / sp.life;
          if (t >= 1) continue;
          alive = true;

          var e = easeOut(t);
          var dist = sp.reach * e;
          var px = burst.x + Math.cos(sp.angle) * dist;
          var py = burst.y + Math.sin(sp.angle) * dist;
          var fade = 1 - t * t;

          ctx.save();
          ctx.globalAlpha = fade;
          if (sp.isStar) {
            ctx.fillStyle = sp.color;
            starPath(ctx, px, py, sp.size * (0.55 + 0.45 * (1 - t)), sp.angle + sp.spin * t);
            ctx.fill();
          } else {
            var tail = Math.max(2, sp.size * 1.45 * (1 - t));
            ctx.strokeStyle = sp.color;
            ctx.lineWidth = Math.max(1, 2.2 * (1 - t));
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(
              px - Math.cos(sp.angle) * tail,
              py - Math.sin(sp.angle) * tail
            );
            ctx.lineTo(px, py);
            ctx.stroke();
          }
          ctx.restore();
        }

        if (!alive && ringP >= 1) {
          bursts.splice(b, 1);
        }
      }

      if (bursts.length > 0 && fxActive()) {
        rafId = window.requestAnimationFrame(draw);
      } else {
        ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
      }
    }

    function init() {
      document.addEventListener(
        'pointerdown',
        function (e) {
          if (e.button !== 0 && e.pointerType === 'mouse') return;
          if (!fxActive()) return;
          // Ignore clicks directly inside text inputs
          var tag = e.target && e.target.tagName;
          if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
          spawn(e.clientX, e.clientY);
        },
        { passive: true }
      );
    }

    return { init: init, spawn: spawn };
  })();

  /* ======================================================================
   * 2. MAGNET (Animations/Magnet)
   *    Uses CSS `translate` property so it never fights liquid_glass.js `transform`!
   * ====================================================================== */

  var MagnetEngine = (function () {
    var SELECTOR = '.lak-btn-primary, .lak-btn-secondary, #km3dToggleBtn, #kmNotifBellBtn, #themeToggleBtn';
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
      '.kitchen-card, .food-card, .rescue-recipe-card, .settings-section-card, .lak-card, .s3d-hero-stage, .empty-state-card';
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
    var SELECTOR = '.km-page-title, .s3d-hero-stage h2, .rb-blur-text';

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
    var targets = scope.querySelectorAll('.s3d-hero-stage, #jarvis-context-alert');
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
    ClickSparkEngine.init();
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
            n.id !== 'rbClickSparkCanvas' &&
            !n.classList.contains('rb-spotlight-ring') &&
            !n.classList.contains('rb-blur-word') &&
            !n.classList.contains('s3d-glare')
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
    version: '1.0.0',
    source: 'https://github.com/DavidHDev/react-bits',
    components: ['ClickSpark', 'Magnet', 'SpotlightCard', 'BlurText', 'ShinyText', 'CountUp', 'StarBorder'],
    spark: ClickSparkEngine.spawn,
    refresh: refresh,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

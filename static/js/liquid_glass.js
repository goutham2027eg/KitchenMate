/**
 * Kitchen Mate — Vanilla Liquid Glass Engine
 * Ported from https://github.com/rdev/liquid-glass-react (MIT License)
 *
 * Includes:
 *   - ShaderDisplacementGenerator & roundedRectSDF fragment shader (shader-utils.ts)
 *   - Edge-only RGB chromatic aberration SVG filter graph (index.tsx GlassFilter)
 *   - Directional elastic scale physics within 200px activation zone (index.tsx)
 *   - Dynamic specular rim lighting gradient (--lg-angle, --lg-stop1, --lg-stop2, --lg-mx, --lg-my)
 *   - Graceful Firefox/Safari fallback (skips SVG displacement url(), preserves blur + rims)
 *   - Zero dependencies; MutationObserver auto-enhances dynamically rendered content.
 */
(function () {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';

  /* ---------- Shader Utilities (ported from src/shader-utils.ts) ---------- */

  function smoothStep(a, b, t) {
    var v = Math.max(0, Math.min(1, (t - a) / (b - a)));
    return v * v * (3 - 2 * v);
  }

  function vecLength(x, y) {
    return Math.sqrt(x * x + y * y);
  }

  function roundedRectSDF(x, y, width, height, radius) {
    var qx = Math.abs(x) - width + radius;
    var qy = Math.abs(y) - height + radius;
    return Math.min(Math.max(qx, qy), 0) + vecLength(Math.max(qx, 0), Math.max(qy, 0)) - radius;
  }

  var fragmentShaders = {
    liquidGlass: function (uv) {
      var ix = uv.x - 0.5;
      var iy = uv.y - 0.5;
      var distanceToEdge = roundedRectSDF(ix, iy, 0.3, 0.2, 0.6);
      var displacement = smoothStep(0.8, 0, distanceToEdge - 0.15);
      var scaled = smoothStep(0, 1, displacement);
      return { x: ix * scaled + 0.5, y: iy * scaled + 0.5 };
    },
    polar: function (uv) {
      var ix = uv.x - 0.5;
      var iy = uv.y - 0.5;
      var r = vecLength(ix, iy);
      var edge = smoothStep(0.18, 0.5, r);
      var factor = 1 - edge * 0.32;
      return { x: ix * factor + 0.5, y: iy * factor + 0.5 };
    },
    prominent: function (uv) {
      var ix = uv.x - 0.5;
      var iy = uv.y - 0.5;
      var distanceToEdge = roundedRectSDF(ix, iy, 0.36, 0.3, 0.18);
      var edgeBand = smoothStep(0.28, -0.02, distanceToEdge);
      var mag = 1 - edgeBand * 0.22;
      return { x: ix * mag + 0.5, y: iy * mag + 0.5 };
    },
  };

  function ShaderDisplacementGenerator(options) {
    this.options = options;
    this.canvasDPI = 1;
    this.canvas = document.createElement('canvas');
    this.canvas.width = options.width * this.canvasDPI;
    this.canvas.height = options.height * this.canvasDPI;
    this.canvas.style.display = 'none';
    this.context = this.canvas.getContext('2d');
  }

  ShaderDisplacementGenerator.prototype.updateShader = function (mousePosition) {
    if (!this.context) return '';
    var w = this.options.width * this.canvasDPI;
    var h = this.options.height * this.canvasDPI;
    var fragment = this.options.fragment;

    var maxScale = 0;
    var rawValues = new Float32Array(w * h * 2);
    var rawIdx = 0;

    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var pos = fragment({ x: x / w, y: y / h }, mousePosition);
        var dx = pos.x * w - x;
        var dy = pos.y * h - y;
        var adx = Math.abs(dx);
        var ady = Math.abs(dy);
        if (adx > maxScale) maxScale = adx;
        if (ady > maxScale) maxScale = ady;
        rawValues[rawIdx++] = dx;
        rawValues[rawIdx++] = dy;
      }
    }

    maxScale = maxScale > 0 ? Math.max(maxScale, 1) : 1;

    var imageData = this.context.createImageData(w, h);
    var data = imageData.data;
    rawIdx = 0;

    for (var py = 0; py < h; py++) {
      for (var px = 0; px < w; px++) {
        var rdx = rawValues[rawIdx++];
        var rdy = rawValues[rawIdx++];

        var edgeDistance = Math.min(px, py, w - px - 1, h - py - 1);
        var edgeFactor = Math.min(1, edgeDistance / 2);

        var r = (rdx * edgeFactor) / maxScale + 0.5;
        var g = (rdy * edgeFactor) / maxScale + 0.5;

        var pixelIndex = (py * w + px) * 4;
        data[pixelIndex] = Math.max(0, Math.min(255, Math.round(r * 255)));
        data[pixelIndex + 1] = Math.max(0, Math.min(255, Math.round(g * 255)));
        data[pixelIndex + 2] = Math.max(0, Math.min(255, Math.round(g * 255)));
        data[pixelIndex + 3] = 255;
      }
    }

    this.context.putImageData(imageData, 0, 0);
    return this.canvas.toDataURL('image/png');
  };

  ShaderDisplacementGenerator.prototype.destroy = function () {
    this.canvas.remove();
  };

  /* ---------- Engine Detection (matches README Safari/Firefox note) ---------- */

  function detectSvgBackdropSupport() {
    var ua = (navigator.userAgent || '').toLowerCase();
    var isFirefox = ua.indexOf('firefox') !== -1;
    var isSafari = ua.indexOf('safari') !== -1 && ua.indexOf('chrome') === -1 && ua.indexOf('chromium') === -1 && ua.indexOf('edg') === -1;
    if (isFirefox || isSafari) return false;
    try {
      return typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('backdrop-filter', 'blur(2px)');
    } catch (_e) {
      return false;
    }
  }

  /* ---------- Singleton SVG Filter Defs (ported from GlassFilter) ---------- */

  function createSvgEl(tag, attrs) {
    var el = document.createElementNS(SVG_NS, tag);
    var keys = Object.keys(attrs || {});
    for (var i = 0; i < keys.length; i++) {
      el.setAttribute(keys[i], String(attrs[keys[i]]));
    }
    return el;
  }

  function buildFilterNode(id, mapUrl, displacementScale, aberrationIntensity) {
    var filter = createSvgEl('filter', {
      id: id,
      x: '-20%',
      y: '-20%',
      width: '140%',
      height: '140%',
      'color-interpolation-filters': 'sRGB',
    });

    var feImg = createSvgEl('feImage', {
      x: '0',
      y: '0',
      width: '100%',
      height: '100%',
      result: 'DISPLACEMENT_MAP',
      preserveAspectRatio: 'xMidYMid slice',
    });
    feImg.setAttribute('href', mapUrl);
    feImg.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', mapUrl);
    filter.appendChild(feImg);

    filter.appendChild(
      createSvgEl('feColorMatrix', {
        in: 'DISPLACEMENT_MAP',
        type: 'matrix',
        values: '0.3 0.3 0.3 0 0  0.3 0.3 0.3 0 0  0.3 0.3 0.3 0 0  0 0 0 1 0',
        result: 'EDGE_INTENSITY',
      })
    );

    var edgeMask = createSvgEl('feComponentTransfer', {
      in: 'EDGE_INTENSITY',
      result: 'EDGE_MASK',
    });
    edgeMask.appendChild(
      createSvgEl('feFuncA', {
        type: 'discrete',
        tableValues: '0 ' + (aberrationIntensity * 0.05).toFixed(3) + ' 1',
      })
    );
    filter.appendChild(edgeMask);

    filter.appendChild(
      createSvgEl('feOffset', {
        in: 'SourceGraphic',
        dx: '0',
        dy: '0',
        result: 'CENTER_ORIGINAL',
      })
    );

    // Red channel
    filter.appendChild(
      createSvgEl('feDisplacementMap', {
        in: 'SourceGraphic',
        in2: 'DISPLACEMENT_MAP',
        scale: displacementScale.toFixed(2),
        xChannelSelector: 'R',
        yChannelSelector: 'B',
        result: 'RED_DISPLACED',
      })
    );
    filter.appendChild(
      createSvgEl('feColorMatrix', {
        in: 'RED_DISPLACED',
        type: 'matrix',
        values: '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0',
        result: 'RED_CHANNEL',
      })
    );

    // Green channel
    filter.appendChild(
      createSvgEl('feDisplacementMap', {
        in: 'SourceGraphic',
        in2: 'DISPLACEMENT_MAP',
        scale: (displacementScale * (1 - aberrationIntensity * 0.05)).toFixed(2),
        xChannelSelector: 'R',
        yChannelSelector: 'B',
        result: 'GREEN_DISPLACED',
      })
    );
    filter.appendChild(
      createSvgEl('feColorMatrix', {
        in: 'GREEN_DISPLACED',
        type: 'matrix',
        values: '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0',
        result: 'GREEN_CHANNEL',
      })
    );

    // Blue channel
    filter.appendChild(
      createSvgEl('feDisplacementMap', {
        in: 'SourceGraphic',
        in2: 'DISPLACEMENT_MAP',
        scale: (displacementScale * (1 - aberrationIntensity * 0.1)).toFixed(2),
        xChannelSelector: 'R',
        yChannelSelector: 'B',
        result: 'BLUE_DISPLACED',
      })
    );
    filter.appendChild(
      createSvgEl('feColorMatrix', {
        in: 'BLUE_DISPLACED',
        type: 'matrix',
        values: '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0',
        result: 'BLUE_CHANNEL',
      })
    );

    filter.appendChild(createSvgEl('feBlend', { in: 'GREEN_CHANNEL', in2: 'BLUE_CHANNEL', mode: 'screen', result: 'GB_COMBINED' }));
    filter.appendChild(createSvgEl('feBlend', { in: 'RED_CHANNEL', in2: 'GB_COMBINED', mode: 'screen', result: 'RGB_COMBINED' }));

    filter.appendChild(
      createSvgEl('feGaussianBlur', {
        in: 'RGB_COMBINED',
        stdDeviation: Math.max(0.1, 0.5 - aberrationIntensity * 0.1).toFixed(2),
        result: 'ABERRATED_BLURRED',
      })
    );

    filter.appendChild(createSvgEl('feComposite', { in: 'ABERRATED_BLURRED', in2: 'EDGE_MASK', operator: 'in', result: 'EDGE_ABERRATION' }));

    var invMask = createSvgEl('feComponentTransfer', { in: 'EDGE_MASK', result: 'INVERTED_MASK' });
    invMask.appendChild(createSvgEl('feFuncA', { type: 'table', tableValues: '1 0' }));
    filter.appendChild(invMask);

    filter.appendChild(createSvgEl('feComposite', { in: 'CENTER_ORIGINAL', in2: 'INVERTED_MASK', operator: 'in', result: 'CENTER_CLEAN' }));
    filter.appendChild(createSvgEl('feComposite', { in: 'EDGE_ABERRATION', in2: 'CENTER_CLEAN', operator: 'over' }));

    return filter;
  }

  var activeMode = 'liquidGlass';
  var cachedMaps = {};

  function getDisplacementMapUrl(mode) {
    var key = fragmentShaders[mode] ? mode : 'liquidGlass';
    if (cachedMaps[key]) return cachedMaps[key];
    var gen = new ShaderDisplacementGenerator({
      width: 192,
      height: 128,
      fragment: fragmentShaders[key],
    });
    var url = gen.updateShader();
    gen.destroy();
    cachedMaps[key] = url;
    return url;
  }

  function injectSvgFilters(mode) {
    var existing = document.getElementById('km-lg-svg-defs');
    if (existing) existing.remove();

    var mapUrl = getDisplacementMapUrl(mode || activeMode);
    var svg = createSvgEl('svg', {
      id: 'km-lg-svg-defs',
      width: '0',
      height: '0',
      'aria-hidden': 'true',
    });
    svg.style.position = 'fixed';
    svg.style.width = '0';
    svg.style.height = '0';
    svg.style.pointerEvents = 'none';
    svg.style.overflow = 'hidden';

    var defs = createSvgEl('defs', {});
    defs.appendChild(buildFilterNode('km-lg-filter-chrome', mapUrl, 20, 1.4));
    defs.appendChild(buildFilterNode('km-lg-filter-panel', mapUrl, 34, 2.0));
    defs.appendChild(buildFilterNode('km-lg-filter-pill', mapUrl, 28, 1.8));
    svg.appendChild(defs);

    document.body.appendChild(svg);
  }

  /* ---------- Interactive Specular Rim & Elastic Scale Tracking ---------- */

  var RIM_SELECTOR = [
    '.lak-card',
    '.lak-stat-box',
    '.lak-hero',
    '.glass-panel',
    '.glass-card',
    '.kitchen-card',
    '.food-card',
    '.rescue-recipe-card',
    '.settings-section-card',
    '.cook-step',
    '.jarvis-orb-label',
    '#kmCommandPaletteModal > div',
    '#kmConfirmModal > div',
    '#kmNotifDropdown',
    '#onboardingModal > div',
  ].join(',');

  var ELASTIC_SELECTOR = [
    '.lak-btn-primary',
    '.lak-btn-secondary',
    '.jarvis-orb-label',
    '.jarvis-quick-btn',
    '.pantry-chip',
  ].join(',');

  var reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var rimTargets = new Set();
  var elasticTargets = new Set();
  var pendingRaf = 0;
  var lastPointer = { x: -9999, y: -9999 };

  function tagGlassElements(root) {
    var scope = root && root.querySelectorAll ? root : document;
    var rims = [];
    if (root && root.nodeType === 1 && root.matches && root.matches(RIM_SELECTOR)) {
      rims.push(root);
    }
    var foundRims = scope.querySelectorAll(RIM_SELECTOR);
    for (var i = 0; i < foundRims.length; i++) {
      rims.push(foundRims[i]);
    }
    for (var r = 0; r < rims.length; r++) {
      var el = rims[r];
      if (!el.classList.contains('km-lg-rim')) {
        var cs = window.getComputedStyle(el);
        if (cs.position === 'static') {
          el.classList.add('km-lg-pos-rel');
        }
        el.classList.add('km-lg-rim');
      }
      rimTargets.add(el);
    }

    var elastics = [];
    if (root && root.nodeType === 1 && root.matches && root.matches(ELASTIC_SELECTOR)) {
      elastics.push(root);
    }
    var foundElastics = scope.querySelectorAll(ELASTIC_SELECTOR);
    for (var j = 0; j < foundElastics.length; j++) {
      elastics.push(foundElastics[j]);
    }
    for (var e = 0; e < elastics.length; e++) {
      var btn = elastics[e];
      if (!btn.classList.contains('km-lg-elastic')) {
        btn.classList.add('km-lg-elastic');
      }
      elasticTargets.add(btn);
    }
  }

  function updateInteractiveGlass() {
    pendingRaf = 0;
    if (reducedMotion) return;

    var px = lastPointer.x;
    var py = lastPointer.y;

    rimTargets.forEach(function (el) {
      if (!el.isConnected) {
        rimTargets.delete(el);
        return;
      }
      var rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;

      // Skip offscreen elements
      if (rect.bottom < -220 || rect.top > window.innerHeight + 220) return;

      var cx = rect.left + rect.width / 2;
      var cy = rect.top + rect.height / 2;
      var dx = px - cx;
      var dy = py - cy;
      var edgeX = Math.max(0, Math.abs(dx) - rect.width / 2);
      var edgeY = Math.max(0, Math.abs(dy) - rect.height / 2);
      var edgeDist = Math.sqrt(edgeX * edgeX + edgeY * edgeY);

      if (edgeDist > 220) return;

      var offX = (dx / rect.width) * 100;
      var offY = (dy / rect.height) * 100;
      var mx = Math.max(0, Math.min(100, ((px - rect.left) / rect.width) * 100));
      var my = Math.max(0, Math.min(100, ((py - rect.top) / rect.height) * 100));

      el.style.setProperty('--lg-angle', (135 + offX * 0.45).toFixed(1) + 'deg');
      el.style.setProperty('--lg-stop1', Math.max(10, Math.min(50, 33 + offY * 0.16)).toFixed(1) + '%');
      el.style.setProperty('--lg-stop2', Math.max(52, Math.min(90, 66 + offY * 0.22)).toFixed(1) + '%');
      el.style.setProperty('--lg-mx', mx.toFixed(1) + '%');
      el.style.setProperty('--lg-my', my.toFixed(1) + '%');
    });

    // Exact directional stretch/compress elasticity ported from src/index.tsx
    elasticTargets.forEach(function (el) {
      if (!el.isConnected) {
        elasticTargets.delete(el);
        return;
      }
      var rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;

      var cx = rect.left + rect.width / 2;
      var cy = rect.top + rect.height / 2;
      var dx = px - cx;
      var dy = py - cy;
      var edgeX = Math.max(0, Math.abs(dx) - rect.width / 2);
      var edgeY = Math.max(0, Math.abs(dy) - rect.height / 2);
      var edgeDist = Math.sqrt(edgeX * edgeX + edgeY * edgeY);
      var activationZone = 200;

      if (edgeDist > activationZone) {
        if (el.dataset.lgScaled === '1') {
          el.style.transform = '';
          el.dataset.lgScaled = '0';
        }
        return;
      }

      var centerDist = Math.sqrt(dx * dx + dy * dy);
      if (centerDist === 0) return;

      var fade = 1 - edgeDist / activationZone;
      var nx = dx / centerDist;
      var ny = dy / centerDist;
      var elasticity = el.classList.contains('jarvis-orb-label') ? 0.14 : 0.075;
      var stretch = Math.min(centerDist / 300, 1) * elasticity * fade;
      var scaleX = Math.max(0.95, 1 + Math.abs(nx) * stretch * 0.3 - Math.abs(ny) * stretch * 0.15);
      var scaleY = Math.max(0.95, 1 + Math.abs(ny) * stretch * 0.3 - Math.abs(nx) * stretch * 0.15);

      el.style.transform = 'scaleX(' + scaleX.toFixed(4) + ') scaleY(' + scaleY.toFixed(4) + ')';
      el.dataset.lgScaled = '1';
    });
  }

  function scheduleUpdate(e) {
    lastPointer.x = e.clientX;
    lastPointer.y = e.clientY;
    if (!pendingRaf) {
      pendingRaf = window.requestAnimationFrame(updateInteractiveGlass);
    }
  }

  function init() {
    var supportsSvg = detectSvgBackdropSupport();
    document.documentElement.setAttribute('data-lg-engine', supportsSvg ? 'svg' : 'css-fallback');

    if (supportsSvg) {
      injectSvgFilters(activeMode);
    }

    tagGlassElements(document);

    if (!reducedMotion) {
      window.addEventListener('pointermove', scheduleUpdate, { passive: true });
      window.addEventListener('pointerleave', function () {
        lastPointer.x = -9999;
        lastPointer.y = -9999;
        if (!pendingRaf) pendingRaf = window.requestAnimationFrame(updateInteractiveGlass);
      });
    }

    // Auto-enhance dynamically rendered cards/modals (pantry, recipes, cart, notifications)
    if (typeof MutationObserver !== 'undefined') {
      var observer = new MutationObserver(function (mutations) {
        for (var m = 0; m < mutations.length; m++) {
          var added = mutations[m].addedNodes;
          for (var n = 0; n < added.length; n++) {
            var node = added[n];
            if (node.nodeType === 1 && node.id !== 'km-lg-svg-defs') {
              tagGlassElements(node);
            }
          }
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    }
  }

  window.kmLiquidGlass = {
    version: '1.1.1-vanilla',
    source: 'https://github.com/rdev/liquid-glass-react',
    ShaderDisplacementGenerator: ShaderDisplacementGenerator,
    fragmentShaders: fragmentShaders,
    init: init,
    refresh: function () {
      tagGlassElements(document);
    },
    setMode: function (mode) {
      activeMode = fragmentShaders[mode] ? mode : 'liquidGlass';
      if (document.documentElement.getAttribute('data-lg-engine') === 'svg') {
        injectSvgFilters(activeMode);
      }
      return activeMode;
    },
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

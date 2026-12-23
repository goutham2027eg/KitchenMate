/**
 * Kitchen Mate — Spatial 3D Animation Engine
 * 1) Full-viewport ambient Three.js r128 culinary-architectural scene
 *    (frosted glass sculptures, brushed brass gyro rings, botanical crystals,
 *     multi-depth particle motes, theme-reactive lighting & per-route camera).
 * 2) Spring-damped 3D card tilt + dynamic optical glare (compatible with
 *    liquid_glass.js elastic buttons and ::after specular rims).
 * 3) Scroll-driven 3D cascade reveals + PJAX re-binding.
 * 4) Reduced-motion, WebGL fallback, tab-visibility pause & user toggle.
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'km_spatial_3d';
  var reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var isEnabled = !reducedMotion;

  try {
    var saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'off') isEnabled = false;
    else if (saved === 'on' && !reducedMotion) isEnabled = true;
  } catch (_e) {}

  function applyRootFlag() {
    document.documentElement.classList.toggle('s3d-off', !isEnabled);
    var label = document.getElementById('km3dToggleLabel');
    var btn = document.getElementById('km3dToggleBtn');
    if (label) label.textContent = isEnabled ? '3D ON' : '3D OFF';
    if (btn) btn.setAttribute('aria-pressed', isEnabled ? 'true' : 'false');
  }

  function isDarkTheme() {
    return (
      document.documentElement.classList.contains('dark') ||
      document.documentElement.getAttribute('data-theme') === 'dark'
    );
  }

  function currentPage() {
    var p = (window.location.pathname || '').toLowerCase();
    if (p.startsWith('/dashboard')) return 'dashboard';
    if (p.startsWith('/food-rescue') || p.startsWith('/recipes')) return 'food_rescue';
    if (p.startsWith('/meal-planner')) return 'meal_planner';
    if (p.startsWith('/cart')) return 'cart';
    if (p.startsWith('/settings')) return 'settings';
    if (p.startsWith('/assistant')) return 'assistant';
    if (p.startsWith('/price-intelligence')) return 'price_intelligence';
    if (p === '/' || p.startsWith('/kitchen')) return 'kitchen';
    return (document.body && document.body.getAttribute('data-page')) || 'kitchen';
  }

  /* ======================================================================
   * 1. THREE.JS FULL-VIEWPORT AMBIENT 3D SCENE
   * ====================================================================== */

  var PAGE_PRESETS = {
    kitchen:            { cam: [0.0, 0.3, 13.5], rot: [0.04, 0.0],  tint: 0x3C6E58, warm: 0xD5A36A },
    dashboard:          { cam: [0.9, 0.5, 12.6], rot: [0.08, -0.22], tint: 0x2E5A68, warm: 0xE2B683 },
    food_rescue:        { cam: [-0.8, 0.2, 13.2], rot: [-0.05, 0.24], tint: 0x357A5E, warm: 0xD99B58 },
    meal_planner:       { cam: [0.6, -0.3, 13.6], rot: [0.06, 0.16], tint: 0x4A6B5C, warm: 0xD5A36A },
    cart:               { cam: [-0.5, 0.6, 13.0], rot: [0.02, -0.18], tint: 0x3C5D70, warm: 0xE0B078 },
    settings:           { cam: [0.2, 0.1, 14.5], rot: [0.03, 0.08], tint: 0x3C6E58, warm: 0xC89C6D },
    assistant:          { cam: [0.0, 0.6, 12.2], rot: [0.1, -0.12], tint: 0x2E746C, warm: 0xF0C27B },
    price_intelligence: { cam: [0.7, 0.3, 13.1], rot: [0.05, -0.2], tint: 0x2E5A68, warm: 0xD5A36A },
  };

  function Spatial3DScene() {
    this.canvas = document.getElementById('kmSpatial3DCanvas');
    this.scene = null;
    this.camera = null;
    this.renderer = null;
    this.rafId = 0;
    this.clock = null;
    this.running = false;
    this.webglOk = false;

    this.rootGroup = null;
    this.sculptures = [];
    this.particles = null;
    this.ambientLight = null;
    this.keyLight = null;
    this.rimLight = null;
    this.hemiLight = null;
    this.accentLight = null;
    this.materials = {};

    this.pointer = { x: 0, y: 0, tx: 0, ty: 0 };
    this.scrollY = 0;
    this.targetScrollY = 0;
    this.camPos = { x: 0, y: 0.3, z: 13.5 };
    this.camTarget = { x: 0, y: 0.3, z: 13.5 };
    this.routeRot = { x: 0.04, y: 0, tx: 0.04, ty: 0 };

    this.init();
  }

  Spatial3DScene.canUseWebGL = function () {
    try {
      var c = document.createElement('canvas');
      return !!(window.WebGLRenderingContext && (c.getContext('webgl') || c.getContext('experimental-webgl')));
    } catch (_e) {
      return false;
    }
  };

  Spatial3DScene.prototype.init = function () {
    if (!this.canvas || typeof THREE === 'undefined' || !Spatial3DScene.canUseWebGL()) {
      document.documentElement.classList.add('s3d-webgl-fallback');
      return;
    }

    try {
      var w = window.innerWidth;
      var h = window.innerHeight;

      this.scene = new THREE.Scene();
      this.scene.fog = new THREE.FogExp2(isDarkTheme() ? 0x121714 : 0xF5F2EA, 0.032);

      this.camera = new THREE.PerspectiveCamera(42, w / Math.max(h, 1), 0.1, 80);
      this.camera.position.set(this.camPos.x, this.camPos.y, this.camPos.z);

      this.renderer = new THREE.WebGLRenderer({
        canvas: this.canvas,
        alpha: true,
        antialias: true,
        powerPreference: 'high-performance',
      });
      this.renderer.setSize(w, h);
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
      if (this.renderer.toneMapping !== undefined && THREE.ACESFilmicToneMapping) {
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
        this.renderer.toneMappingExposure = 1.15;
      }

      this.clock = new THREE.Clock();
      this.rootGroup = new THREE.Group();
      this.scene.add(this.rootGroup);

      this.buildLights();
      this.buildMaterials();
      this.buildSculptures();
      this.buildParticleField();
      this.applyTheme();
      this.setPage(currentPage());

      this.webglOk = true;
      this.bindEvents();

      if (isEnabled && !reducedMotion) {
        this.start();
      } else {
        this.renderFrame(0.016);
      }
    } catch (err) {
      console.warn('[Spatial3D] Falling back to CSS 3D stage:', err);
      document.documentElement.classList.add('s3d-webgl-fallback');
    }
  };

  Spatial3DScene.prototype.buildLights = function () {
    this.hemiLight = new THREE.HemisphereLight(0xFFFBF2, 0x263D32, 0.9);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xFFF4E0, 1.15);
    this.keyLight.position.set(9, 11, 12);
    this.scene.add(this.keyLight);

    this.rimLight = new THREE.PointLight(0xD5A36A, 1.4, 34);
    this.rimLight.position.set(-8, -3, 7);
    this.scene.add(this.rimLight);

    this.accentLight = new THREE.PointLight(0x6AA88B, 1.25, 32);
    this.accentLight.position.set(8, 2, 5);
    this.scene.add(this.accentLight);
  };

  Spatial3DScene.prototype.buildMaterials = function () {
    this.materials.tomatoSkin = new THREE.MeshPhysicalMaterial({
      color: 0xD93829,
      roughness: 0.22,
      metalness: 0.04,
      clearcoat: 0.72,
      clearcoatRoughness: 0.16,
    });

    this.materials.appleSkin = new THREE.MeshPhysicalMaterial({
      color: 0xC62834,
      roughness: 0.24,
      metalness: 0.03,
      clearcoat: 0.68,
      clearcoatRoughness: 0.18,
    });

    this.materials.strawberrySkin = new THREE.MeshPhysicalMaterial({
      color: 0xDE2A42,
      roughness: 0.38,
      metalness: 0.02,
      clearcoat: 0.45,
      clearcoatRoughness: 0.28,
    });

    this.materials.leafGreen = new THREE.MeshStandardMaterial({
      color: 0x3D8B40,
      roughness: 0.58,
      metalness: 0.04,
      side: THREE.DoubleSide,
    });

    this.materials.darkGreen = new THREE.MeshStandardMaterial({
      color: 0x2B5E2E,
      roughness: 0.64,
      metalness: 0.03,
    });

    this.materials.avoSkin = new THREE.MeshStandardMaterial({
      color: 0x2E4728,
      roughness: 0.68,
      metalness: 0.04,
    });

    this.materials.avoFlesh = new THREE.MeshStandardMaterial({
      color: 0xC0D45C,
      roughness: 0.46,
      metalness: 0.02,
    });

    this.materials.pitBrown = new THREE.MeshPhysicalMaterial({
      color: 0x6E3E1E,
      roughness: 0.34,
      metalness: 0.05,
      clearcoat: 0.35,
    });

    this.materials.carrotOrange = new THREE.MeshStandardMaterial({
      color: 0xED6D1F,
      roughness: 0.52,
      metalness: 0.02,
    });

    this.materials.orangeRind = new THREE.MeshStandardMaterial({
      color: 0xF28C1B,
      roughness: 0.56,
      metalness: 0.02,
    });

    this.materials.orangePulp = new THREE.MeshPhysicalMaterial({
      color: 0xFFAE33,
      roughness: 0.24,
      metalness: 0.02,
      clearcoat: 0.55,
      clearcoatRoughness: 0.2,
    });

    this.materials.creamWhite = new THREE.MeshStandardMaterial({
      color: 0xFAF5EA,
      roughness: 0.42,
      metalness: 0.02,
    });

    this.materials.eggYolk = new THREE.MeshPhysicalMaterial({
      color: 0xF7A81B,
      emissive: 0x9E5500,
      emissiveIntensity: 0.14,
      roughness: 0.16,
      metalness: 0.04,
      clearcoat: 0.85,
      clearcoatRoughness: 0.12,
    });

    this.materials.pastryGold = new THREE.MeshStandardMaterial({
      color: 0xD89242,
      roughness: 0.58,
      metalness: 0.02,
    });

    this.materials.pastryCrust = new THREE.MeshStandardMaterial({
      color: 0xBC7226,
      roughness: 0.62,
      metalness: 0.02,
    });

    this.materials.donutDough = new THREE.MeshStandardMaterial({
      color: 0xDDA060,
      roughness: 0.66,
      metalness: 0.02,
    });

    this.materials.donutIcing = new THREE.MeshPhysicalMaterial({
      color: 0xE86A8D,
      roughness: 0.20,
      metalness: 0.04,
      clearcoat: 0.78,
      clearcoatRoughness: 0.14,
    });

    this.materials.broccoliStalk = new THREE.MeshStandardMaterial({
      color: 0x76AD52,
      roughness: 0.58,
      metalness: 0.02,
    });

    this.materials.mushroomCap = new THREE.MeshStandardMaterial({
      color: 0x966341,
      roughness: 0.62,
      metalness: 0.03,
    });

    this.materials.stemWood = new THREE.MeshStandardMaterial({
      color: 0x5D3A21,
      roughness: 0.74,
      metalness: 0.02,
    });

    this.materials.seedGold = new THREE.MeshStandardMaterial({
      color: 0xF5D276,
      roughness: 0.42,
      metalness: 0.06,
    });
  };

  Spatial3DScene.prototype.createTomato = function () {
    var g = new THREE.Group();
    var body = new THREE.Mesh(new THREE.SphereGeometry(0.95, 28, 24), this.materials.tomatoSkin);
    body.scale.set(1.08, 0.86, 1.04);
    g.add(body);

    // 5-pointed leafy green calyx
    for (var i = 0; i < 5; i++) {
      var angle = (i / 5) * Math.PI * 2;
      var sepal = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.56, 6), this.materials.leafGreen);
      sepal.position.set(Math.cos(angle) * 0.28, 0.80, Math.sin(angle) * 0.28);
      sepal.rotation.z = Math.cos(angle) * -1.18;
      sepal.rotation.x = Math.sin(angle) * 1.18;
      g.add(sepal);
    }

    var stem = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.085, 0.36, 10), this.materials.darkGreen);
    stem.position.set(0.03, 0.96, 0);
    stem.rotation.z = -0.2;
    g.add(stem);
    return g;
  };

  Spatial3DScene.prototype.createAvocado = function () {
    var g = new THREE.Group();
    // Pear-shaped profile using LatheGeometry
    var pts = [
      new THREE.Vector2(0.0, -1.02),
      new THREE.Vector2(0.45, -0.96),
      new THREE.Vector2(0.76, -0.62),
      new THREE.Vector2(0.84, -0.22),
      new THREE.Vector2(0.72, 0.26),
      new THREE.Vector2(0.54, 0.72),
      new THREE.Vector2(0.30, 0.98),
      new THREE.Vector2(0.0, 1.04),
    ];
    var shellGeo = new THREE.LatheGeometry(pts, 28);
    var shell = new THREE.Mesh(shellGeo, this.materials.avoSkin);
    shell.scale.set(1.0, 1.0, 0.56);
    shell.position.z = -0.18;
    g.add(shell);

    // Cut creamy green flesh face
    var flesh = new THREE.Mesh(shellGeo, this.materials.avoFlesh);
    flesh.scale.set(0.88, 0.90, 0.22);
    flesh.position.z = 0.26;
    g.add(flesh);

    // Glossy brown seed pit
    var pit = new THREE.Mesh(new THREE.SphereGeometry(0.39, 24, 20), this.materials.pitBrown);
    pit.scale.set(0.96, 1.08, 0.85);
    pit.position.set(0, -0.28, 0.46);
    g.add(pit);

    return g;
  };

  Spatial3DScene.prototype.createCarrot = function () {
    var g = new THREE.Group();
    var body = new THREE.Mesh(new THREE.CylinderGeometry(0.40, 0.05, 1.85, 22), this.materials.carrotOrange);
    body.position.y = -0.12;
    g.add(body);

    var crown = new THREE.Mesh(new THREE.SphereGeometry(0.40, 20, 14), this.materials.carrotOrange);
    crown.scale.set(1, 0.48, 1);
    crown.position.y = 0.80;
    g.add(crown);

    // Subtle ridge rings
    for (var r = 0; r < 4; r++) {
      var ry = -0.5 + r * 0.34;
      var rad = 0.14 + r * 0.068;
      var ridge = new THREE.Mesh(new THREE.TorusGeometry(rad, 0.025, 8, 20), this.materials.carrotOrange);
      ridge.rotation.x = Math.PI / 2;
      ridge.position.y = ry;
      g.add(ridge);
    }

    // Fresh leafy fronds on top
    for (var i = 0; i < 6; i++) {
      var a = (i / 6) * Math.PI * 2;
      var frond = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.78, 7), i % 2 === 0 ? this.materials.leafGreen : this.materials.broccoliStalk);
      frond.position.set(Math.cos(a) * 0.16, 1.24, Math.sin(a) * 0.16);
      frond.rotation.z = Math.cos(a) * -0.45;
      frond.rotation.x = Math.sin(a) * 0.45;
      g.add(frond);
    }
    return g;
  };

  Spatial3DScene.prototype.createApple = function () {
    var g = new THREE.Group();
    var pts = [
      new THREE.Vector2(0.0, -0.74),
      new THREE.Vector2(0.28, -0.84),
      new THREE.Vector2(0.68, -0.68),
      new THREE.Vector2(0.88, -0.18),
      new THREE.Vector2(0.86, 0.34),
      new THREE.Vector2(0.56, 0.78),
      new THREE.Vector2(0.22, 0.78),
      new THREE.Vector2(0.0, 0.62),
    ];
    var body = new THREE.Mesh(new THREE.LatheGeometry(pts, 30), this.materials.appleSkin);
    g.add(body);

    var stem = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.065, 0.50, 10), this.materials.stemWood);
    stem.position.set(0.04, 0.88, 0);
    stem.rotation.z = -0.22;
    g.add(stem);

    var leaf = new THREE.Mesh(new THREE.SphereGeometry(0.26, 16, 12), this.materials.leafGreen);
    leaf.scale.set(1.35, 0.24, 0.68);
    leaf.position.set(0.32, 0.96, 0.04);
    leaf.rotation.z = 0.42;
    g.add(leaf);
    return g;
  };

  Spatial3DScene.prototype.createBroccoli = function () {
    var g = new THREE.Group();
    var stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.30, 0.20, 1.05, 16), this.materials.broccoliStalk);
    stalk.position.y = -0.45;
    g.add(stalk);

    // Branch stems + clustered floret puffs
    var puffs = [
      [0.0, 0.46, 0.0, 0.48],
      [-0.44, 0.22, 0.14, 0.38],
      [0.44, 0.24, 0.10, 0.38],
      [-0.18, 0.16, -0.42, 0.36],
      [0.24, 0.18, -0.38, 0.35],
      [0.0, 0.14, 0.44, 0.35],
      [-0.38, 0.42, -0.20, 0.30],
      [0.36, 0.44, -0.22, 0.30],
      [0.22, 0.48, 0.28, 0.29],
      [-0.24, 0.46, 0.28, 0.29],
    ];
    for (var i = 0; i < puffs.length; i++) {
      var p = puffs[i];
      var m = i % 2 === 0 ? this.materials.darkGreen : this.materials.leafGreen;
      var puff = new THREE.Mesh(new THREE.SphereGeometry(p[3], 16, 14), m);
      puff.position.set(p[0], p[1], p[2]);
      g.add(puff);
    }
    return g;
  };

  Spatial3DScene.prototype.createOrangeSlice = function () {
    var g = new THREE.Group();
    // Outer orange peel ring
    var peel = new THREE.Mesh(new THREE.TorusGeometry(0.95, 0.11, 14, 36), this.materials.orangeRind);
    g.add(peel);

    // Inner white pith disc
    var pith = new THREE.Mesh(new THREE.CylinderGeometry(0.92, 0.92, 0.16, 32), this.materials.creamWhite);
    pith.rotation.x = Math.PI / 2;
    g.add(pith);

    // 8 juicy orange pulp wedges on both front & back
    var wedges = 8;
    for (var i = 0; i < wedges; i++) {
      var a = (i / wedges) * Math.PI * 2;
      var wedge = new THREE.Mesh(
        new THREE.CylinderGeometry(0.76, 0.76, 0.20, 10, 1, false, a + 0.08, (Math.PI * 2) / wedges - 0.16),
        this.materials.orangePulp
      );
      wedge.rotation.x = Math.PI / 2;
      g.add(wedge);
    }
    return g;
  };

  Spatial3DScene.prototype.createDonut = function () {
    var g = new THREE.Group();
    var dough = new THREE.Mesh(new THREE.TorusGeometry(0.78, 0.34, 20, 44), this.materials.donutDough);
    g.add(dough);

    // Glossy icing cap slightly raised on +Z face
    var icing = new THREE.Mesh(new THREE.TorusGeometry(0.78, 0.31, 18, 44), this.materials.donutIcing);
    icing.scale.set(1.02, 1.02, 0.56);
    icing.position.z = 0.16;
    g.add(icing);

    // Sprinkles (using CylinderGeometry — safe on Three.js r128!)
    var sprinkleColors = [0xFFF3B0, 0x6EE7B7, 0xFFFFFF, 0xFBBF24, 0x7DD3FC];
    var spGeo = new THREE.CylinderGeometry(0.032, 0.032, 0.17, 6);
    for (var i = 0; i < 16; i++) {
      var a = (i / 16) * Math.PI * 2 + 0.1;
      var r = 0.68 + (i % 3) * 0.11;
      var spMat = new THREE.MeshStandardMaterial({ color: sprinkleColors[i % sprinkleColors.length], roughness: 0.35 });
      var sp = new THREE.Mesh(spGeo, spMat);
      sp.position.set(Math.cos(a) * r, Math.sin(a) * r, 0.34);
      sp.rotation.set(0.1, 0.1, a * 1.9 + 0.6);
      g.add(sp);
    }
    return g;
  };

  Spatial3DScene.prototype.createCroissant = function () {
    var g = new THREE.Group();
    var segments = 7;
    for (var i = 0; i < segments; i++) {
      var t = (i / (segments - 1)) - 0.5; // -0.5 .. 0.5
      var angle = t * 2.15;
      var radius = 0.92;
      var thickness = 0.42 - Math.abs(t) * 0.42;
      var seg = new THREE.Mesh(
        new THREE.SphereGeometry(Math.max(thickness, 0.17), 18, 14),
        i % 2 === 0 ? this.materials.pastryGold : this.materials.pastryCrust
      );
      seg.position.set(Math.sin(angle) * radius, Math.cos(angle) * radius - 0.55, 0);
      seg.scale.set(0.95, 1.32, 0.88);
      seg.rotation.z = -angle;
      g.add(seg);
    }
    return g;
  };

  Spatial3DScene.prototype.createFriedEgg = function () {
    var g = new THREE.Group();
    // Organic white lobes forming a cozy sunny-side-up egg
    var lobes = [
      [0.0, 0.0, 0.78, 0.95],
      [0.44, 0.24, 0.56, 0.82],
      [-0.46, 0.16, 0.52, 0.85],
      [0.12, -0.44, 0.55, 0.82],
      [-0.28, -0.34, 0.44, 0.82],
    ];
    for (var i = 0; i < lobes.length; i++) {
      var l = lobes[i];
      var m = new THREE.Mesh(new THREE.SphereGeometry(l[2], 22, 16), this.materials.creamWhite);
      m.scale.set(l[3], l[3], 0.22);
      m.position.set(l[0], l[1], 0);
      g.add(m);
    }
    // Glossy golden yolk dome
    var yolk = new THREE.Mesh(new THREE.SphereGeometry(0.42, 24, 20), this.materials.eggYolk);
    yolk.scale.set(1.0, 1.0, 0.62);
    yolk.position.set(-0.04, 0.04, 0.12);
    g.add(yolk);
    return g;
  };

  Spatial3DScene.prototype.createStrawberry = function () {
    var g = new THREE.Group();
    var pts = [
      new THREE.Vector2(0.0, -0.82),
      new THREE.Vector2(0.28, -0.58),
      new THREE.Vector2(0.58, -0.10),
      new THREE.Vector2(0.64, 0.34),
      new THREE.Vector2(0.42, 0.64),
      new THREE.Vector2(0.0, 0.68),
    ];
    var body = new THREE.Mesh(new THREE.LatheGeometry(pts, 24), this.materials.strawberrySkin);
    g.add(body);

    // Tiny golden seeds around berry
    var sGeo = new THREE.SphereGeometry(0.042, 6, 6);
    for (var ring = 0; ring < 3; ring++) {
      var ry = -0.36 + ring * 0.34;
      var rr = 0.38 + (ring === 1 ? 0.21 : ring === 2 ? 0.16 : 0.0);
      var cnt = 6 + ring * 2;
      for (var k = 0; k < cnt; k++) {
        var a = (k / cnt) * Math.PI * 2 + ring * 0.4;
        var seed = new THREE.Mesh(sGeo, this.materials.seedGold);
        seed.position.set(Math.cos(a) * rr, ry, Math.sin(a) * rr);
        g.add(seed);
      }
    }

    // Leafy green cap
    for (var i = 0; i < 6; i++) {
      var la = (i / 6) * Math.PI * 2;
      var leaf = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.48, 6), this.materials.leafGreen);
      leaf.position.set(Math.cos(la) * 0.22, 0.68, Math.sin(la) * 0.22);
      leaf.rotation.z = Math.cos(la) * -1.2;
      leaf.rotation.x = Math.sin(la) * 1.2;
      g.add(leaf);
    }
    return g;
  };

  Spatial3DScene.prototype.createMushroom = function () {
    var g = new THREE.Group();
    var stem = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.30, 0.88, 18), this.materials.creamWhite);
    stem.position.y = -0.34;
    g.add(stem);

    var capPts = [
      new THREE.Vector2(0.0, 0.72),
      new THREE.Vector2(0.45, 0.66),
      new THREE.Vector2(0.78, 0.36),
      new THREE.Vector2(0.84, 0.06),
      new THREE.Vector2(0.22, 0.06),
    ];
    var cap = new THREE.Mesh(new THREE.LatheGeometry(capPts, 24), this.materials.mushroomCap);
    g.add(cap);
    var gills = new THREE.Mesh(new THREE.CylinderGeometry(0.76, 0.76, 0.04, 24), this.materials.creamWhite);
    gills.position.y = 0.06;
    g.add(gills);
    return g;
  };

  Spatial3DScene.prototype.addSculpture = function (mesh, basePos, speed, bobAmp, bobPhase) {
    mesh.position.set(basePos[0], basePos[1], basePos[2]);
    this.rootGroup.add(mesh);
    this.sculptures.push({
      mesh: mesh,
      baseY: basePos[1],
      baseX: basePos[0],
      baseZ: basePos[2],
      speed: speed,
      bobAmp: bobAmp,
      bobPhase: bobPhase,
    });
  };

  Spatial3DScene.prototype.buildSculptures = function () {
    // Recognizable 3D food items orbiting cleanly around the perimeter so content stays crisp!

    // 1. Top-Right: Fresh Red Tomato
    var tomato = this.createTomato();
    tomato.scale.setScalar(1.02);
    this.addSculpture(tomato, [6.7, 3.0, -2.8], [0.16, 0.30, 0.06], 0.34, 0.2);

    // 2. Right-Mid: Ripe Avocado Half
    var avocado = this.createAvocado();
    avocado.scale.setScalar(0.95);
    avocado.rotation.set(0.2, -0.5, 0.32);
    this.addSculpture(avocado, [7.9, -0.3, -3.5], [0.12, 0.24, -0.09], 0.32, 1.5);

    // 3. Bottom-Right: Juicy Orange Slice
    var orange = this.createOrangeSlice();
    orange.scale.setScalar(1.0);
    orange.rotation.set(0.22, -0.45, 0.15);
    this.addSculpture(orange, [6.9, -3.2, -3.1], [0.14, 0.36, 0.12], 0.28, 2.8);

    // 4. Top-Left: Flaky Golden Croissant
    var croissant = this.createCroissant();
    croissant.scale.setScalar(0.92);
    croissant.rotation.set(0.28, 0.45, -0.35);
    this.addSculpture(croissant, [-6.8, 3.0, -3.0], [0.14, 0.22, 0.09], 0.38, 0.7);

    // 5. Left-Mid: Glossy Red Apple
    var apple = this.createApple();
    apple.scale.setScalar(0.92);
    apple.rotation.set(0.18, 0.3, -0.2);
    this.addSculpture(apple, [-7.9, 0.0, -3.6], [0.12, -0.28, 0.07], 0.30, 2.1);

    // 6. Bottom-Left: Vibrant Carrot
    var carrot = this.createCarrot();
    carrot.scale.setScalar(0.95);
    carrot.rotation.set(0.22, 0.15, -0.62);
    this.addSculpture(carrot, [-6.6, -2.9, -2.8], [0.11, 0.26, -0.08], 0.34, 3.4);

    // 7. Upper-Center-Left (Far Depth): Strawberry Glazed Donut
    var donut = this.createDonut();
    donut.scale.setScalar(0.76);
    donut.rotation.set(-0.35, 0.4, 0.25);
    this.addSculpture(donut, [-3.3, 4.1, -6.2], [0.22, 0.28, -0.14], 0.26, 4.1);

    // 8. Upper-Center-Right (Far Depth): Sunny-Side-Up Egg
    var egg = this.createFriedEgg();
    egg.scale.setScalar(0.82);
    egg.rotation.set(-0.42, -0.3, 0.2);
    this.addSculpture(egg, [2.7, 4.2, -6.8], [0.12, -0.16, 0.14], 0.24, 5.2);

    // 9. Bottom-Center-Left (Depth): Broccoli Floret
    var broccoli = this.createBroccoli();
    broccoli.scale.setScalar(0.86);
    broccoli.rotation.set(0.22, 0.5, 0.28);
    this.addSculpture(broccoli, [-2.8, -4.1, -6.4], [0.15, 0.26, 0.07], 0.24, 1.9);

    // 10. Bottom-Center-Right (Depth): Fresh Strawberry
    var strawberry = this.createStrawberry();
    strawberry.scale.setScalar(0.88);
    strawberry.rotation.set(0.25, -0.4, -0.32);
    this.addSculpture(strawberry, [3.0, -4.0, -5.8], [0.18, 0.34, -0.08], 0.28, 3.0);

    // 11. Mid-Far Background: Button Mushroom
    var mushroom = this.createMushroom();
    mushroom.scale.setScalar(0.82);
    mushroom.rotation.set(0.32, 0.25, -0.38);
    this.addSculpture(mushroom, [0.0, 4.6, -8.2], [0.10, 0.20, 0.08], 0.22, 4.7);
  };

  Spatial3DScene.prototype.buildParticleField = function () {
    var count = 150;
    var positions = new Float32Array(count * 3);
    for (var i = 0; i < count; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 26;
      positions[i * 3 + 1] = (Math.random() - 0.5) * 16;
      positions[i * 3 + 2] = -Math.random() * 14 - 1.2;
    }

    var geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    var mat = new THREE.PointsMaterial({
      size: 0.085,
      color: 0xD5A36A,
      transparent: true,
      opacity: 0.58,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this.particles = new THREE.Points(geo, mat);
    this.rootGroup.add(this.particles);
  };

  Spatial3DScene.prototype.applyTheme = function () {
    if (!this.scene) return;
    var dark = isDarkTheme();
    this.scene.fog.color.setHex(dark ? 0x121714 : 0xF5F2EA);
    this.scene.fog.density = dark ? 0.022 : 0.025;

    if (this.hemiLight) {
      this.hemiLight.intensity = dark ? 0.92 : 1.12;
      this.hemiLight.color.setHex(dark ? 0xFFF7E8 : 0xFFFDF8);
      this.hemiLight.groundColor.setHex(dark ? 0x24302A : 0x5A6658);
    }
    if (this.keyLight) {
      this.keyLight.color.setHex(0xFFF8EC);
      this.keyLight.intensity = dark ? 1.25 : 1.18;
    }
    if (this.rimLight) {
      this.rimLight.color.setHex(dark ? 0xFFD9A6 : 0xFFE3BE);
      this.rimLight.intensity = dark ? 1.15 : 0.85;
    }
    if (this.accentLight) {
      this.accentLight.color.setHex(dark ? 0xB8E2CF : 0xEEF5EE);
      this.accentLight.intensity = dark ? 0.85 : 0.72;
    }
    if (this.particles && this.particles.material) {
      this.particles.material.color.setHex(dark ? 0xE8C48A : 0xC89650);
      this.particles.material.opacity = dark ? 0.52 : 0.28;
      this.particles.material.blending = dark ? THREE.AdditiveBlending : THREE.NormalBlending;
    }
  };

  Spatial3DScene.prototype.setPage = function (page) {
    var preset = PAGE_PRESETS[page] || PAGE_PRESETS.kitchen;
    this.camTarget.x = preset.cam[0];
    this.camTarget.y = preset.cam[1];
    this.camTarget.z = preset.cam[2];
    this.routeRot.tx = preset.rot[0];
    this.routeRot.ty = preset.rot[1];
  };

  Spatial3DScene.prototype.bindEvents = function () {
    var self = this;

    window.addEventListener('pointermove', function (e) {
      self.pointer.tx = (e.clientX / Math.max(window.innerWidth, 1) - 0.5) * 2;
      self.pointer.ty = (e.clientY / Math.max(window.innerHeight, 1) - 0.5) * 2;
    }, { passive: true });

    var onScroll = function () {
      var mainEl = document.getElementById('kmMainContent');
      var y = window.scrollY || 0;
      if (mainEl && mainEl.scrollTop > y) y = mainEl.scrollTop;
      self.targetScrollY = y;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    var mainEl = document.getElementById('kmMainContent');
    if (mainEl) mainEl.addEventListener('scroll', onScroll, { passive: true });

    window.addEventListener('resize', function () {
      if (!self.renderer || !self.camera) return;
      var w = window.innerWidth;
      var h = window.innerHeight;
      self.camera.aspect = w / Math.max(h, 1);
      self.camera.updateProjectionMatrix();
      self.renderer.setSize(w, h);
    });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        self.stop();
      } else if (isEnabled && !reducedMotion && self.webglOk) {
        self.start();
      }
    });

    this.canvas.addEventListener('webglcontextlost', function (e) {
      e.preventDefault();
      self.stop();
      document.documentElement.classList.add('s3d-webgl-fallback');
    });
  };

  Spatial3DScene.prototype.renderFrame = function (dt) {
    if (!this.renderer || !this.scene || !this.camera) return;
    var t = this.clock ? this.clock.getElapsedTime() : 0;

    // Spring-smooth pointer, scroll & route camera choreography
    this.pointer.x += (this.pointer.tx - this.pointer.x) * 0.055;
    this.pointer.y += (this.pointer.ty - this.pointer.y) * 0.055;
    this.scrollY += (this.targetScrollY - this.scrollY) * 0.07;

    this.camPos.x += (this.camTarget.x - this.camPos.x) * 0.04;
    this.camPos.y += (this.camTarget.y - this.camPos.y) * 0.04;
    this.camPos.z += (this.camTarget.z - this.camPos.z) * 0.04;

    this.routeRot.x += (this.routeRot.tx - this.routeRot.x) * 0.04;
    this.routeRot.y += (this.routeRot.ty - this.routeRot.y) * 0.04;

    var scrollNorm = Math.min(this.scrollY / 900, 1.8);

    this.camera.position.x = this.camPos.x + this.pointer.x * 1.15;
    this.camera.position.y = this.camPos.y - this.pointer.y * 0.75 - scrollNorm * 1.6;
    this.camera.position.z = this.camPos.z - scrollNorm * 0.85;
    this.camera.lookAt(0, -scrollNorm * 0.8, -3.5);

    this.rootGroup.rotation.x = this.routeRot.x + this.pointer.y * 0.05 + scrollNorm * 0.09;
    this.rootGroup.rotation.y = this.routeRot.y + this.pointer.x * 0.08 + Math.sin(t * 0.14) * 0.04;

    for (var i = 0; i < this.sculptures.length; i++) {
      var s = this.sculptures[i];
      s.mesh.rotation.x += s.speed[0] * dt;
      s.mesh.rotation.y += s.speed[1] * dt;
      s.mesh.rotation.z += s.speed[2] * dt;
      s.mesh.position.y = s.baseY + Math.sin(t * 0.72 + s.bobPhase) * s.bobAmp;
    }

    if (this.particles) {
      this.particles.rotation.y = t * 0.025 + this.pointer.x * 0.05;
      this.particles.rotation.x = Math.sin(t * 0.1) * 0.03 - this.pointer.y * 0.04;
    }

    this.renderer.render(this.scene, this.camera);
  };

  Spatial3DScene.prototype.start = function () {
    if (this.running || !this.webglOk || !isEnabled || reducedMotion) return;
    this.running = true;
    var self = this;
    var last = performance.now();

    function tick(now) {
      if (!self.running) return;
      var dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      self.renderFrame(dt);
      self.rafId = window.requestAnimationFrame(tick);
    }

    this.rafId = window.requestAnimationFrame(tick);
  };

  Spatial3DScene.prototype.stop = function () {
    this.running = false;
    if (this.rafId) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  };

  /* ======================================================================
   * 2. INTERACTIVE 3D TILT CARDS + OPTICAL GLARE
   * ====================================================================== */

  // Intentionally excludes liquid_glass.js ELASTIC_SELECTOR buttons/pills
  // and full-screen modals so transforms never collide!
  var TILT_SELECTOR = [
    '.kitchen-card',
    '.food-card',
    '.rescue-recipe-card',
    '.settings-section-card',
    '.empty-state-card',
    '.km-stat-card',
    '.lak-stat-box',
    '.lak-card',
    '.cook-step',
  ].join(',');

  var REVEAL_SELECTOR = [
    '.kitchen-card',
    '.food-card',
    '.rescue-recipe-card',
    '.settings-section-card',
    '.lak-card',
    '.empty-state-card',
    'section.grid.rounded-2xl',
    '.s3d-hero-stage',
  ].join(',');

  var revealObserver = null;
  var wiredCards = new WeakSet();
  var heroWired = new WeakSet();

  function maxTiltFor(el) {
    var rect = el.getBoundingClientRect();
    if (rect.width > 760) return 2.4; // large panels stay ultra subtle & steady
    if (rect.width > 480) return 4.2;
    return 6.8;
  }

  function wireTiltCard(el) {
    if (wiredCards.has(el)) return;
    if (el.closest('[id$="Modal"], #kmCommandPaletteModal, #kmConfirmModal, #jarvis-panel')) return;

    wiredCards.add(el);
    el.classList.add('s3d-tilt-card');

    if (!el.querySelector(':scope > .s3d-glare')) {
      var glare = document.createElement('span');
      glare.className = 's3d-glare';
      glare.setAttribute('aria-hidden', 'true');
      el.insertBefore(glare, el.firstChild);
    }

    var raf = 0;
    var latestEvt = null;

    function update() {
      raf = 0;
      if (!isEnabled || reducedMotion || !latestEvt) return;
      var rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;

      var x = (latestEvt.clientX - rect.left) / rect.width;
      var y = (latestEvt.clientY - rect.top) / rect.height;
      var clampedX = Math.max(0, Math.min(1, x));
      var clampedY = Math.max(0, Math.min(1, y));
      var maxDeg = maxTiltFor(el);

      var ry = (clampedX - 0.5) * 2 * maxDeg;
      var rx = (0.5 - clampedY) * 2 * maxDeg;

      el.style.setProperty('--s3d-rx', rx.toFixed(2) + 'deg');
      el.style.setProperty('--s3d-ry', ry.toFixed(2) + 'deg');
      el.style.setProperty('--s3d-tz', (rect.width > 640 ? 6 : 14) + 'px');
      el.style.setProperty('--s3d-ty', (rect.width > 640 ? -2 : -4) + 'px');
      el.style.setProperty('--s3d-gx', (clampedX * 100).toFixed(1) + '%');
      el.style.setProperty('--s3d-gy', (clampedY * 100).toFixed(1) + '%');
      el.classList.add('s3d-tilting');
    }

    el.addEventListener('pointermove', function (e) {
      if (!isEnabled || reducedMotion || e.pointerType === 'touch') return;
      latestEvt = e;
      if (!raf) raf = window.requestAnimationFrame(update);
    }, { passive: true });

    el.addEventListener('pointerleave', function () {
      latestEvt = null;
      if (raf) {
        window.cancelAnimationFrame(raf);
        raf = 0;
      }
      el.classList.remove('s3d-tilting');
      el.style.setProperty('--s3d-rx', '0deg');
      el.style.setProperty('--s3d-ry', '0deg');
      el.style.setProperty('--s3d-tz', '0px');
      el.style.setProperty('--s3d-ty', '0px');
    });
  }

  function wireHeroStage(stage) {
    if (heroWired.has(stage)) return;
    heroWired.add(stage);

    stage.addEventListener('pointermove', function (e) {
      if (!isEnabled || reducedMotion || e.pointerType === 'touch') return;
      var rect = stage.getBoundingClientRect();
      var px = (e.clientX - rect.left) / Math.max(rect.width, 1) - 0.5;
      var py = (e.clientY - rect.top) / Math.max(rect.height, 1) - 0.5;
      stage.style.setProperty('--s3d-hero-ry', (px * 28).toFixed(2) + 'deg');
      stage.style.setProperty('--s3d-hero-rx', (-py * 24 + 8).toFixed(2) + 'deg');
    }, { passive: true });

    stage.addEventListener('pointerleave', function () {
      stage.style.setProperty('--s3d-hero-ry', '-10deg');
      stage.style.setProperty('--s3d-hero-rx', '10deg');
    });
  }

  function setupRevealObserver() {
    if (revealObserver || typeof IntersectionObserver === 'undefined') return;
    revealObserver = new IntersectionObserver(function (entries) {
      for (var i = 0; i < entries.length; i++) {
        var entry = entries[i];
        if (entry.isIntersecting) {
          entry.target.classList.add('s3d-revealed');
          revealObserver.unobserve(entry.target);
        }
      }
    }, { threshold: 0.06, rootMargin: '0px 0px -24px 0px' });
  }

  function tagReveal(el, index) {
    if (el.classList.contains('s3d-revealed')) return;
    if (el.closest('[id$="Modal"], #kmCommandPaletteModal, #kmConfirmModal, #jarvis-panel')) return;

    var rect = el.getBoundingClientRect();
    // Above-the-fold elements reveal smoothly right away without waiting for scroll
    el.style.setProperty('--s3d-delay', Math.min((index % 8) * 50, 350) + 'ms');
    if (rect.top < window.innerHeight * 0.96 || reducedMotion || !isEnabled) {
      el.classList.add('s3d-reveal', 's3d-revealed');
    } else if (revealObserver) {
      el.classList.add('s3d-reveal');
      revealObserver.observe(el);
    }
  }

  function scanDom(root) {
    var scope = root && root.querySelectorAll ? root : document;
    var cards = scope.querySelectorAll(TILT_SELECTOR);
    if (root && root.nodeType === 1 && root.matches && root.matches(TILT_SELECTOR)) {
      wireTiltCard(root);
    }
    for (var i = 0; i < cards.length; i++) {
      wireTiltCard(cards[i]);
    }

    var heroes = scope.querySelectorAll('.s3d-hero-stage');
    for (var h = 0; h < heroes.length; h++) {
      wireHeroStage(heroes[h]);
    }

    var reveals = scope.querySelectorAll(REVEAL_SELECTOR);
    for (var r = 0; r < reveals.length; r++) {
      tagReveal(reveals[r], r);
    }
  }

  /* ======================================================================
   * 3. INIT, THEME WATCHER, PJAX HOOKS & PUBLIC API
   * ====================================================================== */

  var sceneInstance = null;

  function setEnabled(next) {
    isEnabled = Boolean(next) && !reducedMotion;
    try {
      window.localStorage.setItem(STORAGE_KEY, isEnabled ? 'on' : 'off');
    } catch (_e) {}
    applyRootFlag();

    if (sceneInstance) {
      if (isEnabled && sceneInstance.webglOk) {
        sceneInstance.start();
      } else {
        sceneInstance.stop();
      }
    }
  }

  function init() {
    applyRootFlag();
    setupRevealObserver();
    scanDom(document);
    sceneInstance = new Spatial3DScene();

    // Sync theme changes (Light <-> Dark) immediately into Three.js lighting
    var themeObserver = new MutationObserver(function () {
      if (sceneInstance) sceneInstance.applyTheme();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class'],
    });

    // Sync PJAX route changes & history navigation to the 3D camera preset + toggle pill state
    var syncPageState = function () {
      applyRootFlag();
      var page = currentPage();
      if (sceneInstance) sceneInstance.setPage(page);
      scanDom(document.getElementById('kmMainContent') || document);
    };
    document.addEventListener('km:pageloaded', syncPageState);
    window.addEventListener('popstate', syncPageState);

    var pageObserver = new MutationObserver(function () {
      if (sceneInstance) sceneInstance.setPage(currentPage());
    });
    pageObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ['data-page'],
    });

    // Auto-enhance dynamically rendered pantry/recipe/cart/meal cards
    var domObserver = new MutationObserver(function (mutations) {
      var shouldScan = false;
      for (var m = 0; m < mutations.length; m++) {
        var added = mutations[m].addedNodes;
        for (var n = 0; n < added.length; n++) {
          var node = added[n];
          if (node.nodeType === 1 && !node.classList.contains('s3d-glare')) {
            shouldScan = true;
            break;
          }
        }
        if (shouldScan) break;
      }
      if (shouldScan) scanDom(document.getElementById('kmMainContent') || document);
    });
    domObserver.observe(document.body, { childList: true, subtree: true });

    // Delegated toggle button handler (survives PJAX swapping top bar inside #kmMainContent)
    document.addEventListener('click', function (e) {
      var target = e.target && e.target.closest ? e.target.closest('#km3dToggleBtn, #km3dMobileToggleBtn') : null;
      if (target) {
        setEnabled(!isEnabled);
      }
    });
  }

  window.kmSpatial3D = {
    version: '1.0.0',
    isEnabled: function () { return isEnabled; },
    setEnabled: setEnabled,
    toggle: function () { setEnabled(!isEnabled); },
    setPage: function (page) { if (sceneInstance) sceneInstance.setPage(page); },
    refresh: function () { scanDom(document); },
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

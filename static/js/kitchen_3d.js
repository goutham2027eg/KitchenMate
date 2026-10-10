/**
 * Kitchen Mate v2 — "Kitchen Intelligence" 3D Interactive Scene (Three.js)
 * Lightweight, 60fps, Stylized Culinary Environment with Raycasting & State Dynamics
 */

class Kitchen3DExperience {
  constructor(containerId = 'kitchen3dContainer') {
    this.container = document.getElementById(containerId);
    if (!this.container) return;

    this.scene = null;
    this.camera = null;
    this.renderer = null;
    this.interactiveObjects = [];
    this.hoveredObject = null;
    this.raycaster = new THREE.Raycaster();
    this.mouse = new THREE.Vector2(-999, -999);
    this.targetCameraPos = new THREE.Vector3(0, 0, 4.2);
    this.isRendering = false;
    this.animationFrameId = null;
    this.clock = new THREE.Clock();
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // 3D Scene Specific Components
    this.aiCoreGroup = null;
    this.aiOrbLight = null;
    this.dairyGroup = null;
    this.dairyHalo = null;
    this.produceGroup = null;
    this.spiceGroup = null;
    this.panGroup = null;
    this.particles = null;

    // State Tracking
    this.aiState = 'idle'; // idle | listening | thinking | speaking | done
    this.hasExpiringItems = false;

    this.init();
  }

  static isWebGLAvailable() {
    try {
      const canvas = document.createElement('canvas');
      return !!(window.WebGLRenderingContext && (canvas.getContext('webgl') || canvas.getContext('experimental-webgl')));
    } catch (e) {
      return false;
    }
  }

  init() {
    if (!Kitchen3DExperience.isWebGLAvailable() || typeof THREE === 'undefined') {
      console.info('[Kitchen3D] WebGL not available or Three.js not loaded. Falling back to 2D.');
      if (this.container) this.container.classList.add('webgl-unavailable');
      return;
    }

    try {
      this.setupScene();
      this.setupLighting();
      this.buildKitchenIntelligenceObjects();
      this.setupEventListeners();
      this.setupIntersectionObserver();
      this.checkExpiryStatus();
      this.startRenderLoop();
    } catch (err) {
      console.warn('[Kitchen3D] Initialization fallback:', err);
      if (this.container) this.container.classList.add('webgl-unavailable');
    }
  }

  setupScene() {
    const width = this.container.clientWidth || 400;
    const height = this.container.clientHeight || 280;

    this.scene = new THREE.Scene();

    this.camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 50);
    this.camera.position.set(0, 0, 4.2);

    this.renderer = new THREE.WebGLRenderer({
      alpha: true,
      antialias: true,
      powerPreference: 'high-performance'
    });
    this.renderer.setSize(width, height);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.95;

    this.renderer.domElement.className = 'kitchen-3d-canvas';
    this.container.appendChild(this.renderer.domElement);
  }

  setupLighting() {
    // Soft Warm Ivory/Saffron Ambient (Atmospheric Background)
    const ambientLight = new THREE.AmbientLight(0xFFFBEB, 0.75);
    this.scene.add(ambientLight);

    // Subtle Key Light
    const sunLight = new THREE.DirectionalLight(0xF59E0B, 0.9);
    sunLight.position.set(4, 6, 4);
    this.scene.add(sunLight);

    // Soft Rim Fill Light
    const fillLight = new THREE.DirectionalLight(0x10B981, 0.4);
    fillLight.position.set(-4, -2, 2);
    this.scene.add(fillLight);

    // Soft Ambient Hero Core Point Light
    this.aiOrbLight = new THREE.PointLight(0xF59E0B, 1.0, 5);
    this.aiOrbLight.position.set(0, 0, 0);
    this.scene.add(this.aiOrbLight);
  }

  buildKitchenIntelligenceObjects() {
    // ═════════════════════════════════════════════════════════
    // 1. CENTRAL AI INTELLIGENCE CORE (Maya / Ravi Brain)
    // ═════════════════════════════════════════════════════════
    this.aiCoreGroup = new THREE.Group();
    this.aiCoreGroup.position.set(0, 0.1, 0);

    // Core Glowing Sphere
    const coreGeo = new THREE.SphereGeometry(0.48, 32, 32);
    const coreMat = new THREE.MeshStandardMaterial({
      color: 0xF59E0B,
      emissive: 0xD97706,
      emissiveIntensity: 0.6,
      roughness: 0.2,
      metalness: 0.5
    });
    const coreMesh = new THREE.Mesh(coreGeo, coreMat);
    this.aiCoreGroup.add(coreMesh);

    // Outer Aura Shield
    const auraGeo = new THREE.SphereGeometry(0.58, 24, 24);
    const auraMat = new THREE.MeshStandardMaterial({
      color: 0xFDE68A,
      transparent: true,
      opacity: 0.25,
      roughness: 0.1,
      metalness: 0.8
    });
    const auraMesh = new THREE.Mesh(auraGeo, auraMat);
    this.aiCoreGroup.add(auraMesh);

    // Orbital Ring 1 (Saffron)
    const ring1Geo = new THREE.TorusGeometry(0.82, 0.022, 16, 64);
    const ring1Mat = new THREE.MeshStandardMaterial({
      color: 0xFBBF24,
      emissive: 0xB45309,
      emissiveIntensity: 0.4,
      metalness: 0.8,
      roughness: 0.2
    });
    const ring1 = new THREE.Mesh(ring1Geo, ring1Mat);
    ring1.rotation.x = Math.PI / 3;
    ring1.rotation.y = Math.PI / 6;
    this.aiCoreGroup.add(ring1);
    this.aiCoreGroup.ring1 = ring1;

    // Orbital Ring 2 (Emerald / Gold Accent)
    const ring2Geo = new THREE.TorusGeometry(0.96, 0.018, 16, 64);
    const ring2Mat = new THREE.MeshStandardMaterial({
      color: 0x34D399,
      emissive: 0x059669,
      emissiveIntensity: 0.3,
      metalness: 0.8,
      roughness: 0.2
    });
    const ring2 = new THREE.Mesh(ring2Geo, ring2Mat);
    ring2.rotation.x = -Math.PI / 4;
    ring2.rotation.z = Math.PI / 5;
    this.aiCoreGroup.add(ring2);
    this.aiCoreGroup.ring2 = ring2;

    this.aiCoreGroup.userData = {
      name: 'AI Kitchen Brain',
      badge: '✨ Active Companion',
      desc: 'Real-time pantry intelligence, voice cooking assistant & recipes',
      action: 'talk',
      baseY: 0.1
    };
    this.scene.add(this.aiCoreGroup);
    this.interactiveObjects.push(this.aiCoreGroup);

    // ═════════════════════════════════════════════════════════
    // 2. STYLIZED FRESH PRODUCE (Emerald Apple / Fruit)
    // ═════════════════════════════════════════════════════════
    this.produceGroup = new THREE.Group();
    this.produceGroup.position.set(-1.8, 0.2, 0.2);

    const appleBodyGeo = new THREE.SphereGeometry(0.38, 24, 24);
    appleBodyGeo.scale(1, 0.9, 1);
    const appleMat = new THREE.MeshStandardMaterial({
      color: 0x10B981,
      roughness: 0.25,
      metalness: 0.15
    });
    const appleBody = new THREE.Mesh(appleBodyGeo, appleMat);
    this.produceGroup.add(appleBody);

    // Stem
    const stemGeo = new THREE.CylinderGeometry(0.02, 0.025, 0.18, 8);
    const stemMat = new THREE.MeshStandardMaterial({ color: 0x78350F, roughness: 0.8 });
    const stem = new THREE.Mesh(stemGeo, stemMat);
    stem.position.set(0, 0.38, 0);
    stem.rotation.z = -0.2;
    this.produceGroup.add(stem);

    // Leaf
    const leafGeo = new THREE.ConeGeometry(0.08, 0.2, 4);
    const leafMat = new THREE.MeshStandardMaterial({ color: 0x34D399, roughness: 0.4 });
    const leaf = new THREE.Mesh(leafGeo, leafMat);
    leaf.position.set(0.08, 0.4, 0);
    leaf.rotation.z = Math.PI / 3;
    leaf.scale.set(1, 1, 0.3);
    this.produceGroup.add(leaf);

    this.produceGroup.userData = {
      name: 'Fresh Kitchen Produce',
      badge: '🥗 100% Fresh',
      desc: 'Monitored pantry vegetables & farm fresh ingredients',
      action: 'kitchen',
      baseY: 0.2
    };
    this.scene.add(this.produceGroup);
    this.interactiveObjects.push(this.produceGroup);

    // ═════════════════════════════════════════════════════════
    // 3. STYLIZED DAIRY VESSEL / MILK BOTTLE (With Expiry Halo)
    // ═════════════════════════════════════════════════════════
    this.dairyGroup = new THREE.Group();
    this.dairyGroup.position.set(1.85, 0.15, 0.2);

    // Glass bottle
    const bottleGeo = new THREE.CylinderGeometry(0.18, 0.26, 0.65, 24);
    const bottleMat = new THREE.MeshStandardMaterial({
      color: 0xFFFFFF,
      roughness: 0.15,
      metalness: 0.1,
      transparent: true,
      opacity: 0.88
    });
    const bottle = new THREE.Mesh(bottleGeo, bottleMat);
    this.dairyGroup.add(bottle);

    // Cork Stopper
    const corkGeo = new THREE.CylinderGeometry(0.12, 0.14, 0.12, 16);
    const corkMat = new THREE.MeshStandardMaterial({ color: 0xD97706, roughness: 0.9 });
    const cork = new THREE.Mesh(corkGeo, corkMat);
    cork.position.set(0, 0.38, 0);
    this.dairyGroup.add(cork);

    // Expiry Warning Pulse Ring (Dynamic Halo)
    const haloGeo = new THREE.TorusGeometry(0.38, 0.02, 12, 32);
    const haloMat = new THREE.MeshStandardMaterial({
      color: 0xF59E0B,
      emissive: 0xEF4444,
      emissiveIntensity: 0.6,
      transparent: true,
      opacity: 0.75
    });
    this.dairyHalo = new THREE.Mesh(haloGeo, haloMat);
    this.dairyHalo.rotation.x = Math.PI / 2;
    this.dairyHalo.position.set(0, -0.28, 0);
    this.dairyGroup.add(this.dairyHalo);

    this.dairyGroup.userData = {
      name: 'Dairy & Fresh Perishables',
      badge: '⏳ Freshness Timeline',
      desc: 'Monitors shelf life & automated zero-waste expiry alerts',
      action: 'use_first',
      baseY: 0.15
    };
    this.scene.add(this.dairyGroup);
    this.interactiveObjects.push(this.dairyGroup);

    // ═════════════════════════════════════════════════════════
    // 4. STYLIZED HERITAGE SPICE HANDI (Indian Terracotta Pot)
    // ═════════════════════════════════════════════════════════
    this.spiceGroup = new THREE.Group();
    this.spiceGroup.position.set(0.9, -0.85, 0.5);

    const potGeo = new THREE.SphereGeometry(0.35, 20, 20);
    potGeo.scale(1.1, 0.85, 1.1);
    const potMat = new THREE.MeshStandardMaterial({
      color: 0xC2410C,
      roughness: 0.75,
      metalness: 0.1
    });
    const pot = new THREE.Mesh(potGeo, potMat);
    this.spiceGroup.add(pot);

    // Gold Rim
    const rimGeo = new THREE.TorusGeometry(0.24, 0.028, 12, 32);
    const rimMat = new THREE.MeshStandardMaterial({
      color: 0xFBBF24,
      metalness: 0.85,
      roughness: 0.2
    });
    const rim = new THREE.Mesh(rimGeo, rimMat);
    rim.rotation.x = Math.PI / 2;
    rim.position.set(0, 0.22, 0);
    this.spiceGroup.add(rim);

    this.spiceGroup.userData = {
      name: 'Heritage Spice Handi',
      badge: '🌶️ Paati\'s Heritage',
      desc: 'Authentic Indian spice pantry & grandmother recipe secrets',
      action: 'recipes',
      baseY: -0.85
    };
    this.scene.add(this.spiceGroup);
    this.interactiveObjects.push(this.spiceGroup);

    // ═════════════════════════════════════════════════════════
    // 5. STYLIZED COOKING PAN / SKILLET (Guided Cooking)
    // ═════════════════════════════════════════════════════════
    this.panGroup = new THREE.Group();
    this.panGroup.position.set(-0.95, -0.85, 0.45);

    const panBodyGeo = new THREE.CylinderGeometry(0.36, 0.32, 0.14, 24);
    const panMat = new THREE.MeshStandardMaterial({
      color: 0x292524,
      metalness: 0.9,
      roughness: 0.3
    });
    const panBody = new THREE.Mesh(panBodyGeo, panMat);
    this.panGroup.add(panBody);

    // Pan Handle
    const handleGeo = new THREE.CylinderGeometry(0.035, 0.04, 0.45, 12);
    const handleMat = new THREE.MeshStandardMaterial({ color: 0x78350F, roughness: 0.7 });
    const handle = new THREE.Mesh(handleGeo, handleMat);
    handle.rotation.z = Math.PI / 3;
    handle.position.set(-0.35, 0.12, 0);
    this.panGroup.add(handle);

    this.panGroup.userData = {
      name: 'Step-by-Step Cooking Guide',
      badge: '🍲 Food Rescue Skillet',
      desc: 'Cook delicious meals with stock already in your kitchen',
      action: 'food_rescue',
      baseY: -0.85
    };
    this.scene.add(this.panGroup);
    this.interactiveObjects.push(this.panGroup);

    // ═════════════════════════════════════════════════════════
    // 6. AMBIENT DEPTH SPARKLE PARTICLES
    // ═════════════════════════════════════════════════════════
    const particleCount = 45;
    const particleGeo = new THREE.BufferGeometry();
    const positions = new Float32Array(particleCount * 3);
    const colors = new Float32Array(particleCount * 3);

    for (let i = 0; i < particleCount; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 5.5;
      positions[i * 3 + 1] = (Math.random() - 0.5) * 3.5;
      positions[i * 3 + 2] = (Math.random() - 0.5) * 2.5;

      // Warm Amber & Soft Emerald
      if (Math.random() > 0.35) {
        colors[i * 3] = 0.96;     // r
        colors[i * 3 + 1] = 0.62; // g
        colors[i * 3 + 2] = 0.07; // b
      } else {
        colors[i * 3] = 0.06;     // r
        colors[i * 3 + 1] = 0.72; // g
        colors[i * 3 + 2] = 0.5;  // b
      }
    }

    particleGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    particleGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const particleMat = new THREE.PointsMaterial({
      size: 0.055,
      vertexColors: true,
      transparent: true,
      opacity: 0.75,
      blending: THREE.AdditiveBlending
    });

    this.particles = new THREE.Points(particleGeo, particleMat);
    this.scene.add(this.particles);
  }

  setupEventListeners() {
    const el = this.renderer.domElement;

    // Mouse Move Parallax & Raycasting
    el.addEventListener('mousemove', (e) => {
      const rect = el.getBoundingClientRect();
      this.mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

      if (!this.reducedMotion) {
        this.targetCameraPos.x = this.mouse.x * 0.45;
        this.targetCameraPos.y = this.mouse.y * 0.35;
      }

      this.checkHover();
    }, { passive: true });

    el.addEventListener('mouseleave', () => {
      this.mouse.set(-999, -999);
      this.targetCameraPos.set(0, 0, 4.2);
      this.clearHover();
    });

    // Click Action
    el.addEventListener('click', () => {
      if (this.hoveredObject && this.hoveredObject.userData) {
        this.handleObjectClick(this.hoveredObject.userData);
      }
    });

    // Window Resize
    window.addEventListener('resize', () => {
      if (!this.container || !this.renderer || !this.camera) return;
      const width = this.container.clientWidth || 400;
      const height = this.container.clientHeight || 280;
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(width, height);
    });

    // Listen to JARVIS state changes for AI active mode
    window.addEventListener('jarvis-state-change', (e) => {
      if (e.detail && e.detail.state) {
        this.setAIState(e.detail.state);
      }
    });
  }

  setupIntersectionObserver() {
    if (!('IntersectionObserver' in window)) return;
    const observer = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          if (!this.isRendering) this.startRenderLoop();
        } else {
          if (this.isRendering) this.stopRenderLoop();
        }
      });
    }, { threshold: 0.05 });

    observer.observe(this.container);
  }

  checkHover() {
    if (!this.camera || !this.scene) return;
    this.raycaster.setFromCamera(this.mouse, this.camera);

    const hit = this.raycaster.intersectObjects(this.interactiveObjects, true);

    if (hit.length > 0) {
      let topGroup = hit[0].object;
      while (topGroup.parent && topGroup.parent !== this.scene) {
        topGroup = topGroup.parent;
      }

      if (this.hoveredObject !== topGroup) {
        this.clearHover();
        this.hoveredObject = topGroup;
        this.showTooltip(topGroup.userData);
        document.body.style.cursor = 'pointer';
      }
    } else {
      this.clearHover();
    }
  }

  clearHover() {
    if (this.hoveredObject) {
      this.hoveredObject = null;
      this.hideTooltip();
      document.body.style.cursor = 'default';
    }
  }

  showTooltip(data) {
    if (!data) return;
    let tooltip = document.getElementById('kitchen3dTooltip');
    if (!tooltip) {
      tooltip = document.createElement('div');
      tooltip.id = 'kitchen3dTooltip';
      tooltip.className = 'kitchen-3d-tooltip';
      this.container.appendChild(tooltip);
    }

    tooltip.innerHTML = `
      <div class="flex items-center gap-1.5 font-bold text-xs text-amber-500">
        <span>${data.badge || '✨ Intelligence'}</span>
      </div>
      <div class="font-extrabold text-sm text-stone-900 dark:text-white">${data.name}</div>
      <div class="text-[11px] text-stone-600 dark:text-stone-300 mt-0.5">${data.desc}</div>
      <div class="text-[10px] text-amber-600 dark:text-amber-400 font-bold mt-1.5 flex items-center gap-1">
        <span>👆 Click to explore</span>
      </div>
    `;
    tooltip.classList.add('visible');
  }

  hideTooltip() {
    const tooltip = document.getElementById('kitchen3dTooltip');
    if (tooltip) tooltip.classList.remove('visible');
  }

  handleObjectClick(data) {
    if (!data || !data.action) return;

    if (window.burstConfetti) {
      window.burstConfetti(window.innerWidth / 2, window.innerHeight * 0.3);
    }

    if (data.action === 'talk') {
      window.jarvis?.controller?.toggleListening?.();
      window.showToast?.('Toggled AI Assistant Voice', 'info');
    } else if (data.action === 'use_first') {
      window.location.href = '/use-first';
    } else if (data.action === 'kitchen') {
      window.location.href = '/kitchen';
    } else if (data.action === 'recipes') {
      window.location.href = '/recipes';
    } else if (data.action === 'food_rescue') {
      window.location.href = '/food-rescue';
    }
  }

  async checkExpiryStatus() {
    try {
      const res = await fetch('/api/stats');
      if (res.ok) {
        const stats = await res.json();
        this.hasExpiringItems = stats.expiring_soon > 0;
      }
    } catch (e) {}
  }

  setAIState(state) {
    this.aiState = state;
    if (this.aiOrbLight) {
      if (state === 'listening' || state === 'speaking') {
        this.aiOrbLight.color.setHex(0x10B981);
        this.aiOrbLight.intensity = 2.5;
      } else if (state === 'thinking') {
        this.aiOrbLight.color.setHex(0xFBBF24);
        this.aiOrbLight.intensity = 2.2;
      } else {
        this.aiOrbLight.color.setHex(0xF59E0B);
        this.aiOrbLight.intensity = 1.8;
      }
    }
  }

  startRenderLoop() {
    this.isRendering = true;
    const animate = () => {
      if (!this.isRendering) return;
      this.animationFrameId = requestAnimationFrame(animate);

      const elapsed = this.clock.getElapsedTime();

      // 1. Camera Parallax Lerp
      if (!this.reducedMotion) {
        this.camera.position.x += (this.targetCameraPos.x - this.camera.position.x) * 0.06;
        this.camera.position.y += (this.targetCameraPos.y - this.camera.position.y) * 0.06;
        this.camera.lookAt(0, 0, 0);
      }

      // 2. Animate Central AI Intelligence Core
      if (this.aiCoreGroup) {
        const speed = (this.aiState === 'listening' || this.aiState === 'thinking') ? 2.5 : 1.0;
        this.aiCoreGroup.rotation.y = elapsed * 0.4 * speed;

        if (this.aiCoreGroup.ring1) {
          this.aiCoreGroup.ring1.rotation.z = elapsed * 0.8 * speed;
        }
        if (this.aiCoreGroup.ring2) {
          this.aiCoreGroup.ring2.rotation.z = -elapsed * 0.6 * speed;
        }

        const floatOffset = this.reducedMotion ? 0 : Math.sin(elapsed * 1.5) * 0.05;
        const targetY = (this.hoveredObject === this.aiCoreGroup) ? 0.35 : (this.aiCoreGroup.userData.baseY + floatOffset);
        this.aiCoreGroup.position.y += (targetY - this.aiCoreGroup.position.y) * 0.1;
      }

      // 3. Animate Food Objects (Gentle Floating & Hover Reactions)
      [this.produceGroup, this.dairyGroup, this.spiceGroup, this.panGroup].forEach((grp, idx) => {
        if (!grp) return;
        const phase = idx * 1.2;
        const floatOffset = this.reducedMotion ? 0 : Math.sin(elapsed * 1.2 + phase) * 0.06;
        const isHovered = (this.hoveredObject === grp);

        const targetY = isHovered ? (grp.userData.baseY + 0.28) : (grp.userData.baseY + floatOffset);
        grp.position.y += (targetY - grp.position.y) * 0.1;

        if (!this.reducedMotion) {
          grp.rotation.y = Math.sin(elapsed * 0.6 + phase) * 0.15;
          grp.rotation.z = Math.cos(elapsed * 0.5 + phase) * 0.05;
        }

        const targetScale = isHovered ? 1.08 : 1.0;
        grp.scale.setScalar(grp.scale.x + (targetScale - grp.scale.x) * 0.1);
      });

      // 4. Animate Expiry Alert Halo on Dairy Vessel
      if (this.dairyHalo) {
        if (this.hasExpiringItems) {
          const pulse = (Math.sin(elapsed * 4) + 1) * 0.5;
          this.dairyHalo.material.opacity = 0.4 + pulse * 0.5;
          this.dairyHalo.scale.setScalar(1 + pulse * 0.15);
        } else {
          this.dairyHalo.material.opacity = 0.2;
          this.dairyHalo.scale.set(1, 1, 1);
        }
      }

      // 5. Animate Ambient Sparkles
      if (this.particles && !this.reducedMotion) {
        this.particles.rotation.y = elapsed * 0.04;
        this.particles.rotation.x = Math.sin(elapsed * 0.03) * 0.08;
      }

      this.renderer.render(this.scene, this.camera);
    };

    this.clock.start();
    animate();
  }

  stopRenderLoop() {
    this.isRendering = false;
    if (this.animationFrameId) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
  }
}

// Auto-initialize on DOM ready
document.addEventListener('DOMContentLoaded', () => {
  window.kitchen3D = new Kitchen3DExperience('kitchen3dContainer');
});
document.addEventListener('km:pageloaded', () => {
  const container = document.getElementById('kitchen3dContainer');
  if (container) {
    if (!window.kitchen3D || !window.kitchen3D.renderer) {
      window.kitchen3D = new Kitchen3DExperience('kitchen3dContainer');
    } else {
      window.kitchen3D.container = container;
      window.kitchen3D.init();
    }
  } else if (window.kitchen3D?.stopRenderLoop) {
    window.kitchen3D.stopRenderLoop();
  }
});

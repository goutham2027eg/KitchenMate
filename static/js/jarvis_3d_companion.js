/**
 * Kitchen Mate v2 — Floating 3D JARVIS AI Companion Engine (Three.js)
 * Real-time 3D AI Living Intelligence Core with Layered Geometry, Physics, and State Engine
 */

class Jarvis3DCompanion {
  constructor(canvasId = 'jarvis3dCanvas') {
    this.canvas = document.getElementById(canvasId);
    if (!this.canvas) return;

    this.container = document.getElementById('jarvis-orb-btn') || this.canvas.parentElement;
    this.shadowEl = document.querySelector('.jarvis-3d-shadow');
    this.auraEl = document.querySelector('.jarvis-3d-aura');
    this.badgeEl = document.getElementById('jarvisStateBadge');
    this.alertEl = document.getElementById('jarvis-context-alert');
    this.alertTextEl = document.getElementById('jarvis-alert-text');

    this.scene = null;
    this.camera = null;
    this.renderer = null;
    this.clock = new THREE.Clock();
    this.isRendering = false;
    this.animationFrameId = null;

    // 3D Geometry Layers
    this.companionGroup = new THREE.Group();
    this.outerRing1 = null;
    this.outerRing2 = null;
    this.glassShell = null;
    this.innerCore = null;
    this.centerSpark = null;
    this.particles = null;
    this.coreLight = null;

    // Motion & Physics State
    this.state = 'idle'; // idle | hover | listening | thinking | doing | speaking | done | error
    this.pointer = { x: 0, y: 0, targetX: 0, targetY: 0 };
    this.isHovered = false;
    this.audioWavePhase = 0;
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // State Color Palette
    this.stateColors = {
      idle:        { core: 0xF59E0B, shell: 0xFDE68A, ring: 0xD97706, light: 0xFBBF24, emissive: 0.8 },
      hover:       { core: 0xFBBF24, shell: 0xFEF08A, ring: 0xF59E0B, light: 0xFDE047, emissive: 1.1 },
      listening:   { core: 0x10B981, shell: 0x6EE7B7, ring: 0x059669, light: 0x34D399, emissive: 1.3 },
      thinking:    { core: 0x8B5CF6, shell: 0xC4B5FD, ring: 0x7C3AED, light: 0xA78BFA, emissive: 1.4 },
      processing:  { core: 0x8B5CF6, shell: 0xC4B5FD, ring: 0x7C3AED, light: 0xA78BFA, emissive: 1.4 },
      doing:       { core: 0x6366F1, shell: 0xA5B4FC, ring: 0x4F46E5, light: 0x818CF8, emissive: 1.3 },
      speaking:    { core: 0x06B6D4, shell: 0x7DD3FC, ring: 0x0284C7, light: 0x38BDF8, emissive: 1.4 },
      interrupted: { core: 0xF59E0B, shell: 0xFDE68A, ring: 0xD97706, light: 0xFBBF24, emissive: 1.2 },
      done:        { core: 0x10B981, shell: 0xA7F3D0, ring: 0x047857, light: 0x6EE7B7, emissive: 1.2 },
      error:       { core: 0xEF4444, shell: 0xFCA5A5, ring: 0xDC2626, light: 0xF87171, emissive: 1.5 }
    };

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
    if (!Jarvis3DCompanion.isWebGLAvailable() || typeof THREE === 'undefined') {
      console.info('[JARVIS 3D] WebGL unavailable. 2D companion fallback active.');
      if (this.container) this.container.classList.add('fallback-2d');
      return;
    }

    try {
      this.setupScene();
      this.buildLayeredGeometry();
      this.setupLighting();
      this.setupEvents();
      this.checkFreshnessContext();
      this.startRenderLoop();
      console.info('✨ [JARVIS 3D] Floating 3D AI Companion initialized.');
    } catch (err) {
      console.warn('[JARVIS 3D] Init failed, falling back:', err);
      if (this.container) this.container.classList.add('fallback-2d');
    }
  }

  setupScene() {
    const width = 88;
    const height = 88;

    this.scene = new THREE.Scene();

    this.camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 20);
    this.camera.position.set(0, 0, 4.0);

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      alpha: true,
      antialias: true,
      powerPreference: 'high-performance'
    });
    this.renderer.setSize(width, height);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.2;

    this.scene.add(this.companionGroup);
  }

  buildLayeredGeometry() {
    // 1. OUTER LAYER: Dual Inclined Gyroscopic Orbital Rings
    const ringGeo1 = new THREE.TorusGeometry(1.25, 0.035, 16, 64);
    const ringMat1 = new THREE.MeshStandardMaterial({
      color: 0xF59E0B,
      emissive: 0xD97706,
      emissiveIntensity: 0.6,
      roughness: 0.2,
      metalness: 0.8
    });
    this.outerRing1 = new THREE.Mesh(ringGeo1, ringMat1);
    this.outerRing1.rotation.x = Math.PI * 0.35;
    this.companionGroup.add(this.outerRing1);

    const ringGeo2 = new THREE.TorusGeometry(1.10, 0.025, 16, 64);
    const ringMat2 = new THREE.MeshStandardMaterial({
      color: 0xFDE68A,
      emissive: 0xF59E0B,
      emissiveIntensity: 0.4,
      roughness: 0.3,
      metalness: 0.7
    });
    this.outerRing2 = new THREE.Mesh(ringGeo2, ringMat2);
    this.outerRing2.rotation.y = Math.PI * 0.45;
    this.companionGroup.add(this.outerRing2);

    // 2. MIDDLE LAYER: Translucent Glass Energy Shell
    const shellGeo = new THREE.IcosahedronGeometry(0.85, 3);
    const shellMat = new THREE.MeshPhysicalMaterial({
      color: 0xFFFBEB,
      transmission: 0.75,
      opacity: 0.85,
      transparent: true,
      roughness: 0.15,
      ior: 1.45,
      thickness: 0.5,
      specularIntensity: 1.0,
      clearcoat: 1.0,
      clearcoatRoughness: 0.1
    });
    this.glassShell = new THREE.Mesh(shellGeo, shellMat);
    this.companionGroup.add(this.glassShell);

    // 3. INNER LAYER: Glowing Intelligence Nucleus Core
    const coreGeo = new THREE.SphereGeometry(0.52, 32, 32);
    const coreMat = new THREE.MeshStandardMaterial({
      color: 0xF59E0B,
      emissive: 0xF59E0B,
      emissiveIntensity: 0.85,
      roughness: 0.2,
      metalness: 0.1
    });
    this.innerCore = new THREE.Mesh(coreGeo, coreMat);
    this.companionGroup.add(this.innerCore);

    // 4. CENTER: Concentrated Consciousness Energy Spark
    const sparkGeo = new THREE.SphereGeometry(0.16, 16, 16);
    const sparkMat = new THREE.MeshBasicMaterial({
      color: 0xFFFFFF
    });
    this.centerSpark = new THREE.Mesh(sparkGeo, sparkMat);
    this.companionGroup.add(this.centerSpark);

    // 5. SURROUNDING: Star-Dust Particle Constellation (28 orbiting particles)
    const particleCount = 28;
    const pGeo = new THREE.BufferGeometry();
    const pPositions = new Float32Array(particleCount * 3);
    const pScales = new Float32Array(particleCount);

    for (let i = 0; i < particleCount; i++) {
      const radius = 1.35 + Math.random() * 0.5;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos((Math.random() * 2) - 1);

      pPositions[i * 3]     = radius * Math.sin(phi) * Math.cos(theta);
      pPositions[i * 3 + 1] = radius * Math.sin(phi) * Math.sin(theta);
      pPositions[i * 3 + 2] = radius * Math.cos(phi);
      pScales[i] = Math.random() * 0.8 + 0.4;
    }

    pGeo.setAttribute('position', new THREE.BufferAttribute(pPositions, 3));
    const pMat = new THREE.PointsMaterial({
      color: 0xFDE68A,
      size: 0.07,
      transparent: true,
      opacity: 0.75,
      blending: THREE.AdditiveBlending
    });

    this.particles = new THREE.Points(pGeo, pMat);
    this.companionGroup.add(this.particles);
  }

  setupLighting() {
    const ambientLight = new THREE.AmbientLight(0xFFFBEB, 0.8);
    this.scene.add(ambientLight);

    const dirLight = new THREE.DirectionalLight(0xFFFFFF, 1.2);
    dirLight.position.set(3, 4, 3);
    this.scene.add(dirLight);

    this.coreLight = new THREE.PointLight(0xF59E0B, 1.5, 4.0);
    this.coreLight.position.set(0, 0, 0);
    this.companionGroup.add(this.coreLight);
  }

  setupEvents() {
    if (!this.container) return;

    // Hover Interaction
    this.container.addEventListener('pointerenter', () => {
      this.isHovered = true;
      if (this.state === 'idle') this.applyStateColors('hover');
    });

    this.container.addEventListener('pointerleave', () => {
      this.isHovered = false;
      this.pointer.targetX = 0;
      this.pointer.targetY = 0;
      if (this.state === 'idle') this.applyStateColors('idle');
    });

    this.container.addEventListener('pointermove', (e) => {
      const rect = this.container.getBoundingClientRect();
      const x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      const y = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
      this.pointer.targetX = x * 0.4;
      this.pointer.targetY = y * 0.4;
    });

    // Click Energy Response
    this.container.addEventListener('click', () => {
      this.triggerEnergyPulse();
    });

    // Listen to global JARVIS state changes
    window.addEventListener('jarvis-state-change', (e) => {
      const newState = e.detail?.state || 'idle';
      this.setState(newState);
    });

    // Listen to inventory / freshness updates
    window.addEventListener('jarvis-action-event', () => {
      this.checkFreshnessContext();
    });
  }

  setState(newState) {
    this.state = newState;
    this.applyStateColors(newState);
    this.updateStateBadge(newState);

    if (newState === 'done' || newState === 'success') {
      this.triggerEnergyPulse();
      setTimeout(() => {
        if (this.state === 'done') this.setState('idle');
      }, 2000);
    }
  }

  applyStateColors(stateKey) {
    const pal = this.stateColors[stateKey] || this.stateColors.idle;
    if (!this.innerCore || !this.glassShell || !this.outerRing1) return;

    // Smooth color morph
    this.innerCore.material.color.setHex(pal.core);
    this.innerCore.material.emissive.setHex(pal.core);
    this.innerCore.material.emissiveIntensity = pal.emissive;

    this.glassShell.material.color.setHex(pal.shell);
    this.outerRing1.material.color.setHex(pal.ring);
    this.outerRing1.material.emissive.setHex(pal.ring);
    this.outerRing2.material.color.setHex(pal.shell);
    this.outerRing2.material.emissive.setHex(pal.core);

    if (this.coreLight) {
      this.coreLight.color.setHex(pal.light);
      this.coreLight.intensity = pal.emissive * 1.6;
    }

    if (this.particles) {
      this.particles.material.color.setHex(pal.shell);
    }
  }

  updateStateBadge(stateKey) {
    if (!this.badgeEl) return;
    const labels = {
      idle: 'Ready',
      hover: 'Interact',
      listening: 'Listening...',
      thinking: 'Thinking...',
      processing: 'Processing...',
      doing: 'Executing...',
      speaking: 'Speaking...',
      interrupted: 'Interrupted',
      done: 'Completed',
      error: 'Alert'
    };
    this.badgeEl.textContent = labels[stateKey] || 'Active';
    this.badgeEl.className = `jarvis-label-state state-${stateKey}`;
  }

  triggerEnergyPulse() {
    if (!this.innerCore) return;
    // Quick contraction & bloom
    this.companionGroup.scale.set(0.92, 0.92, 0.92);
    if (this.auraEl) {
      this.auraEl.classList.remove('pulse-burst');
      void this.auraEl.offsetWidth; // reflow
      this.auraEl.classList.add('pulse-burst');
    }
  }

  async checkFreshnessContext() {
    try {
      const res = await fetch('/api/stats');
      if (!res.ok) return;
      const data = await res.json();
      const expiringCount = data.expiring_items || 0;

      if (expiringCount > 0 && this.alertEl && this.alertTextEl) {
        this.alertTextEl.textContent = `⚠️ ${expiringCount} item${expiringCount > 1 ? 's' : ''} expiring soon`;
        this.alertEl.classList.remove('hidden');
        if (this.state === 'idle') {
          this.container?.classList.add('has-freshness-alert');
        }
      } else if (this.alertEl) {
        this.alertEl.classList.add('hidden');
        this.container?.classList.remove('has-freshness-alert');
      }
    } catch (e) {}
  }

  startRenderLoop() {
    if (this.isRendering) return;
    this.isRendering = true;

    const render = () => {
      this.animationFrameId = requestAnimationFrame(render);
      const delta = this.clock.getDelta();
      const elapsed = this.clock.getElapsedTime();

      // Smooth pointer lerp
      this.pointer.x += (this.pointer.targetX - this.pointer.x) * 0.1;
      this.pointer.y += (this.pointer.targetY - this.pointer.y) * 0.1;

      // 1. Continuous Natural Living Floating Motion
      const floatAmp = this.reducedMotion ? 0.03 : 0.12;
      const floatSpeed = 2.0;
      const hoverOffset = Math.sin(elapsed * floatSpeed) * floatAmp;
      this.companionGroup.position.y = hoverOffset;

      // 2. Synchronize Environmental Floor Shadow Scale & Opacity
      if (this.shadowEl) {
        const shadowScale = 1.0 - (hoverOffset * 0.8);
        const shadowOpacity = 0.45 - (hoverOffset * 0.6);
        this.shadowEl.style.transform = `scale(${Math.max(0.7, shadowScale)})`;
        this.shadowEl.style.opacity = `${Math.max(0.15, shadowOpacity)}`;
      }

      // 3. Gentle Breathing & State Physics
      let coreScale = 1.0 + Math.sin(elapsed * 2.8) * 0.05;
      let ringSpeed1 = 0.8;
      let ringSpeed2 = 1.1;

      if (this.state === 'listening') {
        // Audio reactive / pulsing frequency
        this.audioWavePhase += delta * 6;
        coreScale = 1.08 + Math.sin(this.audioWavePhase) * 0.12;
        ringSpeed1 = 1.8;
        ringSpeed2 = 2.4;
      } else if (this.state === 'thinking') {
        ringSpeed1 = 3.2;
        ringSpeed2 = 4.0;
        coreScale = 1.04 + Math.sin(elapsed * 8) * 0.06;
      } else if (this.state === 'doing') {
        ringSpeed1 = 2.2;
        ringSpeed2 = 1.5;
        coreScale = 1.06 + Math.sin(elapsed * 5) * 0.08;
      } else if (this.state === 'speaking') {
        coreScale = 1.1 + Math.sin(elapsed * 9) * 0.14;
      }

      // Smooth scale interpolation back from click pulse
      const currentScale = this.companionGroup.scale.x;
      const targetScale = this.isHovered ? 1.08 : 1.0;
      const newScale = currentScale + (targetScale - currentScale) * 0.1;
      this.companionGroup.scale.set(newScale, newScale, newScale);

      if (this.innerCore) {
        this.innerCore.scale.set(coreScale, coreScale, coreScale);
      }

      // 4. Gyroscopic Multi-Axis Ring & Core Rotation
      if (this.outerRing1) {
        this.outerRing1.rotation.x += delta * ringSpeed1 * 0.6;
        this.outerRing1.rotation.z += delta * ringSpeed1 * 0.4;
      }
      if (this.outerRing2) {
        this.outerRing2.rotation.y += delta * ringSpeed2 * 0.7;
        this.outerRing2.rotation.x -= delta * ringSpeed2 * 0.3;
      }
      if (this.glassShell) {
        this.glassShell.rotation.y += delta * 0.4;
        this.glassShell.rotation.x += delta * 0.2;
      }
      if (this.particles) {
        this.particles.rotation.y += delta * (ringSpeed1 * 0.5);
        this.particles.rotation.x -= delta * 0.1;
      }

      // 5. Parallax Tilt toward pointer
      this.companionGroup.rotation.y = this.pointer.x * 0.6;
      this.companionGroup.rotation.x = -this.pointer.y * 0.6;

      this.renderer.render(this.scene, this.camera);
    };

    render();
  }

  async checkFreshnessContext() {
    try {
      const res = await fetch('/api/expiry/alerts');
      if (res.ok) {
        const alerts = await res.json();
        if (alerts && alerts.length > 0) {
          const topAlert = alerts[0];
          const beaconMsg = topAlert.status === 'today'
            ? `🚨 ${topAlert.item_name} expires today!`
            : (topAlert.status === 'expired' ? `🚨 ${topAlert.item_name} expired!` : `⚠️ ${topAlert.item_name} expires soon`);
          this.showContextAlert(beaconMsg, topAlert.action_label || 'Cook Now', topAlert.action_url || '/food-rescue');
        } else {
          this.hideContextAlert();
        }
      }
    } catch (e) {
      console.debug('Freshness check notice:', e);
    }
  }

  showContextAlert(message, actionLabel = 'Cook Now', actionUrl = '/food-rescue') {
    if (this.alertEl && this.alertTextEl) {
      this.alertTextEl.innerText = message;
      const btn = document.getElementById('jarvis-alert-btn');
      if (btn) {
        btn.innerText = actionLabel;
        btn.onclick = (e) => {
          e.stopPropagation();
          window.location.href = actionUrl;
        };
      }
      this.alertEl.classList.remove('hidden');
    }
  }

  hideContextAlert() {
    if (this.alertEl) {
      this.alertEl.classList.add('hidden');
    }
  }

  destroy() {
    this.isRendering = false;
    if (this.animationFrameId) cancelAnimationFrame(this.animationFrameId);
    if (this.renderer) this.renderer.dispose();
  }
}

// Initialize on DOM Ready
document.addEventListener('DOMContentLoaded', () => {
  window.jarvisCompanion3D = new Jarvis3DCompanion('jarvis3dCanvas');
});

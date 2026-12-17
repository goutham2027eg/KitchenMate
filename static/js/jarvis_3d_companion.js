/**
 * Kitchen Mate v2 — Floating 3D JARVIS AI Companion Engine (Three.js)
 * Audio-reactive 3D Neural Core with Gyroscopic Rings, Wireframe Lattice & Live Duplex Physics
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
    this.waveHalo = null;
    this.glassShell = null;
    this.neuralLattice = null;
    this.innerCore = null;
    this.centerSpark = null;
    this.particles = null;
    this.particleBasePositions = null;
    this.coreLight = null;

    // Motion, Audio & Physics State
    this.state = 'idle'; // idle | hover | listening | live | thinking | reasoning | doing | speaking | done | error
    this.pointer = { x: 0, y: 0, targetX: 0, targetY: 0 };
    this.isHovered = false;
    this.audioWavePhase = 0;
    this.audioLevel = 0;
    this.targetAudioLevel = 0;
    this.lastAudioEventAt = 0;
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // State Color Palette
    this.stateColors = {
      idle:        { core: 0xF59E0B, shell: 0xFDE68A, ring: 0xD97706, light: 0xFBBF24, emissive: 0.85 },
      hover:       { core: 0xFBBF24, shell: 0xFEF08A, ring: 0xF59E0B, light: 0xFDE047, emissive: 1.15 },
      listening:   { core: 0x10B981, shell: 0x6EE7B7, ring: 0x059669, light: 0x34D399, emissive: 1.35 },
      live:        { core: 0x06B6D4, shell: 0xFDE047, ring: 0x22D3EE, light: 0x38BDF8, emissive: 1.55 },
      thinking:    { core: 0x8B5CF6, shell: 0xC4B5FD, ring: 0x7C3AED, light: 0xA78BFA, emissive: 1.45 },
      reasoning:   { core: 0xA855F7, shell: 0xFDE68A, ring: 0x9333EA, light: 0xE9D5FF, emissive: 1.65 },
      processing:  { core: 0x8B5CF6, shell: 0xC4B5FD, ring: 0x7C3AED, light: 0xA78BFA, emissive: 1.45 },
      doing:       { core: 0x6366F1, shell: 0xA5B4FC, ring: 0x4F46E5, light: 0x818CF8, emissive: 1.35 },
      speaking:    { core: 0x06B6D4, shell: 0x7DD3FC, ring: 0x0284C7, light: 0x38BDF8, emissive: 1.5 },
      interrupted: { core: 0xF59E0B, shell: 0xFDE68A, ring: 0xD97706, light: 0xFBBF24, emissive: 1.2 },
      done:        { core: 0x10B981, shell: 0xA7F3D0, ring: 0x047857, light: 0x6EE7B7, emissive: 1.25 },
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
      if (window.mayaVoice?.state) {
        const initOrbState = typeof window.mayaVoice.mapToOrbState === 'function'
          ? window.mayaVoice.mapToOrbState(window.mayaVoice.state)
          : 'idle';
        this.setState(initOrbState);
      }
      this.checkFreshnessContext();
      this.startRenderLoop();
      console.info('✨ [JARVIS 3D] Audio-Reactive Floating 3D AI Core initialized.');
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
    this.renderer.toneMappingExposure = 1.25;

    this.scene.add(this.companionGroup);
  }

  buildLayeredGeometry() {
    // 1. OUTER LAYER: Dual Inclined Gyroscopic Orbital Rings + Audio Harmonic Halo
    const ringGeo1 = new THREE.TorusGeometry(1.25, 0.036, 16, 64);
    const ringMat1 = new THREE.MeshStandardMaterial({
      color: 0xF59E0B,
      emissive: 0xD97706,
      emissiveIntensity: 0.65,
      roughness: 0.18,
      metalness: 0.85
    });
    this.outerRing1 = new THREE.Mesh(ringGeo1, ringMat1);
    this.outerRing1.rotation.x = Math.PI * 0.35;
    this.companionGroup.add(this.outerRing1);

    const ringGeo2 = new THREE.TorusGeometry(1.08, 0.025, 16, 64);
    const ringMat2 = new THREE.MeshStandardMaterial({
      color: 0xFDE68A,
      emissive: 0xF59E0B,
      emissiveIntensity: 0.45,
      roughness: 0.25,
      metalness: 0.75
    });
    this.outerRing2 = new THREE.Mesh(ringGeo2, ringMat2);
    this.outerRing2.rotation.y = Math.PI * 0.45;
    this.companionGroup.add(this.outerRing2);

    const haloGeo = new THREE.TorusGeometry(1.38, 0.015, 12, 72);
    const haloMat = new THREE.MeshBasicMaterial({
      color: 0xFDE68A,
      transparent: true,
      opacity: 0.35
    });
    this.waveHalo = new THREE.Mesh(haloGeo, haloMat);
    this.companionGroup.add(this.waveHalo);

    // 2. MIDDLE LAYER: Translucent Glass Energy Shell + Geodesic Neural Lattice
    const shellGeo = new THREE.IcosahedronGeometry(0.84, 3);
    const shellMat = new THREE.MeshPhysicalMaterial({
      color: 0xFFFBEB,
      transmission: 0.75,
      opacity: 0.84,
      transparent: true,
      roughness: 0.14,
      ior: 1.45,
      thickness: 0.5,
      specularIntensity: 1.0,
      clearcoat: 1.0,
      clearcoatRoughness: 0.1
    });
    this.glassShell = new THREE.Mesh(shellGeo, shellMat);
    this.companionGroup.add(this.glassShell);

    const latticeGeo = new THREE.IcosahedronGeometry(0.68, 1);
    const latticeMat = new THREE.MeshBasicMaterial({
      color: 0xFDE68A,
      wireframe: true,
      transparent: true,
      opacity: 0.32
    });
    this.neuralLattice = new THREE.Mesh(latticeGeo, latticeMat);
    this.companionGroup.add(this.neuralLattice);

    // 3. INNER LAYER: Glowing Intelligence Nucleus Core
    const coreGeo = new THREE.SphereGeometry(0.49, 32, 32);
    const coreMat = new THREE.MeshStandardMaterial({
      color: 0xF59E0B,
      emissive: 0xF59E0B,
      emissiveIntensity: 0.9,
      roughness: 0.18,
      metalness: 0.12
    });
    this.innerCore = new THREE.Mesh(coreGeo, coreMat);
    this.companionGroup.add(this.innerCore);

    // 4. CENTER: Concentrated Consciousness Energy Spark
    const sparkGeo = new THREE.SphereGeometry(0.15, 16, 16);
    const sparkMat = new THREE.MeshBasicMaterial({
      color: 0xFFFFFF
    });
    this.centerSpark = new THREE.Mesh(sparkGeo, sparkMat);
    this.companionGroup.add(this.centerSpark);

    // 5. SURROUNDING: Star-Dust Particle Constellation (36 orbiting particles)
    const particleCount = 36;
    const pGeo = new THREE.BufferGeometry();
    const pPositions = new Float32Array(particleCount * 3);
    this.particleBasePositions = new Float32Array(particleCount * 3);

    for (let i = 0; i < particleCount; i++) {
      const radius = 1.32 + Math.random() * 0.45;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos((Math.random() * 2) - 1);

      const px = radius * Math.sin(phi) * Math.cos(theta);
      const py = radius * Math.sin(phi) * Math.sin(theta);
      const pz = radius * Math.cos(phi);

      pPositions[i * 3] = px;
      pPositions[i * 3 + 1] = py;
      pPositions[i * 3 + 2] = pz;

      this.particleBasePositions[i * 3] = px;
      this.particleBasePositions[i * 3 + 1] = py;
      this.particleBasePositions[i * 3 + 2] = pz;
    }

    pGeo.setAttribute('position', new THREE.BufferAttribute(pPositions, 3));
    const pMat = new THREE.PointsMaterial({
      color: 0xFDE68A,
      size: 0.075,
      transparent: true,
      opacity: 0.8,
      blending: THREE.AdditiveBlending
    });

    this.particles = new THREE.Points(pGeo, pMat);
    this.companionGroup.add(this.particles);
  }

  setupLighting() {
    const ambientLight = new THREE.AmbientLight(0xFFFBEB, 0.85);
    this.scene.add(ambientLight);

    const dirLight = new THREE.DirectionalLight(0xFFFFFF, 1.3);
    dirLight.position.set(3, 4, 3);
    this.scene.add(dirLight);

    this.coreLight = new THREE.PointLight(0xF59E0B, 1.6, 4.5);
    this.coreLight.position.set(0, 0, 0);
    this.companionGroup.add(this.coreLight);
  }

  setupEvents() {
    if (!this.container) return;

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

    this.container.addEventListener('click', () => {
      this.triggerEnergyPulse();
    });

    window.addEventListener('jarvis-state-change', (e) => {
      const newState = e.detail?.state || 'idle';
      this.setState(newState);
    });

    window.addEventListener('maya:audio-level', (e) => {
      const rawLevel = Number(e.detail?.level ?? 0);
      if (Number.isFinite(rawLevel)) {
        this.targetAudioLevel = Math.max(0, Math.min(1, rawLevel));
        this.lastAudioEventAt = performance.now();
      }
    });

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

    this.innerCore.material.color.setHex(pal.core);
    this.innerCore.material.emissive.setHex(pal.core);
    this.innerCore.material.emissiveIntensity = pal.emissive;

    this.glassShell.material.color.setHex(pal.shell);
    this.outerRing1.material.color.setHex(pal.ring);
    this.outerRing1.material.emissive.setHex(pal.ring);
    this.outerRing2.material.color.setHex(pal.shell);
    this.outerRing2.material.emissive.setHex(pal.core);

    if (this.neuralLattice) {
      this.neuralLattice.material.color.setHex(pal.shell);
    }
    if (this.waveHalo) {
      this.waveHalo.material.color.setHex(pal.light);
    }
    if (this.coreLight) {
      this.coreLight.color.setHex(pal.light);
      this.coreLight.intensity = pal.emissive * 1.65;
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
      live: 'Live Duplex',
      thinking: 'Thinking...',
      reasoning: 'Deep Think',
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
    this.companionGroup.scale.set(0.9, 0.9, 0.9);
    if (this.auraEl) {
      this.auraEl.classList.remove('pulse-burst');
      void this.auraEl.offsetWidth;
      this.auraEl.classList.add('pulse-burst');
    }
  }

  startRenderLoop() {
    if (this.isRendering) return;
    this.isRendering = true;

    const render = () => {
      this.animationFrameId = requestAnimationFrame(render);
      const delta = this.clock.getDelta();
      const elapsed = this.clock.getElapsedTime();

      // Smooth pointer lerp
      this.pointer.x += (this.pointer.targetX - this.pointer.x) * 0.16;
      this.pointer.y += (this.pointer.targetY - this.pointer.y) * 0.16;

      // Decay target audio level if stale (>180ms without frame)
      if (performance.now() - this.lastAudioEventAt > 180) {
        this.targetAudioLevel *= 0.82;
      }
      this.audioLevel += (this.targetAudioLevel - this.audioLevel) * 0.42;

      // 1. Living Floating Motion
      const floatAmp = this.reducedMotion ? 0.03 : 0.12;
      const hoverOffset = Math.sin(elapsed * 2.0) * floatAmp;
      this.companionGroup.position.y = hoverOffset;

      // 2. Floor Shadow
      if (this.shadowEl) {
        const shadowScale = 1.0 - hoverOffset * 0.8 + this.audioLevel * 0.14;
        const shadowOpacity = 0.45 - hoverOffset * 0.6 + this.audioLevel * 0.2;
        this.shadowEl.style.transform = `scale(${Math.max(0.7, shadowScale)})`;
        this.shadowEl.style.opacity = `${Math.max(0.15, Math.min(0.85, shadowOpacity))}`;
      }

      // 3. State & Audio-Reactive Core Physics
      let coreScale = 1.0 + Math.sin(elapsed * 2.8) * 0.05 + this.audioLevel * 0.34;
      let ringSpeed1 = 0.85 + this.audioLevel * 3.2;
      let ringSpeed2 = 1.15 + this.audioLevel * 3.8;
      const isActiveListen = this.state === 'listening' || this.state === 'live';

      if (isActiveListen) {
        this.audioWavePhase += delta * 8.5;
        coreScale = 1.08 + Math.sin(this.audioWavePhase) * 0.09 + this.audioLevel * 0.40;
        ringSpeed1 = 2.4 + this.audioLevel * 4.2;
        ringSpeed2 = 3.1 + this.audioLevel * 4.8;
      } else if (this.state === 'thinking' || this.state === 'reasoning') {
        ringSpeed1 = 3.8;
        ringSpeed2 = 4.8;
        coreScale = 1.06 + Math.sin(elapsed * 9) * 0.09;
      } else if (this.state === 'doing') {
        ringSpeed1 = 2.6;
        ringSpeed2 = 2.0;
        coreScale = 1.06 + Math.sin(elapsed * 5.5) * 0.08;
      } else if (this.state === 'speaking') {
        coreScale = 1.09 + Math.sin(elapsed * 10) * 0.09 + this.audioLevel * 0.44;
      }

      const currentScale = this.companionGroup.scale.x;
      const targetScale = (this.isHovered ? 1.08 : 1.0) + this.audioLevel * 0.1;
      const newScale = currentScale + (targetScale - currentScale) * 0.34;
      this.companionGroup.scale.set(newScale, newScale, newScale);

      if (this.innerCore) {
        this.innerCore.scale.set(coreScale, coreScale, coreScale);
        const pal = this.stateColors[this.state] || this.stateColors.idle;
        this.innerCore.material.emissiveIntensity = pal.emissive + this.audioLevel * 1.1;
      }

      if (this.neuralLattice) {
        this.neuralLattice.rotation.y -= delta * (0.9 + this.audioLevel * 2.5);
        this.neuralLattice.rotation.z += delta * 0.5;
        const latScale = 0.96 + this.audioLevel * 0.28;
        this.neuralLattice.scale.set(latScale, latScale, latScale);
        this.neuralLattice.material.opacity = (isActiveListen ? 0.42 : 0.28) + this.audioLevel * 0.55;
      }

      if (this.waveHalo) {
        const haloScale = (isActiveListen ? 1.06 : 1.0) + Math.sin(elapsed * (isActiveListen ? 6 : 4)) * 0.04 + this.audioLevel * 0.38;
        this.waveHalo.scale.set(haloScale, haloScale, haloScale);
        this.waveHalo.rotation.x = Math.sin(elapsed * 1.4) * 0.48;
        this.waveHalo.rotation.y = Math.cos(elapsed * 1.2) * 0.48;
        this.waveHalo.material.opacity = (isActiveListen ? 0.42 : 0.22) + this.audioLevel * 0.58;
      }

      // 4. Gyroscopic Ring Rotation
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
      if (this.particles && this.particleBasePositions) {
        this.particles.rotation.y += delta * (ringSpeed1 * 0.55);
        this.particles.rotation.x -= delta * 0.12;
        const attr = this.particles.geometry.getAttribute('position');
        const spread = 1.0 + this.audioLevel * 0.32;
        for (let i = 0; i < attr.count; i++) {
          attr.setXYZ(
            i,
            this.particleBasePositions[i * 3] * spread,
            this.particleBasePositions[i * 3 + 1] * spread,
            this.particleBasePositions[i * 3 + 2] * spread
          );
        }
        attr.needsUpdate = true;
      }

      // 5. Parallax Tilt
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
    } catch (e) {}
  }

  showContextAlert(message, actionLabel = 'Cook Now', actionUrl = '/food-rescue') {
    if (this.alertEl && this.alertTextEl) {
      this.alertTextEl.innerText = message;
      const btn = document.getElementById('jarvis-alert-btn');
      if (btn) {
        btn.innerText = actionLabel;
        btn.onclick = (e) => {
          e.stopPropagation();
          if (window.kmSmoothRouter) {
            window.kmSmoothRouter.navigate(actionUrl, true);
          } else {
            window.location.href = actionUrl;
          }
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

document.addEventListener('DOMContentLoaded', () => {
  window.jarvisCompanion3D = new Jarvis3DCompanion('jarvis3dCanvas');
});

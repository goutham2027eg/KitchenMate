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
    this.equatorRing = null;

    // Audio Pipeline & Real-Time Waveform State
    this.waveformCanvas = document.getElementById('jarvisOrbWaveformCanvas');
    this.waveformCtx = null;
    this.audioContext = null;
    this.analyser = null;
    this.micStream = null;
    this.sourceNode = null;
    this.audioDataArray = null;
    this.isMicRequested = false;
    this.isSpeakingAudio = false;
    this.smoothAudioLevel = 0.04;
    this.audioParticles = [];
    this.waveformDPR = window.devicePixelRatio || 1;

    // Motion & Physics State
    this.state = 'idle'; // idle | hover | listening | thinking | doing | speaking | done | error
    this.pointer = { x: 0, y: 0, targetX: 0, targetY: 0 };
    this.isHovered = false;
    this.audioWavePhase = 0;
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // State Color Palette
    this.stateColors = {
      idle:        { core: 0xF59E0B, shell: 0xFDE68A, ring: 0xD97706, light: 0xFBBF24, emissive: 0.8 },
      wakeword:    { core: 0x0284C7, shell: 0xBAE6FD, ring: 0x0369A1, light: 0x38BDF8, emissive: 0.95 },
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
      this.setupWaveform();
      return;
    }

    try {
      this.setupScene();
      this.buildLayeredGeometry();
      this.setupLighting();
      this.setupWaveform();
      this.setupEvents();
      this.checkFreshnessContext();
      this.startRenderLoop();
      console.info('✨ [JARVIS 3D] Floating 3D AI Companion initialized with Audio Waveform.');
    } catch (err) {
      console.warn('[JARVIS 3D] Init failed, falling back:', err);
      if (this.container) this.container.classList.add('fallback-2d');
      this.setupWaveform();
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

    // 6. EQUATORIAL WAVE RING: Luminous cyan audio wave guide around the orb's equator
    const eqGeo = new THREE.TorusGeometry(0.96, 0.016, 16, 64);
    const eqMat = new THREE.MeshStandardMaterial({
      color: 0x00F0FF,
      emissive: 0x00D4FF,
      emissiveIntensity: 0.75,
      roughness: 0.15,
      metalness: 0.85,
      transparent: true,
      opacity: 0.9
    });
    this.equatorRing = new THREE.Mesh(eqGeo, eqMat);
    this.equatorRing.rotation.x = Math.PI * 0.5; // Perfectly horizontal at the equator!
    this.companionGroup.add(this.equatorRing);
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

    // Click Energy Response & Mic Stream Priming
    this.container.addEventListener('click', () => {
      this.triggerEnergyPulse();
      this.ensureMicrophoneCapture();
    });

    // Listen to global JARVIS state changes
    window.addEventListener('jarvis-state-change', (e) => {
      const newState = e.detail?.state || 'idle';
      this.setState(newState);
    });

    // Listen to maya:state-change directly for tight synchronization
    window.addEventListener('maya:state-change', (e) => {
      const raw = e.detail?.rawState || e.detail?.state || 'IDLE';
      const mapped = (raw === 'PROCESSING' || raw === 'THINKING' || raw === 'INTERRUPTING') ? 'thinking'
                   : ((raw === 'PAUSED' || raw === 'IDLE') ? 'idle' : raw.toLowerCase());
      this.setState(mapped);
    });

    // Listen to inventory / freshness updates
    window.addEventListener('jarvis-action-event', () => {
      this.checkFreshnessContext();
    });
  }

  setupWaveform() {
    if (!this.waveformCanvas && this.container) {
      let wrap = this.container.querySelector('.jarvis-orb-waveform-wrap');
      if (!wrap) {
        wrap = document.createElement('div');
        wrap.className = 'jarvis-orb-waveform-wrap';
        wrap.setAttribute('aria-hidden', 'true');
        this.container.appendChild(wrap);
      }
      let canvas = wrap.querySelector('#jarvisOrbWaveformCanvas');
      if (!canvas) {
        canvas = document.createElement('canvas');
        canvas.id = 'jarvisOrbWaveformCanvas';
        canvas.className = 'jarvis-orb-waveform-canvas';
        wrap.appendChild(canvas);
      }
      this.waveformCanvas = canvas;
    }

    if (this.waveformCanvas) {
      this.waveformCtx = this.waveformCanvas.getContext('2d');
      this.resizeWaveform();
      window.addEventListener('resize', () => this.resizeWaveform());
    }

    // Initialize 16 floating micro-particles along the equator
    this.audioParticles = [];
    for (let i = 0; i < 16; i++) {
      this.audioParticles.push({
        x: (Math.random() - 0.5) * 160,
        y: (Math.random() - 0.5) * 8,
        vx: (Math.random() - 0.5) * 0.35,
        vy: (Math.random() - 0.5) * 0.25,
        size: Math.random() * 1.8 + 1.0,
        alpha: Math.random() * 0.6 + 0.2,
        isCyan: Math.random() > 0.4
      });
    }

    // Listen to Maya speech lifecycle events for audio reactivity during speaking
    window.addEventListener('maya:speech-start', () => {
      this.isSpeakingAudio = true;
    });
    window.addEventListener('maya:speech-end', () => {
      this.isSpeakingAudio = false;
    });
    window.addEventListener('maya:interrupted', () => {
      this.isSpeakingAudio = false;
    });
  }

  resizeWaveform() {
    if (!this.waveformCanvas) return;
    const rect = this.waveformCanvas.getBoundingClientRect();
    const w = rect.width > 0 ? rect.width : 220;
    const h = rect.height > 0 ? rect.height : 64;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.waveformCanvas.width = Math.round(w * dpr);
    this.waveformCanvas.height = Math.round(h * dpr);
    this.waveformDPR = dpr;
  }

  async ensureMicrophoneCapture() {
    if (this.micStream || this.isMicRequested) return;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;

    try {
      this.isMicRequested = true;
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;

      if (!this.audioContext) {
        this.audioContext = new AudioCtx();
      }
      if (this.audioContext.state === 'suspended') {
        await this.audioContext.resume();
      }

      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false
      });

      this.sourceNode = this.audioContext.createMediaStreamSource(this.micStream);
      this.analyser = this.audioContext.createAnalyser();
      this.analyser.fftSize = 64; // Ultra-lightweight for 4GB RAM ceiling
      this.analyser.smoothingTimeConstant = 0.8;
      this.sourceNode.connect(this.analyser);
      this.audioDataArray = new Uint8Array(this.analyser.frequencyBinCount);
    } catch (e) {
      console.debug('[JARVIS 3D] Mic analyzer note:', e.message || e);
    }
  }

  getAudioLevel(elapsed) {
    let rawLevel = 0.04;

    if (this.state === 'listening') {
      if (this.analyser && this.audioDataArray) {
        this.analyser.getByteFrequencyData(this.audioDataArray);
        let sum = 0;
        for (let i = 0; i < this.audioDataArray.length; i++) {
          sum += this.audioDataArray[i];
        }
        rawLevel = (sum / this.audioDataArray.length) / 255.0;
        rawLevel = Math.min(1.0, rawLevel * 2.2); // Sensitivity boost for conversational voice
      } else {
        // Fallback smooth listening modulation while permission resolves
        rawLevel = 0.10 + Math.abs(Math.sin(elapsed * 4.5)) * 0.16;
      }
    } else if (this.state === 'speaking' || this.isSpeakingAudio) {
      // Speech modulation: rhythm of words, syllables, and cadence
      const cadence = Math.abs(Math.sin(elapsed * 7.5) * Math.cos(elapsed * 3.8));
      const microSyllable = Math.sin(elapsed * 16.0) * 0.15;
      rawLevel = Math.max(0.14, Math.min(0.92, cadence * 0.72 + microSyllable + 0.18));
    } else if (this.state === 'thinking' || this.state === 'processing') {
      // Subtle rhythmic harmonic scan
      rawLevel = 0.12 + (Math.sin(elapsed * 4.5) + 1) * 0.07;
    } else if (this.state === 'wakeword') {
      // Gentle calm pulsing while listening for "Hey Maya"
      rawLevel = 0.05 + Math.sin(elapsed * 2.5) * 0.025;
    } else if (this.state === 'error') {
      rawLevel = 0.18 + Math.sin(elapsed * 10.0) * 0.08;
    } else {
      // Idle resting baseline
      rawLevel = 0.04 + Math.sin(elapsed * 2.0) * 0.02;
    }

    // Exponential smoothing for natural liquid visual response
    this.smoothAudioLevel += (rawLevel - this.smoothAudioLevel) * 0.25;
    return this.smoothAudioLevel;
  }

  setState(newState) {
    this.state = newState;
    this.applyStateColors(newState);
    this.updateStateBadge(newState);

    if (newState === 'listening') {
      this.ensureMicrophoneCapture();
    }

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

    if (this.equatorRing) {
      const eqPal = {
        listening:   { color: 0x00F0FF, emissive: 0x00D4FF, intensity: 1.2 },
        speaking:    { color: 0x38BDF8, emissive: 0x0284C7, intensity: 1.3 },
        thinking:    { color: 0x8B5CF6, emissive: 0x7C3AED, intensity: 1.1 },
        processing:  { color: 0x8B5CF6, emissive: 0x7C3AED, intensity: 1.1 },
        error:       { color: 0xF87171, emissive: 0xDC2626, intensity: 1.4 },
        idle:        { color: 0x00F0FF, emissive: 0x00D4FF, intensity: 0.7 }
      }[stateKey] || { color: 0x00F0FF, emissive: 0x00D4FF, intensity: 0.7 };

      this.equatorRing.material.color.setHex(eqPal.color);
      this.equatorRing.material.emissive.setHex(eqPal.emissive);
      this.equatorRing.material.emissiveIntensity = eqPal.intensity;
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
      const res = await fetch('/api/expiry/alerts');
      if (res.ok) {
        const alerts = await res.json();
        if (alerts && alerts.length > 0) {
          const topAlert = alerts[0];
          const beaconMsg = topAlert.status === 'today'
            ? `${topAlert.item_name} expires today!`
            : (topAlert.status === 'expired' ? `${topAlert.item_name} expired!` : `${topAlert.item_name} expires soon`);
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

  renderEquatorialWaveform(elapsed, delta, audioLevel) {
    if (!this.waveformCanvas || !this.waveformCtx) return;
    const ctx = this.waveformCtx;
    const w = this.waveformCanvas.width;
    const h = this.waveformCanvas.height;
    if (w === 0 || h === 0) return;

    ctx.clearRect(0, 0, w, h);

    const midY = h / 2;
    const cx = w / 2;
    const dpr = this.waveformDPR || (window.devicePixelRatio || 1);
    const orbRadius = (44 * (w / (220 * dpr))) * dpr;

    // Palette adaptation per state: cyan-blue core with restrained violet accents
    let primaryColor, secondaryColor, glowColor;
    if (this.state === 'listening') {
      primaryColor = 'rgba(0, 240, 255, 0.95)';    // Radiant Cyan
      secondaryColor = 'rgba(52, 211, 153, 0.75)'; // Soft Emerald
      glowColor = 'rgba(0, 240, 255, 0.65)';
    } else if (this.state === 'speaking') {
      primaryColor = 'rgba(56, 189, 248, 0.95)';   // Electric Cyan-Blue
      secondaryColor = 'rgba(168, 85, 247, 0.8)';  // Vibrant Violet
      glowColor = 'rgba(56, 189, 248, 0.65)';
    } else if (this.state === 'thinking' || this.state === 'processing') {
      primaryColor = 'rgba(167, 139, 250, 0.9)';   // Violet
      secondaryColor = 'rgba(6, 182, 212, 0.7)';   // Cyan
      glowColor = 'rgba(167, 139, 250, 0.55)';
    } else if (this.state === 'error') {
      primaryColor = 'rgba(248, 113, 113, 0.85)';  // Rose
      secondaryColor = 'rgba(251, 146, 60, 0.7)';  // Amber
      glowColor = 'rgba(239, 68, 68, 0.5)';
    } else {
      // Idle: calm luminous cyan with soft violet undertone
      primaryColor = 'rgba(0, 240, 255, 0.65)';
      secondaryColor = 'rgba(129, 140, 248, 0.4)';
      glowColor = 'rgba(0, 240, 255, 0.35)';
    }

    const maxAmp = (h * 0.36) * Math.max(0.08, audioLevel);

    // 1. Primary Luminous Cyan Wave (Symmetrical across orb equator)
    ctx.save();
    ctx.beginPath();
    const step = 2 * dpr;
    for (let x = 0; x <= w; x += step) {
      const progress = x / w;
      // Symmetrical window: zero at tips (x=0, x=w)
      const taper = Math.sin(progress * Math.PI);
      const wave = Math.sin(x * 0.04 - elapsed * 5.2) * Math.cos(x * 0.018 + elapsed * 2.8);
      const y = midY + wave * maxAmp * taper;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = primaryColor;
    ctx.lineWidth = 1.8 * dpr;
    ctx.shadowColor = glowColor;
    ctx.shadowBlur = 7 * dpr;
    ctx.stroke();
    ctx.restore();

    // 2. Secondary Harmonic Violet Wave (phase shifted)
    ctx.save();
    ctx.beginPath();
    for (let x = 0; x <= w; x += step) {
      const progress = x / w;
      const taper = Math.sin(progress * Math.PI);
      const wave = Math.sin(x * 0.055 + elapsed * 4.0 + 1.2) * Math.sin(x * 0.015 - elapsed * 1.6);
      const y = midY + wave * (maxAmp * 0.7) * taper;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = secondaryColor;
    ctx.lineWidth = 1.2 * dpr;
    ctx.shadowColor = secondaryColor;
    ctx.shadowBlur = 4 * dpr;
    ctx.stroke();
    ctx.restore();

    // 3. Subtle Frequency Energy Ticks on Orb Flanks (Spectrometer effect)
    const numTicks = 6;
    for (let i = 1; i <= numTicks; i++) {
      const freqFrac = this.audioDataArray ? (this.audioDataArray[i * 2] || 0) / 255.0 : audioLevel;
      const tickH = Math.max(2 * dpr, (h * 0.28) * freqFrac);
      const offset = (orbRadius * 0.8) + (i * 8 * dpr);

      // Left flank tick
      const lx = cx - offset;
      if (lx > 10 * dpr) {
        ctx.fillStyle = primaryColor;
        ctx.fillRect(lx, midY - tickH / 2, 1.2 * dpr, tickH);
      }

      // Right flank tick
      const rx = cx + offset;
      if (rx < w - 10 * dpr) {
        ctx.fillStyle = primaryColor;
        ctx.fillRect(rx, midY - tickH / 2, 1.2 * dpr, tickH);
      }
    }

    // 4. Equatorial Anchor Nodes (where waveform emerges from orb flanks)
    const leftAnchorX = cx - orbRadius * 0.82;
    const rightAnchorX = cx + orbRadius * 0.82;
    [leftAnchorX, rightAnchorX].forEach(ax => {
      ctx.save();
      ctx.beginPath();
      ctx.arc(ax, midY, (1.8 + audioLevel * 1.2) * dpr, 0, Math.PI * 2);
      ctx.fillStyle = primaryColor;
      ctx.shadowColor = glowColor;
      ctx.shadowBlur = 6 * dpr;
      ctx.fill();
      ctx.restore();
    });

    // 5. Floating Audio Particles along Equator
    for (let i = 0; i < this.audioParticles.length; i++) {
      const p = this.audioParticles[i];
      p.x += p.vx * (1.0 + audioLevel * 2.0);
      p.y += p.vy * (1.0 + audioLevel * 1.5);

      // Recycle particles if out of range
      const maxSpan = (w / 2) * 0.95;
      if (Math.abs(p.x) > maxSpan) {
        p.x = (Math.random() > 0.5 ? 1 : -1) * (orbRadius * 0.7);
        p.y = (Math.random() - 0.5) * 6 * dpr;
      }

      const px = cx + p.x;
      const waveAtP = Math.sin(px * 0.04 - elapsed * 5.2) * maxAmp * 0.5;
      const py = midY + p.y + waveAtP;

      const pAlpha = p.alpha * (0.4 + audioLevel * 0.6);
      const pColor = p.isCyan ? `rgba(0, 240, 255, ${pAlpha})` : `rgba(168, 85, 247, ${pAlpha})`;

      ctx.save();
      ctx.beginPath();
      ctx.arc(px, py, p.size * dpr * (0.8 + audioLevel * 0.4), 0, Math.PI * 2);
      ctx.fillStyle = pColor;
      ctx.shadowColor = pColor;
      ctx.shadowBlur = 4 * dpr;
      ctx.fill();
      ctx.restore();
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
      this.pointer.x += (this.pointer.targetX - this.pointer.x) * 0.1;
      this.pointer.y += (this.pointer.targetY - this.pointer.y) * 0.1;

      // Real-time audio amplitude calculation
      const audioLevel = this.getAudioLevel(elapsed);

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
      } else if (this.state === 'thinking' || this.state === 'processing') {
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

      // Voice amplitude boost for inner nucleus core
      if (this.state === 'listening' || this.state === 'speaking') {
        coreScale += (audioLevel * 0.14);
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
      if (this.equatorRing) {
        this.equatorRing.rotation.z += delta * 0.45;
        const eqPulse = 1.0 + (audioLevel * 0.22);
        this.equatorRing.scale.set(eqPulse, eqPulse, eqPulse);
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

      // 6. Real-Time Symmetrical Equatorial Audio Waveform Rendering
      this.renderEquatorialWaveform(elapsed, delta, audioLevel);
    };

    render();
  }

  destroy() {
    this.isRendering = false;
    if (this.animationFrameId) cancelAnimationFrame(this.animationFrameId);
    if (this.renderer) this.renderer.dispose();
    if (this.micStream) {
      try {
        this.micStream.getTracks().forEach(track => track.stop());
      } catch (e) {}
      this.micStream = null;
    }
    if (this.audioContext) {
      try {
        this.audioContext.close();
      } catch (e) {}
      this.audioContext = null;
    }
  }
}

// Initialize on DOM Ready
document.addEventListener('DOMContentLoaded', () => {
  window.jarvisCompanion3D = new Jarvis3DCompanion('jarvis3dCanvas');
});

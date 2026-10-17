/**
 * Kitchen Mate v2 — Global App Controller & Strict Animation Priority Engine
 * Production 60fps Motion Orchestration, Attention Budget & Hierarchy Manager
 */

// ==========================================================================
// 1. STRICT ANIMATION PRIORITY MANAGER (P0 — P6 Hierarchy)
// ==========================================================================
window.motionPriorityManager = {
  PRIORITIES: {
    P0_CRITICAL: 0,     // Error, validation failure, critical expiry, destructive action
    P1_USER_ACTION: 1,  // Direct clicks, touches, drags, form submissions
    P2_STATE_CHANGE: 2, // API updates, quantity changes, recipe completions
    P3_NAVIGATION: 3,   // Page transitions, modal open/close, tabs, drawers
    P4_ENTRANCE: 4,     // Page & card entrances, staggered section reveals
    P5_MICRO: 5,        // Hover states, focus rings, icon scales, tooltips
    P6_AMBIENT: 6       // Background particles, idle orb breathing, loops
  },

  activePriority: 6, // default idle
  priorityTimer: null,
  activeAnimationCount: 0,
  maxSimultaneousBudget: 15,

  // Request a priority level. Higher priority (lower number) overrides lower priority.
  request(level, durationMs = 400) {
    if (level <= this.activePriority) {
      this.activePriority = level;
      document.documentElement.setAttribute('data-active-priority', String(level));

      clearTimeout(this.priorityTimer);
      this.priorityTimer = setTimeout(() => {
        this.release();
      }, durationMs);
    }
  },

  // Release back to ambient / idle priority
  release() {
    this.activePriority = this.PRIORITIES.P6_AMBIENT;
    document.documentElement.removeAttribute('data-active-priority');
  },

  // Trigger P0 Critical State Feedback (Error, Expiry, Validation failure)
  triggerP0Critical(targetEl = null, message = '') {
    this.request(this.PRIORITIES.P0_CRITICAL, 600);
    if (targetEl) {
      targetEl.classList.add('escalation-critical');
      setTimeout(() => targetEl.classList.remove('escalation-critical'), 500);
    }
    if (message && window.showToast) {
      window.showToast(message, 'error');
    }
  },

  // Trigger P1 Direct User Action (Immediate response within frame)
  triggerP1Action(targetEl = null) {
    this.request(this.PRIORITIES.P1_USER_ACTION, 300);
  },

  // Trigger P2 System State Change (Count updates, badge pops)
  triggerP2StateChange(durationMs = 500) {
    this.request(this.PRIORITIES.P2_STATE_CHANGE, durationMs);
  }
};

// 0. Auto CSRF Header Injection & Top Page Progress Indicator on Fetch Calls
const _originalFetch = window.fetch;
window.fetch = function(url, options = {}) {
  options = options || {};
  const method = (options.method || 'GET').toUpperCase();
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    options.headers = options.headers || {};
    const token = window.csrfToken || document.querySelector('meta[name="csrf-token"]')?.getAttribute('content');
    if (token) {
      if (options.headers instanceof Headers) {
        options.headers.set('X-CSRFToken', token);
      } else {
        options.headers['X-CSRFToken'] = token;
      }
    }
  }

  // Animate top loading progress bar
  window.motionEngine?.startProgressBar();

  return _originalFetch(url, options)
    .then(res => {
      window.motionEngine?.completeProgressBar();
      return res;
    })
    .catch(err => {
      window.motionEngine?.completeProgressBar();
      window.motionPriorityManager?.triggerP0Critical(null, 'Network connection issue');
      throw err;
    });
};

// 2. Production Toast Notification System with Physics & Priority Integration
window.showToast = function(message, type = 'info', action = null) {
  if (!message || typeof message !== 'string') return;
  const cleanMsg = message.trim();
  if (!cleanMsg) return;

  // Elevate priority based on notification urgency
  if (type === 'error' || type === 'danger') {
    window.motionPriorityManager?.request(window.motionPriorityManager.PRIORITIES.P0_CRITICAL, 600);
  } else {
    window.motionPriorityManager?.request(window.motionPriorityManager.PRIORITIES.P2_STATE_CHANGE, 400);
  }

  let container = document.getElementById('toastContainer');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toastContainer';
    document.body.appendChild(container);
  }

  // Deduplication: prevent stacking identical toast messages
  const existingToasts = Array.from(container.querySelectorAll('.toast-item'));
  const isDuplicate = existingToasts.some(el => {
    return el.dataset.msg === cleanMsg || el.textContent.includes(cleanMsg);
  });
  if (isDuplicate) {
    return; // Already visible on screen
  }

  // Cap maximum concurrent toasts to 2 to prevent screen clutter
  while (container.children.length >= 2) {
    container.firstElementChild.remove();
  }

  const toast = document.createElement('div');
  toast.className = 'toast-item';
  toast.dataset.msg = cleanMsg;

  const icons = {
    success: '✅',
    warning: '⚠️',
    danger: '🚨',
    error: '🚨',
    info: '💡'
  };

  const borderColors = {
    success: 'border-l-4 border-l-emerald-500',
    warning: 'border-l-4 border-l-amber-500',
    danger: 'border-l-4 border-l-rose-500',
    error: 'border-l-4 border-l-rose-500',
    info: 'border-l-4 border-l-amber-500'
  };

  const borderClass = borderColors[type] || borderColors.info;
  borderClass.split(' ').filter(Boolean).forEach(cls => toast.classList.add(cls));
  
  let actionHtml = '';
  if (action && action.label && action.callback) {
    const actionId = `toast_action_${Date.now()}_${Math.floor(Math.random()*1000)}`;
    actionHtml = `<button id="${actionId}" class="ml-2 px-2.5 py-1 rounded-lg bg-amber-500/20 text-amber-900 dark:text-amber-200 text-xs font-bold hover:bg-amber-500/30 transition-colors">${action.label}</button>`;
    setTimeout(() => {
      document.getElementById(actionId)?.addEventListener('click', () => {
        action.callback();
        removeToast(toast);
      });
    }, 10);
  }

  toast.innerHTML = `
    <span class="text-xl flex-shrink-0">${icons[type] || '💡'}</span>
    <div class="flex-1 text-xs font-semibold text-stone-900 dark:text-stone-100">${message}</div>
    ${actionHtml}
    <button class="text-stone-400 hover:text-stone-600 dark:hover:text-stone-200 text-lg leading-none p-1" aria-label="Close notification">&times;</button>
  `;

  const closeBtn = toast.querySelector('button[aria-label="Close notification"]');
  if (closeBtn) {
    closeBtn.onclick = () => removeToast(toast);
  }

  function removeToast(el) {
    if (el.dataset.removing) return;
    el.dataset.removing = 'true';
    el.classList.add('toast-exiting');
    setTimeout(() => el.remove(), 250);
  }

  container.appendChild(toast);

  // Auto remove: 7s for critical/action toasts, 4s for general info
  const dismissDelay = (action || type === 'danger' || type === 'error' || type === 'warning') ? 7000 : 4000;
  setTimeout(() => {
    removeToast(toast);
  }, dismissDelay);
};

// 3. High-Precision Count-Up Animation Helper (RAF + Spring/Cubic Easing)
window.countUp = function(el, target, duration = 800, prefix = '', suffix = '') {
  if (!el) return;
  const targetNum = parseInt(target, 10) || 0;
  
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    el.textContent = `${prefix}${targetNum}${suffix}`;
    return;
  }

  const startVal = parseInt(el.dataset.currentVal || '0', 10) || 0;
  el.dataset.currentVal = targetNum;

  if (startVal === targetNum) {
    el.textContent = `${prefix}${targetNum}${suffix}`;
    return;
  }

  window.motionPriorityManager?.request(window.motionPriorityManager.PRIORITIES.P2_STATE_CHANGE, duration);
  const startTime = performance.now();

  function update(currentTime) {
    const elapsed = currentTime - startTime;
    const progress = Math.min(elapsed / duration, 1);
    const easeProgress = 1 - Math.pow(1 - progress, 3);
    const currentVal = Math.floor(startVal + (targetNum - startVal) * easeProgress);
    el.textContent = `${prefix}${currentVal}${suffix}`;

    if (progress < 1) {
      requestAnimationFrame(update);
    } else {
      el.textContent = `${prefix}${targetNum}${suffix}`;
      if (targetNum > startVal) {
        el.classList.add('badge-pop');
        setTimeout(() => el.classList.remove('badge-pop'), 500);
      }
    }
  }

  requestAnimationFrame(update);
};

// 4. Confetti Particle Burst Engine (Major Success Escalation)
window.burstConfetti = function(x, y) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  window.motionPriorityManager?.request(window.motionPriorityManager.PRIORITIES.P2_STATE_CHANGE, 1200);

  const count = 35;
  const colors = ['#F59E0B', '#E8890C', '#10B981', '#FBBF24', '#34D399', '#F97316', '#EF4444'];
  const particles = [];
  const originX = x !== undefined ? x : window.innerWidth / 2;
  const originY = y !== undefined ? y : window.innerHeight / 2;

  for (let i = 0; i < count; i++) {
    const el = document.createElement('div');
    el.className = 'confetti-particle';
    const color = colors[Math.floor(Math.random() * colors.length)];
    const size = Math.random() * 8 + 5;
    el.style.width = `${size}px`;
    el.style.height = `${size * 0.65}px`;
    el.style.backgroundColor = color;
    el.style.left = `${originX}px`;
    el.style.top = `${originY}px`;
    document.body.appendChild(el);

    const angle = Math.random() * Math.PI * 2;
    const velocity = Math.random() * 140 + 70;
    particles.push({
      el,
      x: 0,
      y: 0,
      vx: Math.cos(angle) * velocity,
      vy: Math.sin(angle) * velocity - 75,
      rotation: Math.random() * 360,
      vRot: (Math.random() - 0.5) * 24,
      opacity: 1
    });
  }

  let startTime = null;
  function step(timestamp) {
    if (!startTime) startTime = timestamp;
    const dt = (timestamp - startTime) / 1000;

    particles.forEach(p => {
      p.x += p.vx * 0.016;
      p.y += p.vy * 0.016;
      p.vy += 240 * 0.016;
      p.vx *= 0.985;
      p.rotation += p.vRot;
      p.opacity = Math.max(0, 1 - dt / 1.5);

      p.el.style.transform = `translate3d(${p.x}px, ${p.y}px, 0) rotate(${p.rotation}deg)`;
      p.el.style.opacity = p.opacity;
    });

    if (dt < 1.5) {
      requestAnimationFrame(step);
    } else {
      particles.forEach(p => p.el.remove());
    }
  }

  requestAnimationFrame(step);
};

// 5. Global Direct User Action & Ripple Engine (Priority 1)
window.initRipples = function() {
  document.addEventListener('click', (e) => {
    const target = e.target.closest('button, .category-pill, .kitchen-card, .recipe-card, a.btn-action, .onboard-gender-card');
    if (!target) return;

    // Instant interaction registration (Priority 1)
    window.motionPriorityManager?.triggerP1Action(target);

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const rect = target.getBoundingClientRect();
    const ripple = document.createElement('span');
    ripple.className = 'ripple';
    const size = Math.max(rect.width, rect.height);
    ripple.style.width = ripple.style.height = `${size}px`;
    ripple.style.left = `${e.clientX - rect.left - size / 2}px`;
    ripple.style.top = `${e.clientY - rect.top - size / 2}px`;

    target.classList.add('ripple-target');
    target.appendChild(ripple);

    setTimeout(() => {
      ripple.remove();
    }, 600);
  });
};

// 6. Button Loading State Utility (Zero Layout Shift)
window.setButtonLoading = function(btn, isLoading, originalHtml = null) {
  if (!btn) return;
  if (isLoading) {
    btn.dataset.originalContent = btn.innerHTML;
    btn.dataset.originalWidth = btn.offsetWidth + 'px';
    btn.style.width = btn.dataset.originalWidth;
    btn.classList.add('btn-loading');
    btn.disabled = true;
  } else {
    btn.classList.remove('btn-loading');
    btn.disabled = false;
    btn.style.width = '';
    if (originalHtml) {
      btn.innerHTML = originalHtml;
    } else if (btn.dataset.originalContent) {
      btn.innerHTML = btn.dataset.originalContent;
    }
  }
};

// 7. Smooth Modal Dialog Opening & Closing (Priority 3 Navigation/Structural)
window.openModal = function(id) {
  const el = document.getElementById(id);
  if (!el) return;
  window.motionPriorityManager?.request(window.motionPriorityManager.PRIORITIES.P3_NAVIGATION, 350);
  el.classList.remove('hidden', 'modal-closing');
  document.body.classList.add('modal-open');

  // Wire outside backdrop click dismiss once
  if (!el.dataset.backdropWired) {
    el.dataset.backdropWired = 'true';
    el.addEventListener('click', (e) => {
      if (e.target === el) {
        window.closeModal(id);
      }
    });
  }
  
  setTimeout(() => {
    const input = el.querySelector('input:not([type="hidden"]), select, textarea');
    if (input) input.focus();
  }, 100);
};

window.closeModal = function(id) {
  const el = document.getElementById(id);
  if (!el || el.classList.contains('hidden')) return;
  
  window.motionPriorityManager?.request(window.motionPriorityManager.PRIORITIES.P3_NAVIGATION, 250);
  el.classList.add('modal-closing');
  setTimeout(() => {
    el.classList.add('hidden');
    el.classList.remove('modal-closing');
    
    // Check if any other modal is still open
    const openModals = document.querySelectorAll('[id$="Modal"]:not(.hidden), [id$="-modal"]:not(.hidden)');
    if (openModals.length === 0) {
      document.body.classList.remove('modal-open');
    }
  }, 220);
};

// Global escape key listener to smoothly close topmost modal
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const openModals = Array.from(document.querySelectorAll('[id$="Modal"]:not(.hidden), [id$="-modal"]:not(.hidden)'));
    if (openModals.length > 0) {
      const topModal = openModals[openModals.length - 1];
      window.closeModal(topModal.id);
    }
  }
});

// 8. Theme Manager (Light ☀️, Dark 🌙, Warm Sunset 🌅)
window.themeManager = {
  init() {
    const savedTheme = localStorage.getItem('km_theme') || (window.currentUser && window.currentUser.theme) || 'light';
    this.applyTheme(savedTheme);

    const toggleBtn = document.getElementById('themeToggleBtn');
    if (toggleBtn) {
      toggleBtn.addEventListener('click', () => {
        const current = document.documentElement.getAttribute('data-theme') || 'light';
        let next = 'dark';
        if (current === 'light') next = 'dark';
        else if (current === 'dark') next = 'sunset';
        else next = 'light';

        this.applyTheme(next);
        this.syncThemeToServer(next);
        if (window.showToast) {
          const names = { light: '☀️ Light Cream Theme', dark: '🌙 Dark Warm Charcoal', sunset: '🌅 Sunset Amber Theme' };
          window.showToast(`Switched to ${names[next]}`, 'info');
        }
      });
    }
  },

  applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('km_theme', theme);
    const icon = document.getElementById('themeToggleIcon');
    if (icon) {
      if (theme === 'dark') icon.textContent = '🌙';
      else if (theme === 'sunset') icon.textContent = '🌅';
      else icon.textContent = '☀️';
    }
  },

  async syncThemeToServer(theme) {
    try {
      await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ theme })
      });
    } catch (e) {}
  }
};

// 9. Onboarding Wizard Flow
window.onboardingWizard = {
  currentStep: 1,
  selectedGender: 'girl',
  chosenName: 'Maya',

  init() {
    const modal = document.getElementById('onboardingModal');
    if (!modal) return;

    const completed = localStorage.getItem('km_onboarded');
    if (!completed) {
      modal.classList.remove('hidden');
    }

    document.querySelectorAll('.onboard-gender-card').forEach(card => {
      card.addEventListener('click', () => {
        document.querySelectorAll('.onboard-gender-card').forEach(c => c.classList.remove('ring-4', 'ring-amber-500', 'bg-amber-50', 'dark:bg-amber-950/40'));
        card.classList.add('ring-4', 'ring-amber-500', 'bg-amber-50', 'dark:bg-amber-950/40');
        this.selectedGender = card.getAttribute('data-gender');
        this.chosenName = this.selectedGender === 'girl' ? 'Maya' : 'Ravi';
        const nameInput = document.getElementById('onboardBuddyNameInput');
        if (nameInput) nameInput.value = this.chosenName;
      });
    });

    const nextToStep2 = document.getElementById('onboardNextStep1');
    const nextToStep3 = document.getElementById('onboardNextStep2');
    const finishBtn = document.getElementById('onboardFinishBtn');

    if (nextToStep2) nextToStep2.addEventListener('click', () => this.goToStep(2));
    if (nextToStep3) {
      nextToStep3.addEventListener('click', () => {
        const input = document.getElementById('onboardBuddyNameInput');
        if (input && input.value.trim()) {
          this.chosenName = input.value.trim();
        }
        this.updateStep3Preview();
        this.goToStep(3);
      });
    }
    if (finishBtn) finishBtn.addEventListener('click', () => this.finish());
  },

  goToStep(step) {
    this.currentStep = step;
    document.getElementById('onboardStep1')?.classList.toggle('hidden', step !== 1);
    document.getElementById('onboardStep2')?.classList.toggle('hidden', step !== 2);
    document.getElementById('onboardStep3')?.classList.toggle('hidden', step !== 3);
  },

  updateStep3Preview() {
    const avatar = document.getElementById('onboardStep3Avatar');
    const greeting = document.getElementById('onboardStep3Greeting');
    if (avatar) {
      avatar.src = this.selectedGender === 'boy' ? '/static/img/ravi.jpg' : '/static/img/maya.jpg';
    }
    if (greeting) {
      greeting.textContent = `Hey! I'm ${this.chosenName}, your new kitchen companion. Let's cook something amazing!`;
    }
  },

  async finish() {
    localStorage.setItem('km_onboarded', 'true');
    const modal = document.getElementById('onboardingModal');
    if (modal) modal.classList.add('hidden');

    try {
      await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          buddy_gender: this.selectedGender,
          buddy_name: this.chosenName
        })
      });

      window.location.reload();
    } catch (e) {
      window.location.reload();
    }
  }
};

// 10. Global Motion Engine: Viewport Scroll Reveal, Progress Bar, Debug HUD & Mobile Gestures
window.motionEngine = {
  progressTimeout: null,
  fpsCounter: 0,
  lastTime: performance.now(),
  frames: 0,

  init() {
    this.initScrollReveal();
    this.initLinkPageTransitions();
    this.initMobileTouchFeedback();
    this.initDebugHUD();
  },

  // Viewport Intersection Observer for staggered reveals (Priority 4 Content Entrance)
  initScrollReveal() {
    if (!('IntersectionObserver' in window)) return;
    const observer = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-revealed');
          observer.unobserve(entry.target);
        }
      });
    }, { threshold: 0.1, rootMargin: '0px 0px -40px 0px' });

    document.querySelectorAll('.reveal-on-scroll').forEach(el => observer.observe(el));
  },

  // Smooth Top Navigation Progress Bar
  startProgressBar() {
    const bar = document.getElementById('kmTopProgressBar');
    if (!bar) return;
    clearTimeout(this.progressTimeout);
    bar.style.transition = 'width 0.35s var(--km-ease-out), opacity 0.2s ease';
    bar.style.opacity = '1';
    bar.style.width = '35%';
    
    this.progressTimeout = setTimeout(() => {
      if (bar.style.width === '35%') bar.style.width = '75%';
    }, 400);
  },

  completeProgressBar() {
    const bar = document.getElementById('kmTopProgressBar');
    if (!bar) return;
    clearTimeout(this.progressTimeout);
    bar.style.width = '100%';
    setTimeout(() => {
      bar.style.opacity = '0';
      setTimeout(() => { bar.style.width = '0%'; }, 250);
    }, 200);
  },

  // Intercept internal page link clicks for smooth top progress bar & exit feel
  initLinkPageTransitions() {
    document.addEventListener('click', (e) => {
      const link = e.target.closest('a[href]');
      if (!link) return;
      const href = link.getAttribute('href');
      if (!href || href.startsWith('#') || href.startsWith('javascript:') || link.target === '_blank') return;
      if (href.startsWith('/') || href.startsWith(window.location.origin)) {
        this.startProgressBar();
      }
    });
  },

  // Mobile Touch Gestures & Active Feedback (Priority 1)
  initMobileTouchFeedback() {
    document.addEventListener('touchstart', (e) => {
      const card = e.target.closest('.kitchen-card, .recipe-card, .category-pill');
      if (card) {
        card.style.transform = 'scale(0.985)';
      }
    }, { passive: true });

    document.addEventListener('touchend', (e) => {
      const card = e.target.closest('.kitchen-card, .recipe-card, .category-pill');
      if (card) {
        setTimeout(() => { card.style.transform = ''; }, 150);
      }
    }, { passive: true });
  },

  // Real-time Motion Debug Mode (?motion=debug)
  initDebugHUD() {
    const urlParams = new URLSearchParams(window.location.search);
    if (!urlParams.has('motion') || urlParams.get('motion') !== 'debug') return;

    document.documentElement.classList.add('km-motion-debug-active');

    const hud = document.createElement('div');
    hud.id = 'kmMotionDebugHUD';
    hud.innerHTML = `
      <div style="font-weight:bold;color:#F59E0B;display:flex;align-items:center;gap:6px;">
        <span>⚡</span> <span>KM Motion & Priority Debugger</span>
      </div>
      <div>FPS: <span id="debugFPS" style="color:#10B981;font-weight:bold;">60</span></div>
      <div>Active Priority: <span id="debugPriority" style="color:#FBBF24;font-weight:bold;">P6 AMBIENT</span></div>
      <div>Animated Elements: <span id="debugCount">0 / 15</span></div>
      <div>Theme: <span id="debugTheme">${document.documentElement.getAttribute('data-theme') || 'light'}</span></div>
      <div>Reduced Motion: <span id="debugReduced">${window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'ON' : 'OFF'}</span></div>
    `;
    document.body.appendChild(hud);

    const fpsEl = document.getElementById('debugFPS');
    const priorityEl = document.getElementById('debugPriority');
    const countEl = document.getElementById('debugCount');

    const priorityNames = {
      0: 'P0 CRITICAL (Error/Expiry)',
      1: 'P1 USER ACTION',
      2: 'P2 STATE CHANGE',
      3: 'P3 NAVIGATION',
      4: 'P4 ENTRANCE',
      5: 'P5 MICRO',
      6: 'P6 AMBIENT IDLE'
    };

    const countAnimated = () => {
      const animated = document.querySelectorAll('.kitchen-card, .toast-item, .skeleton, [class*="km-"]').length;
      if (countEl) countEl.textContent = `${animated} / 15`;
      if (priorityEl) {
        const curP = window.motionPriorityManager?.activePriority ?? 6;
        priorityEl.textContent = priorityNames[curP] || 'P6 AMBIENT IDLE';
        priorityEl.style.color = curP === 0 ? '#EF4444' : (curP === 1 ? '#3B82F6' : (curP === 2 ? '#10B981' : '#FBBF24'));
      }
    };
    setInterval(countAnimated, 200);

    const calcFPS = (now) => {
      this.frames++;
      if (now - this.lastTime >= 1000) {
        const fps = Math.round((this.frames * 1000) / (now - this.lastTime));
        if (fpsEl) {
          fpsEl.textContent = fps;
          fpsEl.style.color = fps >= 55 ? '#10B981' : (fps >= 30 ? '#F59E0B' : '#EF4444');
        }
        this.frames = 0;
        this.lastTime = now;
      }
      requestAnimationFrame(calcFPS);
    };
    requestAnimationFrame(calcFPS);
  }
};

// 11. Kitchen Mate Seamless Router (SPA / Soft Navigation Engine)
window.kmSmoothRouter = {
  isNavigating: false,
  cache: new Map(),

  init() {
    this.interceptLinks();
    this.handlePopState();
    this.initScrollToTopButton();
  },

  interceptLinks() {
    document.addEventListener('click', (e) => {
      const link = e.target.closest('a[href]');
      if (!link) return;

      const href = link.getAttribute('href');
      if (!href || href.startsWith('#') || href.startsWith('javascript:') || href.startsWith('mailto:') || href.startsWith('tel:') || link.target === '_blank' || link.hasAttribute('download') || link.hasAttribute('data-no-pjax')) {
        return;
      }

      // Check same-origin
      let targetUrl;
      try {
        targetUrl = new URL(link.href, window.location.origin);
      } catch (err) {
        return;
      }
      if (targetUrl.origin !== window.location.origin) return;

      // Skip API endpoints, static assets, websockets
      if (targetUrl.pathname.startsWith('/api') || targetUrl.pathname.startsWith('/static')) return;

      e.preventDefault();

      // If already on this exact path and query, smooth scroll to top
      if (targetUrl.pathname === window.location.pathname && targetUrl.search === window.location.search) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }

      this.navigate(targetUrl.href, true);
    });

    // Hover prefetch for instantaneous responsiveness
    document.addEventListener('mouseover', (e) => {
      const link = e.target.closest('a[href]');
      if (!link || link.target === '_blank' || link.hasAttribute('data-no-pjax')) return;
      const href = link.getAttribute('href');
      if (!href || href.startsWith('#') || href.startsWith('javascript:')) return;
      try {
        const targetUrl = new URL(link.href, window.location.origin);
        if (targetUrl.origin === window.location.origin && !targetUrl.pathname.startsWith('/api') && !targetUrl.pathname.startsWith('/static')) {
          this.prefetch(targetUrl.href);
        }
      } catch(e) {}
    }, { passive: true });
  },

  prefetch(url) {
    if (this.cache.has(url)) return;
    fetch(url, { headers: { 'X-Requested-With': 'KitchenMatePJAX' } })
      .then(res => {
        if (res.ok) return res.text();
      })
      .then(html => {
        if (html) this.cache.set(url, html);
      })
      .catch(() => {});
  },

  handlePopState() {
    window.addEventListener('popstate', () => {
      this.navigate(window.location.href, false);
    });
  },

  async navigate(url, pushState = true) {
    if (this.isNavigating) return;
    this.isNavigating = true;

    window.motionEngine?.startProgressBar();
    window.motionPriorityManager?.request(window.motionPriorityManager.PRIORITIES.P3_NAVIGATION, 350);

    const mainEl = document.getElementById('kmMainContent') || document.querySelector('main');

    // Smooth exit animation on outgoing content
    if (mainEl) {
      mainEl.classList.add('pjax-transitioning-out');
    }

    try {
      let html = this.cache.get(url);
      if (!html) {
        const response = await fetch(url, {
          headers: { 'X-Requested-With': 'KitchenMatePJAX' }
        });
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        html = await response.text();
      }

      const parser = new DOMParser();
      const doc = parser.parseFromString(html, 'text/html');

      const applyNewDom = () => {
        // 1. Update Title
        if (doc.title) {
          document.title = doc.title;
        }

        // 2. Update Main Content
        const newMain = doc.getElementById('kmMainContent') || doc.querySelector('main');
        if (mainEl && newMain) {
          mainEl.innerHTML = newMain.innerHTML;
          mainEl.className = newMain.className;
        }

        // 3. Update Active Nav Classes
        this.updateNavLinks(url);

        // 4. Update History
        if (pushState) {
          window.history.pushState({}, '', url);
        }

        // 5. Scroll to top instantly before reveal
        window.scrollTo({ top: 0, behavior: 'instant' });
        if (mainEl) mainEl.scrollTop = 0;
      };

      if (document.startViewTransition) {
        await document.startViewTransition(() => applyNewDom()).finished;
      } else {
        await new Promise(r => setTimeout(r, 90));
        applyNewDom();
      }

      // Re-run page initializers & page scripts
      this.reinitPage(doc, url);

      // Entrance animation
      if (mainEl) {
        mainEl.classList.remove('pjax-transitioning-out');
        mainEl.classList.add('page-transition');
        setTimeout(() => mainEl.classList.remove('page-transition'), 300);
      }

      window.motionEngine?.initScrollReveal();
      window.motionEngine?.completeProgressBar();
    } catch (err) {
      console.warn('[kmSmoothRouter] Soft navigation fallback to hard reload:', err);
      window.location.href = url;
    } finally {
      this.isNavigating = false;
    }
  },

  updateNavLinks(urlStr) {
    const targetUrl = new URL(urlStr, window.location.origin);
    const path = targetUrl.pathname;

    // Desktop Left Sidebar
    document.querySelectorAll('aside nav a').forEach(a => {
      try {
        const aPath = new URL(a.href, window.location.origin).pathname;
        const isActive = (aPath === path) || (path === '/' && aPath === '/') || (path !== '/' && aPath !== '/' && path.startsWith(aPath));
        if (isActive) {
          a.className = "flex items-center gap-3.5 px-4 py-3 rounded-xl font-medium text-sm transition-all bg-amber-100/70 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 font-bold shadow-sm";
        } else {
          a.className = "flex items-center gap-3.5 px-4 py-3 rounded-xl font-medium text-sm transition-all text-stone-600 dark:text-stone-400 hover:bg-stone-100 dark:hover:bg-stone-800/60";
        }
      } catch(e) {}
    });

    // Mobile Bottom Navigation Bar
    document.querySelectorAll('nav.fixed a, nav.md\\:hidden a').forEach(a => {
      try {
        const aPath = new URL(a.href, window.location.origin).pathname;
        const isActive = (aPath === path) || (path === '/' && aPath === '/') || (path !== '/' && aPath !== '/' && path.startsWith(aPath));
        if (isActive) {
          a.className = "flex flex-col items-center gap-1 py-1 px-2 rounded-xl text-xs text-amber-600 font-bold";
        } else {
          a.className = "flex flex-col items-center gap-1 py-1 px-2 rounded-xl text-xs text-stone-500";
        }
      } catch(e) {}
    });
  },

  reinitPage(doc, url) {
    // 1. Dispatch custom events
    document.dispatchEvent(new CustomEvent('km:pageloaded', { detail: { url } }));
    document.dispatchEvent(new Event('DOMContentLoaded'));

    // 2. Evaluate script tags found inside <main>
    const scripts = doc.querySelectorAll('main script');
    scripts.forEach(oldScript => {
      try {
        const newScript = document.createElement('script');
        Array.from(oldScript.attributes).forEach(attr => newScript.setAttribute(attr.name, attr.value));
        newScript.textContent = oldScript.textContent;
        document.body.appendChild(newScript);
        setTimeout(() => newScript.remove(), 40);
      } catch(e) {}
    });

    // 3. Known page controllers
    const path = new URL(url, window.location.origin).pathname;
    if (path === '/') {
      if (window.chatManager?.init) window.chatManager.init();
      if (window.kitchen3D?.init) window.kitchen3D.init();
    } else {
      // Free 3D scene GPU cycles when leaving home page
      if (window.kitchen3D?.stopRenderLoop) window.kitchen3D.stopRenderLoop();
    }

    if (path === '/kitchen') {
      if (typeof window.loadInventory === 'function') window.loadInventory();
      if (typeof window.loadSidebarData === 'function') window.loadSidebarData();
    } else if (path === '/use-first') {
      if (typeof window.loadUseFirst === 'function') window.loadUseFirst();
    } else if (path === '/food-rescue') {
      if (typeof window.loadFoodRescue === 'function') window.loadFoodRescue();
      if (typeof window.loadPantryChips === 'function') window.loadPantryChips();
    } else if (path.startsWith('/recipes') || path.startsWith('/recipe/')) {
      if (window.FamilyRecipeManager) {
        window.recipeManager = new window.FamilyRecipeManager();
      }
    } else if (path === '/settings') {
      if (typeof window.loadHealthProfile === 'function') window.loadHealthProfile();
    } else if (path === '/cart') {
      if (typeof window.loadCartData === 'function') window.loadCartData();
    }
  },

  initScrollToTopButton() {
    let btn = document.getElementById('kmScrollToTopBtn');
    if (!btn) {
      btn = document.createElement('button');
      btn.id = 'kmScrollToTopBtn';
      btn.className = 'km-scroll-to-top';
      btn.setAttribute('aria-label', 'Scroll to top');
      btn.title = 'Scroll to top';
      btn.innerHTML = '↑';
      document.body.appendChild(btn);

      const getScrollY = () => {
        const main = document.getElementById('kmMainContent');
        return Math.max(window.scrollY || 0, (main ? main.scrollTop : 0));
      };

      btn.addEventListener('click', () => {
        window.scrollTo({ top: 0, behavior: 'smooth' });
        const main = document.getElementById('kmMainContent');
        if (main) main.scrollTo({ top: 0, behavior: 'smooth' });
      });

      const handleScroll = () => {
        if (getScrollY() > 280) {
          btn.classList.add('visible');
        } else {
          btn.classList.remove('visible');
        }
      };

      window.addEventListener('scroll', handleScroll, { passive: true });
      const main = document.getElementById('kmMainContent');
      if (main) main.addEventListener('scroll', handleScroll, { passive: true });
    }
  }
};

// Global Smart Cart Badge Manager
window.updateNavCartBadge = async function(count) {
  const badge = document.getElementById('navCartBadge');
  if (!badge) return;
  if (count !== undefined && count !== null) {
    const num = parseInt(count, 10) || 0;
    if (num > 0) {
      badge.textContent = num;
      badge.classList.remove('hidden');
    } else {
      badge.textContent = '0';
      badge.classList.add('hidden');
    }
    return;
  }
  try {
    const res = await fetch('/api/cart/count', { headers: { 'Accept': 'application/json' } });
    if (res.ok) {
      const data = await res.json();
      const num = parseInt(data.count, 10) || 0;
      if (num > 0) {
        badge.textContent = num;
        badge.classList.remove('hidden');
      } else {
        badge.textContent = '0';
        badge.classList.add('hidden');
      }
    }
  } catch(e) {}
};

// Initialize everything on DOMContentLoaded
document.addEventListener('DOMContentLoaded', () => {
  window.themeManager.init();
  window.onboardingWizard.init();
  window.initRipples();
  window.motionEngine.init();
  window.kmSmoothRouter.init();
  window.updateNavCartBadge();
});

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
    P6_AMBIENT: 6       // Background particles, ambient loops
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

// Global HTML Sanitization Utility (XSS Prevention)
window.escapeHtml = function(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
};

// 0. Auto CSRF Header Injection & Top Page Progress Indicator on Fetch Calls
if (!window.__kmFetchWrapped) {
  window.__kmFetchWrapped = true;
  const _originalFetch = window.fetch.bind(window);
  window.fetch = function(input, options) {
    const rawUrl = typeof input === 'string'
      ? input
      : (typeof URL !== 'undefined' && input instanceof URL)
        ? input.href
        : (input && typeof input === 'object' && input.url)
          ? String(input.url)
          : '';
    let isSameOrigin = rawUrl.startsWith('/') && !rawUrl.startsWith('//');
    if (!isSameOrigin && rawUrl && typeof window.location?.origin === 'string') {
      try {
        isSameOrigin = new URL(rawUrl, window.location.origin).origin === window.location.origin;
      } catch {
        isSameOrigin = false;
      }
    }

    // Never mutate headers or intercept errors on cross-origin SDK calls (e.g. Firebase Auth / Google Sign-In)
    if (!isSameOrigin) {
      return _originalFetch(input, options);
    }

    const reqMethod = (options && options.method) || (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET');
    const method = String(reqMethod || 'GET').toUpperCase();
    const fetchOpts = options ? { ...options } : {};

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      const token = window.csrfToken || document.querySelector('meta[name="csrf-token"]')?.getAttribute('content');
      if (token) {
        if (fetchOpts.headers instanceof Headers) {
          fetchOpts.headers.set('X-CSRFToken', token);
        } else if (Array.isArray(fetchOpts.headers)) {
          const h = new Headers(fetchOpts.headers);
          h.set('X-CSRFToken', token);
          fetchOpts.headers = h;
        } else if (typeof Request !== 'undefined' && input instanceof Request && !fetchOpts.headers) {
          const h = new Headers(input.headers);
          h.set('X-CSRFToken', token);
          fetchOpts.headers = h;
        } else {
          fetchOpts.headers = { ...(fetchOpts.headers || {}), 'X-CSRFToken': token };
        }
      }
      // Any state mutation invalidates cached PJAX snapshots so pages never show stale data
      if (window.kmSmoothRouter?.cache) {
        window.kmSmoothRouter.cache.clear();
      }
    }

    // Animate top loading progress bar
    window.motionEngine?.startProgressBar();

    return _originalFetch(input, options === undefined && !fetchOpts.headers ? undefined : fetchOpts)
      .then(res => {
        window.motionEngine?.completeProgressBar();
        return res;
      })
      .catch(err => {
        window.motionEngine?.completeProgressBar();
        if (!err || err.name !== 'AbortError') {
          window.motionPriorityManager?.triggerP0Critical(null, 'Network connection issue');
        }
        throw err;
      });
  };
}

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
    success: '<span class="w-5 h-5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center flex-shrink-0"><svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></span>',
    warning: '<span class="w-5 h-5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center flex-shrink-0"><svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 9v4"/><path d="M12 17h.01"/><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/></svg></span>',
    danger: '<span class="w-5 h-5 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-400 flex items-center justify-center flex-shrink-0"><svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg></span>',
    error: '<span class="w-5 h-5 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-400 flex items-center justify-center flex-shrink-0"><svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg></span>',
    info: '<span class="w-5 h-5 rounded-full bg-teal-500/15 text-teal-700 dark:text-teal-300 flex items-center justify-center flex-shrink-0"><svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg></span>'
  };

  const borderColors = {
    success: 'border border-emerald-500/35',
    warning: 'border border-amber-500/40',
    danger: 'border border-rose-500/40',
    error: 'border border-rose-500/40',
    info: 'border border-teal-500/30'
  };

  const borderClass = borderColors[type] || borderColors.info;
  borderClass.split(' ').filter(Boolean).forEach(cls => toast.classList.add(cls));
  
  let actionHtml = '';
  if (action && action.label && action.callback) {
    const actionId = `toast_action_${Date.now()}_${Math.floor(Math.random()*1000)}`;
    actionHtml = `<button id="${actionId}" class="ml-2 px-2.5 py-1 rounded-lg bg-teal-500/15 text-teal-800 dark:text-teal-300 text-xs font-bold hover:bg-teal-500/25 transition-colors">${window.escapeHtml(action.label)}</button>`;
    setTimeout(() => {
      document.getElementById(actionId)?.addEventListener('click', () => {
        action.callback();
        removeToast(toast);
      });
    }, 10);
  }

  toast.innerHTML = `
    ${icons[type] || icons.info}
    <div class="flex-1 text-xs font-semibold text-[var(--km-text)]">${window.escapeHtml(message)}</div>
    ${actionHtml}
    <button class="text-[var(--km-text-muted)] hover:text-[var(--km-text)] text-lg leading-none p-1" aria-label="Close notification">&times;</button>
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

  const count = 20;
  const colors = ['#263D32', '#D5A36A', '#4D876D', '#B98349', '#454A46'];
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

      p.el.style.transform = `translate(${p.x}px, ${p.y}px) rotate(${p.rotation}deg)`;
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

// 8. Theme Manager (Light Ivory Linen <-> Dark Obsidian Forest)
window.themeManager = {
  init() {
    const rawSaved = localStorage.getItem('km_theme') || (window.currentUser && window.currentUser.theme) || 'light';
    const initialTheme = rawSaved === 'dark' ? 'dark' : 'light';
    this.applyTheme(initialTheme);

    const toggleBtn = document.getElementById('themeToggleBtn');
    if (toggleBtn && !toggleBtn.dataset.kmBound) {
      toggleBtn.dataset.kmBound = '1';
      toggleBtn.addEventListener('click', () => {
        const current = document.documentElement.getAttribute('data-theme') || 'dark';
        const next = current === 'dark' ? 'light' : 'dark';

        this.applyTheme(next);
        this.syncThemeToServer(next);
        if (window.showToast) {
          const names = { light: 'Light Linen Theme', dark: 'Dark Obsidian Theme' };
          window.showToast(`Switched to ${names[next]}`, 'info');
        }
      });
    }
  },

  applyTheme(theme) {
    const clean = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', clean);
    document.documentElement.classList.toggle('dark', clean === 'dark');
    localStorage.setItem('km_theme', clean);
    const svg = clean === 'dark'
      ? '<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>'
      : '<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>';
    const icon = document.getElementById('themeToggleIcon');
    const mobileIcon = document.getElementById('mobileThemeIcon');
    if (icon) icon.innerHTML = svg;
    if (mobileIcon) mobileIcon.innerHTML = svg;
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
  selectedDiet: 'vegetarian',
  selectedAllergies: [],

  init() {
    const modal = document.getElementById('onboardingModal');
    if (!modal) return;

    const completed = localStorage.getItem('km_onboarded');
    if (!completed) {
      modal.classList.remove('hidden');
    }

    document.querySelectorAll('.onboard-diet-card').forEach(card => {
      card.addEventListener('click', () => {
        document.querySelectorAll('.onboard-diet-card').forEach(c => {
          c.classList.remove('border-2', 'border-[var(--km-primary)]', 'bg-[var(--km-safe-bg)]');
          c.classList.add('border', 'border-[var(--km-border)]', 'bg-[var(--km-surface-2)]');
        });
        card.classList.remove('border', 'border-[var(--km-border)]', 'bg-[var(--km-surface-2)]');
        card.classList.add('border', 'border-[var(--km-primary)]', 'bg-[var(--km-safe-bg)]');
        this.selectedDiet = card.getAttribute('data-diet') || 'vegetarian';
      });
    });

    const nextToStep2 = document.getElementById('onboardNextStep1');
    const nextToStep3 = document.getElementById('onboardNextStep2');
    const finishBtn = document.getElementById('onboardFinishBtn');

    if (nextToStep2) nextToStep2.addEventListener('click', () => this.goToStep(2));
    if (nextToStep3) {
      nextToStep3.addEventListener('click', () => {
        const checked = [];
        document.querySelectorAll('.onboard-allergen-cb:checked').forEach(cb => checked.push(cb.value));
        this.selectedAllergies = checked;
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

  async finish() {
    localStorage.setItem('km_onboarded', 'true');
    const modal = document.getElementById('onboardingModal');
    if (modal) modal.classList.add('hidden');

    try {
      await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          diet_mode: this.selectedDiet,
          allergies: this.selectedAllergies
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
      <div style="font-weight:bold;color:#10B981;display:flex;align-items:center;gap:6px;">
        <span>KM Motion & Priority Debugger</span>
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
    if (this._initialized) return;
    this._initialized = true;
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

  _normalizeUrl(url) {
    try {
      return new URL(String(url || window.location.pathname), window.location.origin).href;
    } catch {
      return String(url || '');
    }
  },

  prefetch(url) {
    const key = this._normalizeUrl(url);
    const existing = this.cache.get(key);
    if (existing && Date.now() - existing.ts < 15000) return;
    fetch(key, { headers: { 'X-Requested-With': 'KitchenMatePJAX' } })
      .then(res => {
        if (res.ok) return res.text();
      })
      .then(html => {
        if (html) this.cache.set(key, { html, ts: Date.now() });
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

    const targetHref = this._normalizeUrl(url);
    window.motionEngine?.startProgressBar();
    window.motionPriorityManager?.request(window.motionPriorityManager.PRIORITIES.P3_NAVIGATION, 350);

    // Ensure open modals, voice drawers, and body scroll-lock never persist across soft navigation
    document.querySelectorAll('[role="dialog"][aria-modal="true"]:not(.hidden)').forEach((m) => {
      m.classList.add('hidden');
      m.classList.remove('modal-closing');
    });
    document.body.classList.remove('modal-open');
    window.jarvisOrb?.closePanel?.();
    window.jarvisOrb?.closeContextMenu?.();

    const mainEl = document.getElementById('kmMainContent') || document.querySelector('main');

    // Smooth exit animation on outgoing content
    if (mainEl) {
      mainEl.classList.add('pjax-transitioning-out');
    }

    try {
      const cached = this.cache.get(targetHref);
      let html = cached && Date.now() - cached.ts < 15000 ? cached.html : null;
      if (!html) {
        const response = await fetch(targetHref, {
          headers: { 'X-Requested-With': 'KitchenMatePJAX' }
        });
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        html = await response.text();
      }

      const parser = new DOMParser();
      const doc = parser.parseFromString(html, 'text/html');

      let domApplied = false;
      const applyNewDom = () => {
        if (domApplied) return;
        domApplied = true;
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
        this.updateNavLinks(targetHref);

        // 4. Update History
        if (pushState) {
          window.history.pushState({}, '', targetHref);
        }

        // 5. Scroll to top instantly before reveal
        try {
          window.scrollTo({ top: 0, behavior: 'auto' });
        } catch {
          window.scrollTo(0, 0);
        }
        if (mainEl) mainEl.scrollTop = 0;
      };

      if (document.startViewTransition) {
        try {
          await document.startViewTransition(() => applyNewDom()).finished;
        } catch {
          applyNewDom();
        }
      } else {
        await new Promise(r => setTimeout(r, 90));
        applyNewDom();
      }

      // Re-run page initializers & page scripts (lazy-load Chart.js when entering chart routes)
      await this.reinitPage(doc, targetHref);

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

    // Desktop Left Workspace Rail
    document.querySelectorAll('aside nav a').forEach(a => {
      try {
        const aPath = new URL(a.href, window.location.origin).pathname;
        const isActive = (aPath === path) || (path === '/' && aPath === '/kitchen');
        const svg = a.querySelector('svg');
        if (isActive) {
          a.setAttribute('aria-current', 'page');
          a.className = "flex items-center gap-3 px-3 py-2.5 rounded-lg text-[13.5px] transition-colors whitespace-nowrap bg-[var(--km-surface-2)] text-[var(--km-text)] font-semibold";
          if (svg) svg.classList.add('text-[var(--km-primary)]');
        } else {
          a.removeAttribute('aria-current');
          a.className = "flex items-center gap-3 px-3 py-2.5 rounded-lg text-[13.5px] transition-colors whitespace-nowrap text-[var(--km-text-muted)] font-medium hover:bg-[var(--km-surface-2)]/60 hover:text-[var(--km-text)]";
          if (svg) svg.classList.remove('text-[var(--km-primary)]');
        }
      } catch(e) {}
    });

    // Update desktop top bar page title breadcrumb
    const pageTitleMap = {
      '/': 'My Kitchen',
      '/dashboard': 'Dashboard',
      '/kitchen': 'My Kitchen',
      '/use-first': 'Use First',
      '/cart': 'Smart Cart',
      '/food-rescue': 'Food Rescue',
      '/meal-planner': 'Meal Planner',
      '/price-intelligence': 'Price Intelligence',
      '/insights': 'Insights',
      '/settings': 'Settings',
      '/assistant': 'Maya Assistant',
    };
    const breadcrumbEl = document.getElementById('kmTopPageTitle');
    if (breadcrumbEl) {
      breadcrumbEl.textContent = pageTitleMap[path] || 'Workspace';
    }

    // Mobile Bottom Navigation Bar
    document.querySelectorAll('nav.md\\:hidden a').forEach(a => {
      try {
        const aPath = new URL(a.href, window.location.origin).pathname;
        const isActive = (aPath === path) || (path === '/' && aPath === '/kitchen');
        if (isActive) {
          a.setAttribute('aria-current', 'page');
          a.className = "flex flex-col items-center justify-center gap-0.5 min-h-[46px] py-1 px-0.5 rounded-xl text-[10px] whitespace-nowrap text-[var(--km-primary)] bg-[var(--km-surface-2)] font-semibold";
        } else {
          a.removeAttribute('aria-current');
          a.className = "flex flex-col items-center justify-center gap-0.5 min-h-[46px] py-1 px-0.5 rounded-xl text-[10px] whitespace-nowrap text-[var(--km-text-muted)] font-medium";
        }
      } catch(e) {}
    });
  },

  async ensureChartDependencies() {
    const loadScript = (src) =>
      new Promise((resolve) => {
        if (document.querySelector(`script[src="${src}"]`)) return resolve();
        const s = document.createElement('script');
        s.src = src;
        s.onload = () => resolve();
        s.onerror = () => resolve();
        document.head.appendChild(s);
      });
    if (!window.Chart) {
      await loadScript('https://cdn.jsdelivr.net/npm/chart.js@4.4.4/dist/chart.umd.min.js');
    }
    if (!window.KMVisuals) {
      await loadScript('/static/js/visualizations.js');
    }
  },

  async reinitPage(doc, url) {
    // 0. Sync body data-page and background image class
    const nextPage = doc.body?.getAttribute('data-page');
    if (nextPage) {
      document.body.setAttribute('data-page', nextPage);
      const bgImg = document.querySelector('.km-global-bg-image');
      if (bgImg) {
        bgImg.className = `km-global-bg-image km-bg-${nextPage}`;
      }
      if (['insights', 'price_intelligence', 'food_rescue'].includes(nextPage)) {
        await this.ensureChartDependencies();
      }
    }

    // 0b. Sync CSRF token if document provided a newer session token (only when not currently overriding)
    const nextCsrf = doc.querySelector('meta[name="csrf-token"]')?.getAttribute('content');
    if (nextCsrf && (!window.kmFirebase?.getState?.()?.signedIn || !window.csrfToken)) {
      window.csrfToken = nextCsrf;
      const curMeta = document.querySelector('meta[name="csrf-token"]');
      if (curMeta) curMeta.setAttribute('content', nextCsrf);
    }

    // 1. Evaluate page-specific scripts from <main> and #kmPageScripts
    const scripts = [
      ...Array.from(doc.querySelectorAll('main script')),
      ...Array.from(doc.querySelectorAll('#kmPageScripts script')),
    ];
    for (const oldScript of scripts) {
      const srcAttr = oldScript.getAttribute('src');
      if (srcAttr) {
        if (!document.querySelector(`script[src="${srcAttr}"]`)) {
          await new Promise((resolve) => {
            const s = document.createElement('script');
            s.src = srcAttr;
            s.onload = () => resolve();
            s.onerror = () => resolve();
            document.body.appendChild(s);
          });
        }
        continue;
      }
      if (!oldScript.textContent || !oldScript.textContent.trim()) continue;
      try {
        const newScript = document.createElement('script');
        Array.from(oldScript.attributes).forEach(attr => newScript.setAttribute(attr.name, attr.value));
        newScript.textContent = oldScript.textContent;
        document.body.appendChild(newScript);
        setTimeout(() => newScript.remove(), 40);
      } catch (err) {
        console.warn('[kmSmoothRouter] Inline page script error:', err);
      }
    }

    // 2. Dispatch custom events
    document.dispatchEvent(new CustomEvent('km:pageloaded', { detail: { url } }));

    // 3. Known page controllers
    const path = new URL(url, window.location.origin).pathname;

    if (path === '/' || path === '/kitchen') {
      if (typeof window.loadInventory === 'function') window.loadInventory();
      if (typeof window.loadSidebarData === 'function') window.loadSidebarData();
    } else if (path === '/dashboard') {
      if (typeof window.loadDashboard === 'function') window.loadDashboard();
    } else if (path === '/use-first') {
      if (typeof window.loadUseFirst === 'function') window.loadUseFirst();
    } else if (path === '/food-rescue') {
      if (typeof window.loadFoodRescue === 'function') window.loadFoodRescue();
      if (typeof window.loadPantryChips === 'function') window.loadPantryChips();
    } else if (path === '/meal-planner') {
      if (typeof window.loadMealPlanner === 'function') window.loadMealPlanner();
    } else if (path === '/insights') {
      if (typeof window.loadInsights === 'function') window.loadInsights();
      if (typeof window.loadKitchenCoach === 'function') window.loadKitchenCoach();
    } else if (path === '/settings') {
      if (typeof window.loadHealthProfile === 'function') window.loadHealthProfile();
      window.kmBrowserPopup?.renderSettingsCard?.();
    } else if (path === '/price-intelligence') {
      if (typeof window.loadPriceIntelligence === 'function') window.loadPriceIntelligence();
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

// Global Smart Cart Badge Manager (syncs both desktop sidebar and mobile bottom nav)
window.updateNavCartBadge = async function(count) {
  const badges = [
    document.getElementById('navCartBadge'),
    document.getElementById('mobileNavCartBadge'),
  ].filter(Boolean);
  if (badges.length === 0) return;

  const applyCount = (rawCount) => {
    const num = parseInt(rawCount, 10) || 0;
    badges.forEach((badge) => {
      if (num > 0) {
        badge.textContent = num > 99 ? '99+' : String(num);
        badge.classList.remove('hidden');
      } else {
        badge.textContent = '0';
        badge.classList.add('hidden');
      }
    });
  };

  if (count !== undefined && count !== null) {
    applyCount(count);
    return;
  }
  try {
    const res = await fetch('/api/cart/count', { headers: { 'Accept': 'application/json' } });
    if (res.ok) {
      const data = await res.json();
      applyCount(data.count);
    }
  } catch(e) {}
};

// Reusable In-App Confirmation Dialog (iframe-safe replacement for window.confirm)
window.kmConfirm = function(title, message, confirmLabel = 'Confirm', tone = 'primary') {
  return new Promise((resolve) => {
    const modal = document.getElementById('kmConfirmModal');
    const titleEl = document.getElementById('kmConfirmTitle');
    const msgEl = document.getElementById('kmConfirmMessage');
    const okBtn = document.getElementById('kmConfirmOkBtn');
    const cancelBtn = document.getElementById('kmConfirmCancelBtn');

    if (!modal || !okBtn || !cancelBtn) {
      resolve(true);
      return;
    }

    titleEl.textContent = title || 'Confirm Action';
    msgEl.textContent = message || '';
    okBtn.textContent = confirmLabel || 'Confirm';
    okBtn.className = tone === 'danger'
      ? 'px-4 py-2 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white transition-colors'
      : 'px-4 py-2 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white transition-colors';

    const cleanup = (result) => {
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      window.closeModal('kmConfirmModal');
      resolve(result);
    };
    const onOk = () => cleanup(true);
    const onCancel = () => cleanup(false);

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    window.openModal('kmConfirmModal');
  });
};

// Global Command Palette (Ctrl+K / Cmd+K)
window.kmCommandPalette = {
  items: [],
  activeIndex: 0,
  searchTimer: null,

  init() {
    const input = document.getElementById('kmCmdInput');
    if (!input) return;

    document.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        this.open();
      }
    });

    input.addEventListener('input', () => {
      clearTimeout(this.searchTimer);
      this.searchTimer = setTimeout(() => this.search(input.value.trim()), 120);
    });

    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (this.items.length > 0) {
          this.activeIndex = (this.activeIndex + 1) % this.items.length;
          this.highlight();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (this.items.length > 0) {
          this.activeIndex = (this.activeIndex - 1 + this.items.length) % this.items.length;
          this.highlight();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const selected = this.items[this.activeIndex];
        if (selected) this.execute(selected);
      }
    });
  },

  open() {
    window.openModal('kmCommandPaletteModal');
    const input = document.getElementById('kmCmdInput');
    const groundedBox = document.getElementById('kmCmdGroundedBox');
    if (groundedBox) {
      groundedBox.classList.add('hidden');
      groundedBox.innerHTML = '';
    }
    if (input) {
      input.value = '';
      setTimeout(() => input.focus(), 60);
    }
    this.search('');
  },

  close() {
    window.closeModal('kmCommandPaletteModal');
  },

  async runGroundedWebSearch(overrideQuery, mode = 'general') {
    const input = document.getElementById('kmCmdInput');
    const box = document.getElementById('kmCmdGroundedBox');
    const query = String(overrideQuery || input?.value || '').trim();
    if (!query || !box) {
      if (window.showToast) window.showToast('Type a food, price, or safety question first.', 'info');
      return;
    }

    box.classList.remove('hidden');
    box.innerHTML = `<div class="text-xs text-[var(--km-text-muted)] py-1">Searching live web via Google Search for "${window.escapeHtml(query)}"...</div>`;

    try {
      const res = await fetch('/api/search/grounded', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, mode }),
      });
      const payload = await res.json();
      if (!res.ok || !payload.success) {
        throw new Error(payload.error || 'Google Search lookup failed');
      }
      const result = payload.result;
      const safeAnswer = window.escapeHtml(result.answer || '').replace(/\n/g, '<br>');
      const sourcesHtml = (result.sources || []).length
        ? `<div class="pt-2 border-t border-[var(--border)] flex flex-wrap gap-2 items-center">
            <span class="text-[10px] font-bold uppercase tracking-wider text-[var(--km-text-muted)]">Sources:</span>
            ${result.sources
              .slice(0, 5)
              .map(
                (s) =>
                  `<a href="${window.escapeHtml(s.uri)}" target="_blank" rel="noopener noreferrer" class="text-[11px] font-semibold text-teal-700 dark:text-teal-300 hover:underline truncate max-w-[220px]">${window.escapeHtml(s.title || s.uri)} ↗</a>`
              )
              .join('<span class="text-[var(--km-text-muted)]">·</span>')}
          </div>`
        : '';

      box.innerHTML = `
        <div class="flex items-center justify-between gap-2">
          <div class="text-[11px] font-bold text-teal-700 dark:text-teal-300">Live Google Search Answer · ${window.escapeHtml(result.model || 'gemini-4-hydrogen')}</div>
          <button type="button" onclick="document.getElementById('kmCmdGroundedBox')?.classList.add('hidden')" class="text-xs text-[var(--km-text-muted)] hover:text-[var(--km-text)]">Dismiss</button>
        </div>
        <div class="text-xs text-[var(--km-text)] leading-relaxed">${safeAnswer}</div>
        ${sourcesHtml}
      `;

      if (window.kmFirebase?.saveSearchHistory) {
        void window.kmFirebase.saveSearchHistory({
          query: result.query,
          mode: result.mode,
          answer: result.answer,
          sources: result.sources || [],
        });
      }
    } catch (err) {
      box.innerHTML = `<div class="text-xs text-rose-500">Live web search error: ${window.escapeHtml(err?.message || 'Unable to fetch Google Search data')}</div>`;
    }
  },

  async search(query) {
    const container = document.getElementById('kmCmdResults');
    if (!container) return;

    const quickActions = [
      ...(query && query.length >= 3
        ? [
            {
              group: 'Live Google Search',
              title: `Search Google for "${query}"`,
              subtitle: 'Get up-to-date grocery prices, food safety & nutrition with verified web sources',
              keepOpen: true,
              action: () => this.runGroundedWebSearch(query, 'general'),
            },
          ]
        : [
            {
              group: 'Live Google Search',
              title: 'Check today’s milk, tomato & onion market prices',
              subtitle: 'Grounded in live Google Search data',
              keepOpen: true,
              action: () => this.runGroundedWebSearch('Current retail prices of milk, tomatoes, and onions in India today', 'price'),
            },
            {
              group: 'Live Google Search',
              title: 'Check safe fridge storage life for cooked rice & paneer',
              subtitle: 'USDA / FSSAI food safety guidelines via Google Search',
              keepOpen: true,
              action: () => this.runGroundedWebSearch('How long can cooked rice and fresh paneer be safely stored in the refrigerator?', 'safety'),
            },
          ]),
      { group: 'Quick Actions', title: 'Generate 7-Day Meal Plan', subtitle: 'Plan meals around expiring pantry items', url: '/meal-planner' },
      { group: 'Quick Actions', title: 'Switch Theme (Light / Dark)', subtitle: 'Toggle Kitchen Mate appearance', action: () => document.getElementById('themeToggleBtn')?.click() },
    ].filter(a => !query || a.group === 'Live Google Search' || a.title.toLowerCase().includes(query.toLowerCase()) || a.subtitle.toLowerCase().includes(query.toLowerCase()));

    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(query)}`);
      const data = res.ok ? await res.json() : { pages: [], pantry: [], recipes: [], catalog: [] };

      const flat = [];
      quickActions.forEach(a => flat.push(a));
      (data.pages || []).forEach(p => flat.push({ group: 'Pages', title: p.title, subtitle: p.subtitle, url: p.url }));
      (data.pantry || []).forEach(it => flat.push({
        group: 'Pantry Stock',
        title: it.name,
        subtitle: `${it.quantity} ${it.unit} · ${it.badge_text || it.category}`,
        url: it.url
      }));
      (data.recipes || []).forEach(r => flat.push({
        group: 'Food Rescue Recipes',
        title: r.title,
        subtitle: `${r.match_percentage || 0}% pantry match · ${r.prep_time || '20 mins'}`,
        url: r.url
      }));
      (data.catalog || []).forEach(c => flat.push({
        group: 'Product Catalog',
        title: c.product_name,
        subtitle: `Health lookup · ${c.category}`,
        url: c.url
      }));

      this.items = flat;
      this.activeIndex = 0;

      if (flat.length === 0) {
        container.innerHTML = `<div class="py-10 text-center text-xs text-[var(--km-text-muted)]">No matches found for "${window.escapeHtml(query)}"</div>`;
        return;
      }

      const grouped = {};
      flat.forEach((item, idx) => {
        if (!grouped[item.group]) grouped[item.group] = [];
        grouped[item.group].push({ ...item, idx });
      });

      container.innerHTML = Object.entries(grouped).map(([group, rows]) => `
        <div class="mb-2">
          <div class="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-[var(--km-text-muted)]">${window.escapeHtml(group)}</div>
          <div class="space-y-0.5">
            ${rows.map(r => `
              <button type="button" data-cmd-idx="${r.idx}" class="km-cmd-row w-full text-left px-3 py-2 rounded-xl flex items-center justify-between gap-3 transition-colors hover:bg-emerald-500/10">
                <div class="min-w-0">
                  <div class="text-xs font-bold text-[var(--km-text)] truncate">${window.escapeHtml(r.title)}</div>
                  <div class="text-[11px] text-[var(--km-text-muted)] truncate">${window.escapeHtml(r.subtitle || '')}</div>
                </div>
                <span class="text-[10px] font-mono text-[var(--km-text-muted)] flex-shrink-0">↵</span>
              </button>
            `).join('')}
          </div>
        </div>
      `).join('');

      container.querySelectorAll('.km-cmd-row').forEach(btn => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.getAttribute('data-cmd-idx'));
          if (this.items[idx]) this.execute(this.items[idx]);
        });
      });

      this.highlight();
    } catch (e) {
      container.innerHTML = `<div class="py-6 text-center text-xs text-rose-500">Search unavailable right now.</div>`;
    }
  },

  highlight() {
    document.querySelectorAll('.km-cmd-row').forEach(el => {
      const idx = Number(el.getAttribute('data-cmd-idx'));
      if (idx === this.activeIndex) {
        el.classList.add('bg-emerald-500/15');
        el.scrollIntoView({ block: 'nearest' });
      } else {
        el.classList.remove('bg-emerald-500/15');
      }
    });
  },

  execute(item) {
    if (!item.keepOpen) {
      this.close();
    }
    if (typeof item.action === 'function') {
      item.action();
    } else if (item.url) {
      if (window.kmSmoothRouter) {
        window.kmSmoothRouter.navigate(item.url, true);
      } else {
        window.location.href = item.url;
      }
    }
  }
};

// Initialize everything on DOMContentLoaded or immediately if DOM is already interactive/complete
function _initKitchenMateApp() {
  if (window.__kmAppInitialized) return;
  window.__kmAppInitialized = true;
  window.themeManager.init();
  window.onboardingWizard.init();
  window.initRipples();
  window.motionEngine.init();
  window.kmSmoothRouter.init();
  window.kmCommandPalette.init();
  window.updateNavCartBadge();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', _initKitchenMateApp);
} else {
  _initKitchenMateApp();
}

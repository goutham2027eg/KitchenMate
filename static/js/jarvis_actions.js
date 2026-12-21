/**
 * JARVIS Action Handler
 * Listens for 'jarvis_action' SSE events & dispatches UI actions across the whole app.
 */

class JarvisActionHandler {
    constructor() {
        this.activeTimer = null;
        this.init();
    }

    init() {
        this._lastReportedPage = null;
        // Listen to custom DOM events or hook into existing SSE EventSource
        window.addEventListener('jarvis-action-event', (e) => {
            if (e.detail) {
                this.handleAction(e.detail);
            }
        });

        window.addEventListener('km:pageloaded', () => {
            this.reportCurrentPage();
        });

        // Inform backend of current page on load
        this.reportCurrentPage();

        // Also expose to window
        window.jarvisActions = this;
    }

    reportCurrentPage() {
        const path = window.location.pathname;
        if (this._lastReportedPage === path) return;
        this._lastReportedPage = path;
        fetch('/api/jarvis/page-context', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ page: path })
        }).catch(err => console.debug('Page context sync notice:', err));
    }

    handleAction(eventData) {
        if (!eventData) return;
        if (Array.isArray(eventData)) {
            eventData.forEach((ev) => this.handleAction(ev));
            return;
        }
        const actionType = eventData.action || eventData.type;
        if (!actionType) return;

        console.log('[JARVIS Action Executing]:', actionType, eventData);

        switch (actionType) {
            case 'navigate_to':
                this.navigate(eventData.url || eventData.page || eventData.payload?.url || eventData.payload?.page);
                break;

            case 'open_cooking_mode':
                this.openCookingMode(eventData);
                break;

            case 'update_cooking_step':
                this.updateCookingStep(eventData);
                break;

            case 'complete_cooking_mode':
                this.completeCookingMode(eventData);
                break;

            case 'refresh_inventory':
                window.dispatchEvent(new CustomEvent('inventory-updated'));
                this.showToast(eventData.toast || 'Inventory refreshed', 'success');
                break;

            case 'refresh_shopping':
                window.dispatchEvent(new CustomEvent('cart-updated'));
                window.updateNavCartBadge?.();
                this.showToast(eventData.toast || 'Shopping list updated 🛒', 'success');
                break;

            case 'go_back':
                window.history.back();
                this.showToast('Navigated back', 'success');
                break;

            case 'open_modal':
                this.openModal(eventData.payload?.modal_id || eventData.modal_id, eventData);
                break;

            case 'close_modal':
                this.closeModal(eventData.payload?.modal_id || eventData.modal_id);
                break;

            case 'scroll_to_section':
                this.scrollToSection(eventData.section_id || eventData.payload?.section_id);
                break;

            case 'scroll_direction': {
                const dir = String(eventData.direction || 'down').toLowerCase();
                const scroller = document.getElementById('kmMainContent') || window;
                const delta = dir === 'up' ? -480 : dir === 'down' ? 480 : (dir.includes('top') ? -99999 : 99999);
                if (scroller === window) window.scrollBy({ top: delta, behavior: 'smooth' });
                else scroller.scrollBy({ top: delta, behavior: 'smooth' });
                break;
            }

            case 'search_query': {
                if (window.kmCommandPalette) {
                    window.kmCommandPalette.open();
                    const inp = document.getElementById('kmCmdInput');
                    const q = String(eventData.query || '').trim();
                    if (inp && q) {
                        inp.value = q;
                        inp.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                }
                break;
            }

            case 'mark_notifications_read':
                window.kmNotifications?.markAllRead?.();
                this.showToast('Notifications marked read', 'success');
                break;

            case 'set_timer':
                this.startTimer(eventData.minutes || eventData.payload?.minutes || 5, eventData.label || eventData.payload?.label);
                break;

            case 'cancel_timer':
                this.cancelTimer();
                break;

            case 'theme_toggled':
                this.toggleTheme(eventData.mode || eventData.payload?.mode);
                break;

            case 'set_language':
                window.jarvisOrb?.setLanguage?.(eventData.language || 'en-IN');
                this.showToast('Language updated', 'success');
                break;

            case 'trigger_export':
                this.triggerExport();
                break;

            case 'voice_control':
                if (eventData.command === 'stop_speaking') window.mayaVoice?.interrupt?.();
                else if (eventData.command === 'pause_listening') window.mayaVoice?.pauseListening?.();
                else if (eventData.command === 'resume_listening') window.mayaVoice?.resumeListening?.();
                break;

            case 'show_toast':
                this.showToast(eventData.message || eventData.toast || eventData.payload?.message, eventData.level || 'info');
                break;

            default:
                if (eventData.toast) {
                    this.showToast(eventData.toast, 'info');
                }
        }
    }

    navigate(url) {
        if (!url) return;
        this._lastReportedPage = url;
        if (window.kmSmoothRouter && typeof window.kmSmoothRouter.navigate === 'function') {
            window.kmSmoothRouter.navigate(url, true);
        } else {
            window.location.href = url;
        }
    }

    openModal(modalId, payload) {
        const modal = document.getElementById(modalId) || document.querySelector(`[data-modal="${modalId}"]`);
        if (modal) {
            modal.classList.remove('hidden');
            modal.classList.add('flex');
            this.showToast('Modal opened', 'success');
        } else {
            console.warn('Modal not found:', modalId);
        }
    }

    closeModal(modalId) {
        if (modalId) {
            const modal = document.getElementById(modalId) || document.querySelector(`[data-modal="${modalId}"]`);
            if (modal) {
                modal.classList.add('hidden');
                modal.classList.remove('flex');
            }
        } else {
            // Close any open modal
            const openModals = document.querySelectorAll('.fixed:not(.hidden), [role="dialog"]:not(.hidden)');
            openModals.forEach(m => {
                if (m.id !== 'jarvis-orb-container') {
                    m.classList.add('hidden');
                }
            });
        }
        this.showToast('Closed modal', 'info');
    }

    highlightElement(selector, duration = 3000) {
        if (!selector) return;
        const el = document.querySelector(selector);
        if (el) {
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            el.classList.add('jarvis-highlight');
            setTimeout(() => {
                el.classList.remove('jarvis-highlight');
            }, duration);
        }
    }

    scrollToSection(sectionId) {
        const target = document.getElementById(sectionId) || document.querySelector(`[name="${sectionId}"]`);
        if (target) {
            target.scrollIntoView({ behavior: 'smooth', block: 'start' });
            this.showToast(`Scrolled to ${sectionId}`, 'info');
        }
    }

    startTimer(minutes, label = 'Kitchen Timer') {
        this.cancelTimer();
        const durationSec = Math.round(minutes * 60);
        let remaining = durationSec;

        let widget = document.getElementById('jarvis-timer-widget');
        if (!widget) {
            widget = document.createElement('div');
            widget.id = 'jarvis-timer-widget';
            document.body.appendChild(widget);
        }

        const updateDisplay = () => {
            const mins = Math.floor(remaining / 60);
            const secs = remaining % 60;
            const timeStr = `${mins}:${secs.toString().padStart(2, '0')}`;
            widget.innerHTML = `
                <div class="flex items-center gap-2">
                    <span class="animate-pulse text-amber-400">⏱️</span>
                    <div>
                        <div class="text-xs text-amber-200">${label}</div>
                        <div class="text-lg font-bold font-mono text-white">${timeStr}</div>
                    </div>
                    <button onclick="window.jarvisActions.cancelTimer()" class="ml-2 text-xs text-slate-400 hover:text-white px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700">✕</button>
                </div>
            `;
        };

        updateDisplay();
        this.showToast(`⏱️ Timer set for ${minutes} min`, 'success');

        this.activeTimer = setInterval(() => {
            remaining--;
            if (remaining <= 0) {
                clearInterval(this.activeTimer);
                this.activeTimer = null;
                if (widget) widget.remove();
                this.showToast(`🔔 Time's up for: ${label}!`, 'success');
                // Play subtle beep if audio context available
                try {
                    const ctx = new (window.AudioContext || window.webkitAudioContext)();
                    const osc = ctx.createOscillator();
                    osc.connect(ctx.destination);
                    osc.frequency.setValueAtTime(880, ctx.currentTime);
                    osc.start();
                    osc.stop(ctx.currentTime + 0.6);
                } catch (e) {}
            } else {
                updateDisplay();
            }
        }, 1000);
    }

    cancelTimer() {
        if (this.activeTimer) {
            clearInterval(this.activeTimer);
            this.activeTimer = null;
        }
        const widget = document.getElementById('jarvis-timer-widget');
        if (widget) widget.remove();
    }

    toggleTheme(mode) {
        if (mode === 'dark' || (!mode && !document.documentElement.classList.contains('dark'))) {
            document.documentElement.classList.add('dark');
            localStorage.setItem('theme', 'dark');
            this.showToast('🌙 Dark mode enabled', 'success');
        } else {
            document.documentElement.classList.remove('dark');
            localStorage.setItem('theme', 'light');
            this.showToast('☀️ Light mode enabled', 'success');
        }
    }

    triggerExport() {
        this.showToast('📥 Downloading your kitchen data...', 'success');
        const a = document.createElement('a');
        a.href = '/api/export';
        a.download = `kitchen_mate_backup_${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
    }

    setFormValue(selector, value) {
        const input = document.querySelector(selector);
        if (input) {
            input.value = value;
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
            this.showToast(`Updated input`, 'info');
        }
    }

    // ----------------------------------------------------
    // Dedicated Interactive Cooking Mode Overlay
    // ----------------------------------------------------
    openCookingMode(data) {
        const dish = data.dish || 'Recipe';
        const step = data.step || 1;
        const total = data.total_steps || 5;
        const instruction = data.instruction || 'Follow recipe instructions';

        let overlay = document.getElementById('maya-cooking-mode-overlay');
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.id = 'maya-cooking-mode-overlay';
            overlay.className = 'fixed inset-0 z-[9999] bg-stone-950/90 backdrop-blur-xl flex flex-col justify-between p-6 text-white animate-fade-in';
            document.body.appendChild(overlay);
        }

        overlay.innerHTML = `
            <div class="flex items-center justify-between border-b border-amber-500/30 pb-4 max-w-2xl mx-auto w-full">
                <div class="flex items-center gap-3">
                    <span class="text-2xl">🍳</span>
                    <div>
                        <div class="text-xs font-bold uppercase tracking-wider text-amber-400">Cooking Mode Active</div>
                        <h2 class="text-xl font-extrabold text-white">${this.escapeHtml(dish)}</h2>
                    </div>
                </div>
                <button onclick="window.jarvisActions.closeCookingMode()" class="px-3 py-1.5 rounded-lg bg-stone-800 hover:bg-stone-700 text-stone-300 font-bold text-xs border border-stone-700">
                    ✕ Exit Mode
                </button>
            </div>

            <div class="max-w-2xl mx-auto w-full my-auto space-y-6 text-center">
                <div class="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-amber-500/20 text-amber-300 font-extrabold text-sm border border-amber-500/30">
                    <span id="maya-step-badge">Step ${Number(step)} of ${Number(total)}</span>
                </div>
                <div id="maya-step-instruction" class="text-2xl md:text-3xl font-extrabold text-stone-100 leading-snug px-4">
                    ${this.escapeHtml(instruction)}
                </div>
                <div class="flex items-center justify-center gap-3 pt-2 text-xs text-amber-200/80 font-medium">
                    <span>Say <strong>"Next"</strong>, <strong>"Previous"</strong>, <strong>"Set a 5m timer"</strong>, or <strong>"How much salt?"</strong></span>
                </div>
            </div>

            <div class="flex items-center justify-between max-w-2xl mx-auto w-full border-t border-stone-800 pt-4 gap-4">
                <button onclick="window.jarvis?.do('previous_recipe_step', {})" class="flex-1 py-3 px-4 rounded-xl bg-stone-800 hover:bg-stone-700 font-bold text-sm text-stone-300 transition-all">
                    ◀ Previous Step
                </button>
                <button onclick="window.jarvis?.do('next_recipe_step', {})" class="flex-1 py-3 px-4 rounded-xl bg-gradient-to-r from-amber-600 to-amber-500 hover:from-amber-500 hover:to-amber-400 font-extrabold text-stone-950 text-sm transition-all shadow-lg shadow-amber-500/20">
                    Next Step ▶
                </button>
            </div>
        `;
        overlay.classList.remove('hidden');
        this.showToast(`🍳 Cooking Mode: ${dish}`, 'success');
    }

    updateCookingStep(data) {
        const step = data.step || 1;
        const total = data.total_steps || 5;
        const instruction = data.instruction || '';

        const badge = document.getElementById('maya-step-badge');
        const inst = document.getElementById('maya-step-instruction');
        if (badge) badge.innerText = `Step ${step} of ${total}`;
        if (inst) inst.innerText = instruction;
        this.showToast(`Step ${step}`, 'info');
    }

    completeCookingMode(data) {
        const dish = data.dish || 'Dish';
        this.showToast(`🎉 Cooking complete for ${dish}!`, 'success');
        setTimeout(() => this.closeCookingMode(), 2500);
    }

    closeCookingMode() {
        const overlay = document.getElementById('maya-cooking-mode-overlay');
        if (overlay) overlay.remove();
        this.showToast('Exited Cooking Mode', 'info');
    }

    showToast(message, type = 'info') {
        if (typeof window.showToast === 'function') {
            window.showToast(message, type);
        } else {
            console.log(`[Toast] [${type}] ${message}`);
        }
    }

    // =========================================================
    // MAYA'S LIVE ACTIONS HUD Renderer (Right Sidebar Panel)
    // =========================================================

    renderLiveActions(actionsList, confirmationData = null) {
        const container = document.getElementById('mayaLiveActionsList');
        if (!container) return;

        if (!Array.isArray(actionsList) || actionsList.length === 0) {
            return;
        }

        let html = '';
        actionsList.forEach((act, idx) => {
            const isCompleted = act.status === 'completed';
            const iconClass = isCompleted ? 'maya-action-icon-completed' : 'maya-action-icon-pending';
            const iconGlyph = isCompleted ? '✓' : '⟳';

            html += `
                <div class="maya-action-item">
                    <div class="maya-action-icon-wrap ${iconClass}">${iconGlyph}</div>
                    <div class="min-w-0 flex-1">
                        <div class="maya-action-text-title">${this.escapeHtml(act.title)}</div>
                        <div class="maya-action-text-sub">${this.escapeHtml(act.detail || '')}</div>
                    </div>
                    <div class="maya-action-time">${act.time || '00:0' + (idx * 4 + 2)}</div>
                </div>
            `;
        });

        if (confirmationData) {
            html += this.buildConfirmationHTML(confirmationData);
        }

        container.innerHTML = html;
    }

    buildConfirmationHTML(conf) {
        const title = conf.title || 'Confirmation Needed';
        const msg = conf.message || '';
        const primBtn = conf.primary_btn || 'Yes, confirm';
        const secBtn = conf.secondary_btn || 'No, cancel';
        const action = conf.action || 'generic_confirm';

        return `
            <div id="mayaActiveConfirmationCard" class="maya-confirmation-card">
                <div class="maya-confirmation-header">
                    <span>⚠️</span>
                    <span>${this.escapeHtml(title)}</span>
                </div>
                <div class="maya-confirmation-body">
                    ${this.escapeHtml(msg)}
                </div>
                <div class="maya-confirmation-actions">
                    <button onclick="window.jarvisActions?.handleConfirmChoice('${this.escapeHtml(action)}', 'yes')" class="maya-btn-confirm-primary">
                        ${this.escapeHtml(primBtn)}
                    </button>
                    <button onclick="window.jarvisActions?.handleConfirmChoice('${this.escapeHtml(action)}', 'no')" class="maya-btn-confirm-secondary">
                        ${this.escapeHtml(secBtn)}
                    </button>
                </div>
            </div>
        `;
    }

    async handleConfirmChoice(action, choice) {
        const card = document.getElementById('mayaActiveConfirmationCard');
        if (card) {
            card.innerHTML = `<div class="text-xs text-amber-300 py-1 font-semibold italic">Processing choice: ${choice}...</div>`;
        }

        try {
            const csrfToken = window.csrfToken || document.querySelector('meta[name="csrf-token"]')?.getAttribute('content') || '';
            const res = await fetch('/api/voice/action-confirm', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-CSRFToken': csrfToken
                },
                body: JSON.stringify({ action: action, choice: choice })
            });

            if (res.ok) {
                const data = await res.json();
                this.showToast(data.message || 'Choice recorded', 'success');
                if (window.mayaVoice && data.message) {
                    window.mayaVoice.speak(data.message);
                }
                if (card) {
                    card.innerHTML = `<div class="text-xs text-emerald-400 py-1 font-bold">✓ ${this.escapeHtml(data.message)}</div>`;
                    setTimeout(() => card.remove(), 2500);
                }
            }
        } catch (e) {
            console.warn('[JarvisActions] Confirm error:', e);
            if (card) card.remove();
        }
    }

    escapeHtml(str) {
        if (!str) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

}

// Instantiate on DOMContentLoaded
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => new JarvisActionHandler());
} else {
    new JarvisActionHandler();
}

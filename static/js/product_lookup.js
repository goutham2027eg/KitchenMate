/**
 * Kitchen Mate v2 - AI Ingredient Lookup by Brand Name & Health Safety
 */

class ProductLookupManager {
  constructor() {
    this.debounceTimer = null;
    this.currentProduct = null;
    this.pendingAllergy = null;
    this.init();
  }

  init() {
    const input = document.getElementById('product-name-input');
    const suggestionsBox = document.getElementById('product-suggestions');
    const saveBtn = document.getElementById('saveProductToKitchenBtn');
    const confirmAllergyBtn = document.getElementById('confirmAddAllergyBtn');

    if (input) {
      input.addEventListener('input', (e) => {
        clearTimeout(this.debounceTimer);
        const q = e.target.value.trim();
        if (!q) {
          if (suggestionsBox) suggestionsBox.classList.add('hidden');
          return;
        }
        this.debounceTimer = setTimeout(() => this.fetchSuggestions(q), 300);
      });

      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          const q = input.value.trim();
          if (q) this.lookupProduct(q);
        }
      });
    }

    // Close suggestions on outside click
    document.addEventListener('click', (e) => {
      if (input && !input.contains(e.target) && suggestionsBox && !suggestionsBox.contains(e.target)) {
        suggestionsBox.classList.add('hidden');
      }
    });

    if (saveBtn) {
      saveBtn.addEventListener('click', () => this.saveToKitchen());
    }

    if (confirmAllergyBtn) {
      confirmAllergyBtn.addEventListener('click', () => this.executeAddAllergy());
    }
  }

  async fetchSuggestions(query) {
    const box = document.getElementById('product-suggestions');
    if (!box) return;

    try {
      const res = await fetch(`/api/products/suggest?q=${encodeURIComponent(query)}`);
      if (!res.ok) return;
      const data = await res.json();
      const local = data.local || [];
      const ai = data.ai || [];

      if (local.length === 0 && ai.length === 0) {
        box.innerHTML = `
          <div class="px-4 py-3 text-xs text-stone-400">
            Press Enter to look up "<strong>${this.escapeHtml(query)}</strong>" with Gemini AI
          </div>
        `;
        box.classList.remove('hidden');
        return;
      }

      let html = '';

      if (local.length > 0) {
        html += `<div class="px-3 py-1.5 text-[10px] font-extrabold uppercase tracking-wider text-stone-400 bg-stone-100/60 dark:bg-stone-800/60">Verified Products</div>`;
        local.forEach(p => {
          const allergens = p.common_allergens && p.common_allergens.length > 0 ? `• <span class="text-rose-500">${this.escapeHtml(p.common_allergens.join(', '))}</span>` : '';
          html += `
            <div class="product-suggest-item px-4 py-2.5 hover:bg-amber-50 dark:hover:bg-amber-950/40 cursor-pointer flex items-center justify-between border-b border-[var(--border)] last:border-0" data-name="${this.escapeHtml(p.product_name)}">
              <div>
                <div class="font-bold text-xs text-stone-800 dark:text-stone-100">${this.escapeHtml(p.product_name)}</div>
                <div class="text-[11px] text-stone-500">${this.escapeHtml(p.brand)} • ${this.escapeHtml(p.category)} ${allergens}</div>
              </div>
              <span class="text-xs text-amber-600">⚡</span>
            </div>
          `;
        });
      }

      if (ai.length > 0) {
        html += `<div class="px-3 py-1.5 text-[10px] font-extrabold uppercase tracking-wider text-amber-500 bg-amber-50/50 dark:bg-amber-950/20">AI Generated Matches</div>`;
        ai.forEach(name => {
          html += `
            <div class="product-suggest-item px-4 py-2.5 hover:bg-amber-50 dark:hover:bg-amber-950/40 cursor-pointer flex items-center justify-between border-b border-[var(--border)] last:border-0" data-name="${this.escapeHtml(name)}">
              <div class="font-semibold text-xs text-stone-700 dark:text-stone-300">
                <span class="text-amber-500 font-bold">AI:</span> ${this.escapeHtml(name)}
              </div>
              <span class="text-xs text-stone-400">✨</span>
            </div>
          `;
        });
      }

      box.innerHTML = html;
      box.classList.remove('hidden');

      box.querySelectorAll('.product-suggest-item').forEach(item => {
        item.addEventListener('click', () => {
          const name = item.getAttribute('data-name');
          const input = document.getElementById('product-name-input');
          if (input) input.value = name;
          box.classList.add('hidden');
          this.lookupProduct(name);
        });
      });
    } catch (e) {
      console.error('[ProductLookup] Suggest error:', e);
    }
  }

  async lookupProduct(productName) {
    const spinner = document.getElementById('product-lookup-spinner');
    const resultsPanel = document.getElementById('product-results');
    const suggestionsBox = document.getElementById('product-suggestions');
    if (suggestionsBox) suggestionsBox.classList.add('hidden');

    if (spinner) spinner.classList.remove('hidden');
    if (resultsPanel) resultsPanel.classList.add('hidden');

    try {
      const res = await fetch('/api/products/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ product_name: productName })
      });

      if (!res.ok) {
        if (window.showToast) window.showToast('Could not fetch ingredients for this product', 'warning');
        return;
      }

      const data = await res.json();
      this.currentProduct = data;
      this.renderResults(data);
    } catch (e) {
      console.error('[ProductLookup] Lookup error:', e);
      if (window.showToast) window.showToast('Network error during product lookup', 'danger');
    } finally {
      if (spinner) spinner.classList.add('hidden');
    }
  }

  renderResults(data) {
    const resultsPanel = document.getElementById('product-results');
    if (!resultsPanel) return;

    // 1. Title, Source & Confidence
    const titleEl = document.getElementById('resProductName');
    const sourceEl = document.getElementById('resProductSource');
    if (titleEl) titleEl.textContent = data.product_name || 'Product';
    if (sourceEl) sourceEl.textContent = `Source: ${data.source || 'Verified Catalog'} • Confidence: ${(data.confidence || 'high').toUpperCase()}`;

    // Price intelligence hint lookup
    try {
      fetch(`/api/price-intelligence/benchmark/${encodeURIComponent(data.product_name || '')}`)
        .then(r => r.json())
        .then(bench => {
          const priceInput = document.getElementById('resPriceInput');
          if (priceInput && bench && bench.price > 0) {
            priceInput.placeholder = `₹${bench.price} (${bench.price_type === 'verified_history' ? 'last paid' : 'est'})`;
          }
        }).catch(() => {});
    } catch(e) {}

    // 2. Health & Allergy Alerts
    const alertBox = document.getElementById('resHealthAlertsBox');
    const health = data.health_check || {};
    const allergyAlerts = health.allergy_alerts || [];
    const conditionAlerts = health.condition_alerts || [];
    const dietAlerts = health.diet_alerts || [];

    let alertHtml = '';

    if (allergyAlerts.length > 0) {
      alertHtml += `
        <div class="alert-allergy flex items-start gap-3">
          <span class="text-xl">🚨</span>
          <div>
            <div class="font-extrabold text-xs uppercase tracking-wider">Allergy Warning</div>
            <div class="text-xs font-semibold mt-0.5">
              Contains registered allergen: <strong>${allergyAlerts.map(a => `${this.escapeHtml(a.ingredient)} (${this.escapeHtml(a.matches)})`).join(', ')}</strong>
            </div>
          </div>
        </div>
      `;
    }

    if (conditionAlerts.length > 0) {
      alertHtml += `
        <div class="alert-health flex items-start gap-3 mt-2">
          <span class="text-xl">⚠️</span>
          <div>
            <div class="font-extrabold text-xs uppercase tracking-wider">Health Condition Alert</div>
            <div class="text-xs font-semibold mt-0.5">
              ${conditionAlerts.map(c => this.escapeHtml(c.reason)).join('<br>')}
            </div>
          </div>
        </div>
      `;
    }

    if (dietAlerts.length > 0) {
      alertHtml += `
        <div class="alert-diet flex items-start gap-3 mt-2">
          <span class="text-xl">🟠</span>
          <div>
            <div class="font-extrabold text-xs uppercase tracking-wider">Dietary Conflict</div>
            <div class="text-xs font-semibold mt-0.5">
              ${dietAlerts.map(d => this.escapeHtml(d.reason)).join('<br>')}
            </div>
          </div>
        </div>
      `;
    }

    if (alertBox) {
      alertBox.innerHTML = alertHtml;
      alertBox.classList.toggle('hidden', alertHtml === '');
    }

    // 3. Nutrition Grid
    const nutrition = data.nutrition || {};
    const sugar = parseFloat(nutrition.sugar || 0);
    const protein = parseFloat(nutrition.protein || 0);
    const fat = parseFloat(nutrition.fat || 0);
    const sodium = parseFloat(nutrition.sodium || 0);

    const sugarBadge = sugar > 20 ? '🔴 HIGH' : (sugar > 8 ? '🟡 MOD' : '🟢 LOW');
    const proteinBadge = protein >= 10 ? '🟢 HIGH' : (protein >= 4 ? '🟡 MOD' : '⚪ LOW');
    const fatBadge = fat > 15 ? '🔴 HIGH' : (fat > 5 ? '🟡 MOD' : '🟢 LOW');
    const sodiumBadge = sodium > 500 ? '🔴 HIGH' : (sodium > 200 ? '🟡 MOD' : '🟢 LOW');

    const nutEl = document.getElementById('resNutritionGrid');
    if (nutEl) {
      nutEl.innerHTML = `
        <div class="p-2.5 rounded-xl bg-stone-50 dark:bg-stone-800/60 border border-[var(--border)] text-center">
          <div class="text-[10px] font-bold text-stone-500 uppercase">Sugar</div>
          <div class="text-sm font-extrabold text-stone-900 dark:text-white mt-0.5">${sugar}g</div>
          <div class="text-[10px] font-bold mt-0.5">${sugarBadge}</div>
        </div>
        <div class="p-2.5 rounded-xl bg-stone-50 dark:bg-stone-800/60 border border-[var(--border)] text-center">
          <div class="text-[10px] font-bold text-stone-500 uppercase">Protein</div>
          <div class="text-sm font-extrabold text-stone-900 dark:text-white mt-0.5">${protein}g</div>
          <div class="text-[10px] font-bold mt-0.5">${proteinBadge}</div>
        </div>
        <div class="p-2.5 rounded-xl bg-stone-50 dark:bg-stone-800/60 border border-[var(--border)] text-center">
          <div class="text-[10px] font-bold text-stone-500 uppercase">Fat</div>
          <div class="text-sm font-extrabold text-stone-900 dark:text-white mt-0.5">${fat}g</div>
          <div class="text-[10px] font-bold mt-0.5">${fatBadge}</div>
        </div>
        <div class="p-2.5 rounded-xl bg-stone-50 dark:bg-stone-800/60 border border-[var(--border)] text-center">
          <div class="text-[10px] font-bold text-stone-500 uppercase">Sodium</div>
          <div class="text-sm font-extrabold text-stone-900 dark:text-white mt-0.5">${sodium}mg</div>
          <div class="text-[10px] font-bold mt-0.5">${sodiumBadge}</div>
        </div>
      `;
    }

    // 4. 'Who Can Eat This?' Verdict Panel
    this.renderVerdict(data.verdict, data.user_match);

    // 5. 4-Bucket Ingredient Classification Chips
    const classified = data.classification || {};
    const totalIngredients = (data.ingredients || []).length;
    const ingTitleEl = document.getElementById('resIngredientsTitle');
    if (ingTitleEl) ingTitleEl.textContent = `🧪 INGREDIENTS (${totalIngredients})`;

    const buckets = [
      { key: 'natural', label: '✅ Natural / Whole Food', class: 'badge-natural' },
      { key: 'safe', label: '🟢 Regulated Safe Additive', class: 'badge-safe' },
      { key: 'caution', label: '⚠️ Consume in Caution / Sweeteners', class: 'badge-caution' },
      { key: 'avoid', label: '🚫 Synthetic / High Risk', class: 'badge-avoid' }
    ];

    const bucketsContainer = document.getElementById('resIngredientBuckets');
    if (bucketsContainer) {
      let bHtml = '';
      buckets.forEach(b => {
        const items = classified[b.key] || [];
        if (items.length > 0) {
          bHtml += `
            <div class="space-y-1.5">
              <div class="text-[11px] font-bold text-stone-600 dark:text-stone-400">${b.label} (${items.length})</div>
              <div class="flex flex-wrap gap-1.5">
                ${items.map(item => `
                  <button type="button" class="ingredient-chip ${b.class}" data-raw="${this.escapeHtml(item.raw)}" data-canonical="${this.escapeHtml(item.canonical || '')}" title="${this.escapeHtml(item.reason || '')} • Click to add to allergies">
                    <span>${this.escapeHtml(item.raw)}</span>
                    <span class="text-[9px] opacity-60">➕</span>
                  </button>
                `).join('')}
              </div>
            </div>
          `;
        }
      });
      bucketsContainer.innerHTML = bHtml;

      // Attach click listeners to ingredient chips for one-tap allergy modal
      bucketsContainer.querySelectorAll('.ingredient-chip').forEach(chip => {
        chip.addEventListener('click', () => {
          const raw = chip.getAttribute('data-raw');
          const canonical = chip.getAttribute('data-canonical');
          this.promptAddAllergy(raw, canonical);
        });
      });
    }

    // Set default expiry date (7 days ahead if blank)
    const expiryInput = document.getElementById('resExpiryDate');
    if (expiryInput && !expiryInput.value) {
      const d = new Date();
      d.setDate(d.getDate() + 7);
      expiryInput.value = d.toISOString().split('T')[0];
    }

    resultsPanel.classList.remove('hidden');
  }

  renderVerdict(verdict, userMatch) {
    verdict = verdict || {};
    userMatch = userMatch || {};
    const safeFor = verdict.safe_for || [];
    const limitFor = verdict.limit_for || [];
    const avoidFor = verdict.avoid_for || [];
    const matchedGroups = userMatch.matched_groups || [];

    // Top banner for user match
    const bannerEl = document.getElementById('resVerdictUserBanner');
    if (bannerEl) {
      if (userMatch.banner) {
        bannerEl.textContent = userMatch.banner;
        bannerEl.className = userMatch.user_in_avoid ? 'verdict-banner-avoid mb-2.5' : 'verdict-banner-limit mb-2.5';
        bannerEl.classList.remove('hidden');
      } else {
        bannerEl.classList.add('hidden');
        bannerEl.textContent = '';
      }
    }

    const renderBucketRows = (items, isAvoid, isLimit) => {
      return items.map(item => {
        const isMatched = matchedGroups.includes(item.group_key);
        let matchClass = '';
        let matchBadge = '';
        if (isMatched && isAvoid) {
          matchClass = 'user-match';
          matchBadge = `<span class="px-2 py-0.5 rounded-full text-[10px] bg-rose-600 text-white font-extrabold ml-1.5 animate-pulse">Your Profile Alert</span>`;
        } else if (isMatched && isLimit) {
          matchClass = 'user-match-limit';
          matchBadge = `<span class="px-2 py-0.5 rounded-full text-[10px] bg-amber-600 text-white font-extrabold ml-1.5">Your Profile Limit</span>`;
        }
        return `
          <div class="verdict-row ${matchClass}">
            <div class="flex items-center gap-1.5 font-bold text-stone-800 dark:text-stone-100">
              <span>${item.emoji || '•'}</span>
              <span>${this.escapeHtml(item.group)}</span>
              ${matchBadge}
            </div>
            <div class="text-[11px] text-stone-600 dark:text-stone-300 font-medium">${this.escapeHtml(item.reason || '')}</div>
          </div>
        `;
      }).join('');
    };

    // Safe Container
    const safeCont = document.getElementById('resVerdictSafeContainer');
    const safeList = document.getElementById('resVerdictSafe');
    const safeCount = document.getElementById('resVerdictSafeCount');
    if (safeCont && safeList) {
      if (safeFor.length > 0) {
        safeList.innerHTML = renderBucketRows(safeFor, false, false);
        if (safeCount) safeCount.textContent = safeFor.length;
        safeCont.classList.remove('hidden');
      } else {
        safeCont.classList.add('hidden');
      }
    }

    // Limit Container
    const limitCont = document.getElementById('resVerdictLimitContainer');
    const limitList = document.getElementById('resVerdictLimit');
    const limitCount = document.getElementById('resVerdictLimitCount');
    if (limitCont && limitList) {
      if (limitFor.length > 0) {
        limitList.innerHTML = renderBucketRows(limitFor, false, true);
        if (limitCount) limitCount.textContent = limitFor.length;
        limitCont.classList.remove('hidden');
      } else {
        limitCont.classList.add('hidden');
      }
    }

    // Avoid Container
    const avoidCont = document.getElementById('resVerdictAvoidContainer');
    const avoidList = document.getElementById('resVerdictAvoid');
    const avoidCount = document.getElementById('resVerdictAvoidCount');
    if (avoidCont && avoidList) {
      if (avoidFor.length > 0) {
        avoidList.innerHTML = renderBucketRows(avoidFor, true, false);
        if (avoidCount) avoidCount.textContent = avoidFor.length;
        avoidCont.classList.remove('hidden');
      } else {
        avoidCont.classList.add('hidden');
      }
    }

    // Update Profile Summary Line
    this.updateProfileSummaryLine();
  }

  async updateProfileSummaryLine() {
    const summaryEl = document.getElementById('resVerdictProfileSummary');
    if (!summaryEl) return;
    try {
      const res = await fetch('/api/health-profile');
      if (res.ok) {
        const p = await res.json();
        const allergiesText = (p.allergies && p.allergies.length > 0) ? p.allergies.join(', ') : 'none';
        const conditionsText = (p.conditions && p.conditions.length > 0) ? p.conditions.join(', ') : 'none';
        const dietText = p.diet || 'non-veg';
        summaryEl.textContent = `👤 YOUR PROFILE: Allergies=[${allergiesText}] Conditions=[${conditionsText}] Diet=${dietText}`;
      }
    } catch (e) {
      console.error('[ProductLookup] Failed to fetch health profile summary:', e);
    }
  }

  promptAddAllergy(raw, canonical) {
    this.pendingAllergy = { raw, canonical };
    const modal = document.getElementById('addAllergyConfirmModal');
    const msgEl = document.getElementById('allergyModalTargetText');
    if (msgEl) {
      msgEl.innerHTML = `Add <strong>${this.escapeHtml(raw)}</strong> ${canonical ? `(canonical: <strong>${this.escapeHtml(canonical)}</strong>)` : ''} to your personal allergen safety profile?`;
    }
    if (modal) modal.classList.remove('hidden');
  }

  async executeAddAllergy() {
    if (!this.pendingAllergy) return;
    const modal = document.getElementById('addAllergyConfirmModal');
    if (modal) modal.classList.add('hidden');

    try {
      const res = await fetch('/api/health-profile/allergy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.pendingAllergy)
      });
      if (res.ok) {
        if (window.showToast) window.showToast(`Added ${this.pendingAllergy.canonical || this.pendingAllergy.raw} to your allergies!`, 'success');
        // Re-run lookup to update alerts
        if (this.currentProduct && this.currentProduct.product_name) {
          this.lookupProduct(this.currentProduct.product_name);
        }
      }
    } catch (e) {
      console.error('[ProductLookup] Add allergy error:', e);
    } finally {
      this.pendingAllergy = null;
    }
  }

  async saveToKitchen() {
    if (!this.currentProduct) return;

    const name = this.currentProduct.product_name;
    const category = document.getElementById('resCategorySelect')?.value || 'Pantry';
    const qty = parseFloat(document.getElementById('resQuantityInput')?.value || 1.0);
    const unit = document.getElementById('resUnitSelect')?.value || 'pcs';
    const expiryDate = document.getElementById('resExpiryDate')?.value || null;
    const priceVal = parseFloat(document.getElementById('resPriceInput')?.value || 0.0);
    const purchaseDate = document.getElementById('resPurchaseDate')?.value || null;
    const storeName = document.getElementById('resStoreName')?.value?.trim() || null;

    try {
      const res = await fetch('/api/products/save', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': window.csrfToken || ''
        },
        body: JSON.stringify({
          product_name: name,
          category: category,
          quantity: qty,
          unit: unit,
          expiry_date: expiryDate,
          cost: isNaN(priceVal) ? 0.0 : priceVal,
          purchase_date: purchaseDate,
          store_name: storeName
        })
      });

      if (res.ok) {
        if (window.showToast) window.showToast(`Saved ${name} to your kitchen pantry!`, 'success');
        if (window.closeModal) window.closeModal('addFoodModal');
        // Reset price fields
        const pInp = document.getElementById('resPriceInput');
        if (pInp) pInp.value = '';
        const sInp = document.getElementById('resStoreName');
        if (sInp) sInp.value = '';
        if (typeof window.loadInventory === 'function') window.loadInventory();
        if (typeof window.updateStats === 'function') window.updateStats();
      } else {
        if (window.showToast) window.showToast('Could not save product', 'warning');
      }
    } catch (e) {
      console.error('[ProductLookup] Save error:', e);
      if (window.showToast) window.showToast('Error saving product to pantry', 'danger');
    }
  }

  escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }
}

// Global singleton
window.productLookupManager = new ProductLookupManager();
document.addEventListener('km:pageloaded', () => {
  if (document.getElementById('product-name-input')) {
    window.productLookupManager?.init();
  }
});

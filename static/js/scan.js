/**
 * Kitchen Mate v2 - Complete Scanning & Receipt OCR Engine
 * Handles:
 * 1. Physical Food Package Photo OCR (/api/scan/package)
 * 2. Supermarket Receipt / Bill OCR & Bulk Confirm (/api/scan/bill & /api/scan/bill/confirm)
 * 3. Physical Label Ingredient Analysis (/api/scan/analyze-ingredients)
 * 4. Scan History & Inaccuracy Reporting (/api/scan/history & /api/scan/report-wrong-data)
 */

class ScanManager {
  constructor() {
    this.receiptItems = [];
    this.init();
  }

  init() {
    // Package file inputs
    const pkgInput = document.getElementById('pkgImageInput');
    const pkgDrop = document.getElementById('pkgUploadDropzone');
    if (pkgInput) {
      pkgInput.addEventListener('change', (e) => {
        if (e.target.files && e.target.files[0]) {
          this.processPackageFile(e.target.files[0]);
        }
      });
    }
    if (pkgDrop && pkgInput) {
      pkgDrop.addEventListener('click', () => pkgInput.click());
      pkgDrop.addEventListener('dragover', (e) => { e.preventDefault(); pkgDrop.classList.add('border-emerald-500'); });
      pkgDrop.addEventListener('dragleave', () => pkgDrop.classList.remove('border-emerald-500'));
      pkgDrop.addEventListener('drop', (e) => {
        e.preventDefault();
        pkgDrop.classList.remove('border-emerald-500');
        if (e.dataTransfer.files && e.dataTransfer.files[0]) {
          this.processPackageFile(e.dataTransfer.files[0]);
        }
      });
    }

    // Receipt file inputs
    const rctInput = document.getElementById('rctImageInput');
    const rctDrop = document.getElementById('rctUploadDropzone');
    if (rctInput) {
      rctInput.addEventListener('change', (e) => {
        if (e.target.files && e.target.files[0]) {
          this.processReceiptFile(e.target.files[0]);
        }
      });
    }
    if (rctDrop && rctInput) {
      rctDrop.addEventListener('click', () => rctInput.click());
      rctDrop.addEventListener('dragover', (e) => { e.preventDefault(); rctDrop.classList.add('border-emerald-500'); });
      rctDrop.addEventListener('dragleave', () => rctDrop.classList.remove('border-emerald-500'));
      rctDrop.addEventListener('drop', (e) => {
        e.preventDefault();
        rctDrop.classList.remove('border-emerald-500');
        if (e.dataTransfer.files && e.dataTransfer.files[0]) {
          this.processReceiptFile(e.dataTransfer.files[0]);
        }
      });
    }

    // Save package confirmed button
    const savePkgBtn = document.getElementById('savePkgToKitchenBtn');
    if (savePkgBtn) {
      savePkgBtn.addEventListener('click', () => this.savePackageToKitchen());
    }

    // Confirm receipt items button
    const confirmReceiptBtn = document.getElementById('confirmReceiptBtn');
    if (confirmReceiptBtn) {
      confirmReceiptBtn.addEventListener('click', () => this.confirmReceiptItems());
    }

    // Report wrong data button
    const reportSubmitBtn = document.getElementById('submitWrongDataReportBtn');
    if (reportSubmitBtn) {
      reportSubmitBtn.addEventListener('click', () => this.submitWrongDataReport());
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

  fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = (err) => reject(err);
      reader.readAsDataURL(file);
    });
  }

  async processPackageFile(file) {
    if (!file.type.startsWith('image/')) {
      if (window.showToast) window.showToast('Please select a valid image file (JPEG, PNG, WEBP).', 'warning');
      return;
    }

    const spinner = document.getElementById('pkgScanSpinner');
    const preview = document.getElementById('pkgScanPreview');
    const results = document.getElementById('pkgScanResults');

    if (spinner) spinner.classList.remove('hidden');
    if (results) results.classList.add('hidden');

    try {
      const b64 = await this.fileToBase64(file);
      if (preview) {
        preview.src = b64;
        preview.classList.remove('hidden');
      }

      const csrfToken = document.querySelector('meta[name="csrf-token"]')?.getAttribute('content') || '';
      const res = await fetch('/api/scan/package', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': csrfToken
        },
        body: JSON.stringify({ image: b64 })
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to analyze package photo');
      }

      const data = await res.json();
      this.renderPackageResult(data);
    } catch (e) {
      console.error('[ScanManager] Package scan error:', e);
      if (window.showToast) window.showToast(e.message || 'Error scanning package photo', 'danger');
    } finally {
      if (spinner) spinner.classList.add('hidden');
    }
  }

  renderPackageResult(data) {
    const results = document.getElementById('pkgScanResults');
    if (!results) return;

    // Pre-fill editable verification fields
    const nameInput = document.getElementById('pkgNameInput');
    const catSelect = document.getElementById('pkgCategorySelect');
    const expInput = document.getElementById('pkgExpiryInput');
    const dateTypeSelect = document.getElementById('pkgDateTypeSelect');
    const batchInput = document.getElementById('pkgBatchInput');
    const statusMsg = document.getElementById('pkgStatusMessage');
    const confidenceBadge = document.getElementById('pkgConfidenceBadge');

    if (nameInput) nameInput.value = data.product_name && data.product_name !== 'Food Package' ? data.product_name : '';
    if (catSelect && data.category) catSelect.value = data.category;
    if (expInput) expInput.value = data.expiry_date || '';
    if (dateTypeSelect && data.date_type) dateTypeSelect.value = data.date_type;
    if (batchInput) batchInput.value = data.batch_no || '';

    if (confidenceBadge) {
      const conf = (data.confidence || 'low').toLowerCase();
      confidenceBadge.textContent = `${conf.toUpperCase()} CONFIDENCE`;
      confidenceBadge.className = `px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase border ${
        conf === 'high' ? 'bg-emerald-950 text-emerald-300 border-emerald-500/30' :
        conf === 'medium' ? 'bg-amber-950 text-amber-300 border-amber-500/30' :
        'bg-stone-800 text-stone-300 border-stone-600'
      }`;
    }

    if (statusMsg) {
      if (data.expiry_date) {
        statusMsg.innerHTML = `<span class="text-emerald-400 font-bold">Detected Expiry: ${this.escapeHtml(data.expiry_date)}</span> (${this.escapeHtml(data.date_type || 'expiry')})`;
      } else {
        statusMsg.innerHTML = `<span class="text-amber-400 font-bold">No printed expiry detected.</span> Please verify and enter manually from physical package.`;
      }
    }

    // If ingredients text was detected on package, trigger safety analysis
    if (data.ingredients_text) {
      this.analyzeScannedIngredients(data.product_name, data.ingredients_text);
    } else {
      const ingBox = document.getElementById('pkgIngredientsAnalysisBox');
      if (ingBox) ingBox.classList.add('hidden');
    }

    results.classList.remove('hidden');
  }

  async analyzeScannedIngredients(productName, ingredientsText) {
    const ingBox = document.getElementById('pkgIngredientsAnalysisBox');
    if (!ingBox) return;

    try {
      const csrfToken = document.querySelector('meta[name="csrf-token"]')?.getAttribute('content') || '';
      const res = await fetch('/api/scan/analyze-ingredients', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': csrfToken
        },
        body: JSON.stringify({
          product_name: productName || 'Packaged Product',
          ingredients_text: ingredientsText
        })
      });

      if (!res.ok) return;
      const analysis = await res.json();

      let alertsHtml = '';
      const health = analysis.health_check || {};
      const allergies = health.allergy_alerts || [];
      const conditions = health.condition_alerts || [];

      if (allergies.length > 0) {
        alertsHtml += `<div class="p-2.5 rounded-xl bg-rose-950/60 border border-rose-500/40 text-rose-200 text-xs font-semibold">
          Allergen Detected: ${allergies.map(a => this.escapeHtml(a.matches)).join(', ')}
        </div>`;
      }

      if (conditions.length > 0) {
        alertsHtml += `<div class="p-2.5 rounded-xl bg-amber-950/60 border border-amber-500/40 text-amber-200 text-xs font-semibold">
          Health Condition Notice: ${conditions.map(c => this.escapeHtml(c.ingredient)).join(', ')}
        </div>`;
      }

      ingBox.innerHTML = `
        <div class="text-[11px] font-bold text-[var(--km-text-muted)] uppercase mb-1">Physical Package Ingredients</div>
        <div class="text-xs text-[var(--km-text)] p-2.5 rounded-xl bg-[var(--km-surface-2)] border border-[var(--km-border)] max-h-24 overflow-y-auto mb-2 font-mono text-[11px]">
          ${this.escapeHtml(ingredientsText)}
        </div>
        ${alertsHtml}
      `;
      ingBox.classList.remove('hidden');
    } catch (e) {
      console.warn('[ScanManager] Ingredient analysis notice:', e);
    }
  }

  async savePackageToKitchen() {
    const name = document.getElementById('pkgNameInput')?.value.trim();
    if (!name) {
      if (window.showToast) window.showToast('Please enter a product name.', 'warning');
      return;
    }

    const category = document.getElementById('pkgCategorySelect')?.value || 'General';
    const quantity = parseFloat(document.getElementById('pkgQuantityInput')?.value || '1.0');
    const unit = document.getElementById('pkgUnitSelect')?.value || 'pcs';
    const expiry_date = document.getElementById('pkgExpiryInput')?.value || null;
    const date_type = document.getElementById('pkgDateTypeSelect')?.value || (expiry_date ? 'expiry' : 'unknown');
    const cost = parseFloat(document.getElementById('pkgCostInput')?.value || '0.0');
    const store_name = document.getElementById('pkgStoreInput')?.value.trim() || null;
    const purchase_date = document.getElementById('pkgPurchaseDateInput')?.value || null;

    try {
      const csrfToken = document.querySelector('meta[name="csrf-token"]')?.getAttribute('content') || '';
      const res = await fetch('/api/inventory', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': csrfToken
        },
        body: JSON.stringify({
          name, category, quantity, unit, expiry_date, date_type,
          expiry_confidence: expiry_date ? 'high' : 'manual',
          expiry_source: 'package_scan',
          cost, store_name, purchase_date
        })
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to save item to pantry');
      }

      const item = await res.json();
      if (window.showToast) window.showToast(`Saved "${name}" to My Kitchen!`, 'success');
      if (window.closeModal) window.closeModal('addFoodModal');

      // Refresh inventory list if on kitchen page
      if (window.app && typeof window.app.loadInventory === 'function') {
        window.app.loadInventory();
      }
    } catch (e) {
      console.error('[ScanManager] Save error:', e);
      if (window.showToast) window.showToast(e.message || 'Error saving item to pantry', 'danger');
    }
  }

  async processReceiptFile(file) {
    if (!file.type.startsWith('image/')) {
      if (window.showToast) window.showToast('Please select a valid image of your receipt.', 'warning');
      return;
    }

    const spinner = document.getElementById('rctScanSpinner');
    const results = document.getElementById('rctScanResults');

    if (spinner) spinner.classList.remove('hidden');
    if (results) results.classList.add('hidden');

    try {
      const b64 = await this.fileToBase64(file);
      const csrfToken = document.querySelector('meta[name="csrf-token"]')?.getAttribute('content') || '';
      const res = await fetch('/api/scan/bill', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': csrfToken
        },
        body: JSON.stringify({ image: b64 })
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to scan grocery receipt');
      }

      const data = await res.json();
      this.receiptItems = data.items || [];
      this.renderReceiptReview(this.receiptItems);
    } catch (e) {
      console.error('[ScanManager] Receipt scan error:', e);
      if (window.showToast) window.showToast(e.message || 'Error scanning receipt image', 'danger');
    } finally {
      if (spinner) spinner.classList.add('hidden');
    }
  }

  renderReceiptReview(items) {
    const results = document.getElementById('rctScanResults');
    const tableBody = document.getElementById('rctItemsTableBody');
    const countBadge = document.getElementById('rctItemCountBadge');
    if (!results || !tableBody) return;

    if (countBadge) countBadge.textContent = `${items.length} Items Detected`;

    if (items.length === 0) {
      tableBody.innerHTML = `
        <tr>
          <td colspan="5" class="py-6 text-center text-xs text-[var(--km-text-muted)]">
            No grocery items detected on this receipt. Try another clear photo or add items manually.
          </td>
        </tr>
      `;
      results.classList.remove('hidden');
      return;
    }

    let html = '';
    items.forEach((it, idx) => {
      html += `
        <tr class="border-b border-[var(--km-border-light)] text-xs" data-idx="${idx}">
          <td class="py-2.5 pr-2">
            <input type="text" value="${this.escapeHtml(it.name || '')}" class="rct-item-name w-full px-2 py-1.5 rounded-lg bg-[var(--km-surface-2)] border border-[var(--km-border)] text-xs text-[var(--km-text)] font-semibold">
          </td>
          <td class="py-2.5 pr-2 w-28">
            <select class="rct-item-cat w-full px-2 py-1.5 rounded-lg bg-[var(--km-surface-2)] border border-[var(--km-border)] text-xs text-[var(--km-text)]">
              ${['Produce', 'Vegetables', 'Fruits', 'Dairy', 'Bakery', 'Pantry', 'Spices', 'Snacks', 'Beverages', 'Frozen', 'Meat & Eggs', 'General'].map(c => 
                `<option value="${c}" ${c === (it.category || 'General') ? 'selected' : ''}>${c}</option>`
              ).join('')}
            </select>
          </td>
          <td class="py-2.5 pr-2 w-20">
            <input type="number" step="0.5" min="0.1" value="${Number(it.quantity || 1.0)}" class="rct-item-qty w-full px-2 py-1.5 rounded-lg bg-[var(--km-surface-2)] border border-[var(--km-border)] text-xs text-center text-[var(--km-text)]">
          </td>
          <td class="py-2.5 pr-2 w-24">
            <input type="number" step="0.5" min="0" value="${Number(it.price || 0.0)}" class="rct-item-price w-full px-2 py-1.5 rounded-lg bg-[var(--km-surface-2)] border border-[var(--km-border)] text-xs text-right font-bold text-lime-400">
          </td>
          <td class="py-2.5 text-center w-10">
            <button type="button" onclick="window.scanManager.removeReceiptRow(${idx})" class="text-rose-400 hover:text-rose-300 font-bold text-sm" title="Remove">&times;</button>
          </td>
        </tr>
      `;
    });

    tableBody.innerHTML = html;
    results.classList.remove('hidden');
  }

  removeReceiptRow(idx) {
    if (this.receiptItems && this.receiptItems[idx]) {
      this.receiptItems.splice(idx, 1);
      this.renderReceiptReview(this.receiptItems);
    }
  }

  async confirmReceiptItems() {
    const tableBody = document.getElementById('rctItemsTableBody');
    if (!tableBody) return;

    const rows = tableBody.querySelectorAll('tr[data-idx]');
    const confirmedItems = [];

    rows.forEach(row => {
      const name = row.querySelector('.rct-item-name')?.value.trim();
      const category = row.querySelector('.rct-item-cat')?.value || 'General';
      const quantity = parseFloat(row.querySelector('.rct-item-qty')?.value || '1.0');
      const price = parseFloat(row.querySelector('.rct-item-price')?.value || '0.0');

      if (name) {
        confirmedItems.push({
          name, category, quantity, unit: 'pcs', price,
          expiry_date: null,
          date_type: 'unknown'
        });
      }
    });

    if (confirmedItems.length === 0) {
      if (window.showToast) window.showToast('No valid items to add from this receipt.', 'warning');
      return;
    }

    const store_name = document.getElementById('rctStoreNameInput')?.value.trim() || null;
    const purchase_date = document.getElementById('rctPurchaseDateInput')?.value || null;

    try {
      const csrfToken = document.querySelector('meta[name="csrf-token"]')?.getAttribute('content') || '';
      const res = await fetch('/api/scan/bill/confirm', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': csrfToken
        },
        body: JSON.stringify({
          items: confirmedItems,
          store_name,
          purchase_date
        })
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to confirm receipt items');
      }

      const data = await res.json();
      if (window.showToast) window.showToast(`Added ${data.added_count || confirmedItems.length} items to My Kitchen with purchase prices recorded!`, 'success');
      if (window.closeModal) window.closeModal('addFoodModal');

      if (window.app && typeof window.app.loadInventory === 'function') {
        window.app.loadInventory();
      }
    } catch (e) {
      console.error('[ScanManager] Receipt confirm error:', e);
      if (window.showToast) window.showToast(e.message || 'Error confirming receipt items', 'danger');
    }
  }

  async loadScanHistory() {
    const listEl = document.getElementById('scanHistoryList');
    if (!listEl) return;

    listEl.innerHTML = `
      <div class="py-6 text-center text-xs text-[var(--km-text-muted)] animate-pulse">
        Loading scan history...
      </div>
    `;

    try {
      const res = await fetch('/api/scan/history');
      if (!res.ok) return;
      const history = await res.json();

      if (!history || history.length === 0) {
        listEl.innerHTML = `
          <div class="py-8 text-center text-xs text-[var(--km-text-muted)]">
            No past scans registered yet. Scan a package photo or receipt to view historical records here.
          </div>
        `;
        return;
      }

      let html = '';
      history.forEach(item => {
        const score = item.health_score !== null ? `${item.health_score}/10` : 'N/A';
        html += `
          <div class="p-3 rounded-2xl bg-[var(--km-surface-2)] border border-[var(--km-border)] flex items-center justify-between gap-3 text-xs">
            <div>
              <div class="font-extrabold text-[var(--km-text)]">${this.escapeHtml(item.product_name || 'Scanned Item')}</div>
              <div class="text-[11px] text-[var(--km-text-muted)] mt-0.5">${this.escapeHtml(item.brand || 'Generic')} • Scanned ${this.escapeHtml(item.scanned_at || '')}</div>
            </div>
            <div class="text-right">
              <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-950 text-emerald-300 border border-emerald-500/30">
                Score: ${this.escapeHtml(score)}
              </span>
              <div class="text-[10px] text-[var(--km-text-muted)] mt-1">${this.escapeHtml(item.verdict || 'Recorded')}</div>
            </div>
          </div>
        `;
      });
      listEl.innerHTML = html;
    } catch (e) {
      console.error('[ScanManager] History error:', e);
      listEl.innerHTML = `<div class="py-4 text-center text-xs text-rose-400">Failed to load history</div>`;
    }
  }

  async submitWrongDataReport() {
    const barcode = document.getElementById('reportBarcode')?.value.trim() || '';
    const product_name = document.getElementById('reportProductName')?.value.trim() || '';
    const correction = document.getElementById('reportCorrection')?.value.trim() || '';

    if (!product_name && !barcode) {
      if (window.showToast) window.showToast('Please provide a product name or barcode.', 'warning');
      return;
    }

    try {
      const csrfToken = document.querySelector('meta[name="csrf-token"]')?.getAttribute('content') || '';
      const res = await fetch('/api/scan/report-wrong-data', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': csrfToken
        },
        body: JSON.stringify({ barcode, product_name, correction })
      });

      if (!res.ok) throw new Error('Failed to submit report');
      const data = await res.json();
      if (window.showToast) window.showToast(data.message || 'Report submitted successfully.', 'success');

      // Clear fields
      if (document.getElementById('reportProductName')) document.getElementById('reportProductName').value = '';
      if (document.getElementById('reportCorrection')) document.getElementById('reportCorrection').value = '';
    } catch (e) {
      console.error('[ScanManager] Report error:', e);
      if (window.showToast) window.showToast('Error submitting inaccuracy report', 'danger');
    }
  }
}

// Global Tab Switcher for Scan & Lookup Modal
window.switchScanTab = function(tabName) {
  const tabs = ['lookup', 'manual', 'package', 'receipt', 'history'];
  tabs.forEach(t => {
    const pane = document.getElementById(`pane-${t}`);
    const btn = document.getElementById(`tabBtn${t.charAt(0).toUpperCase() + t.slice(1)}`);
    if (pane) {
      if (t === tabName) {
        pane.classList.remove('hidden');
      } else {
        pane.classList.add('hidden');
      }
    }
    if (btn) {
      if (t === tabName) {
        btn.className = 'flex-1 py-2 px-2 rounded-xl transition-all bg-[var(--km-surface)] text-emerald-600 dark:text-emerald-400 border border-[var(--km-border)] shadow-xs whitespace-nowrap';
      } else {
        btn.className = 'flex-1 py-2 px-2 rounded-xl transition-all text-[var(--km-text-muted)] hover:text-[var(--km-text)] whitespace-nowrap';
      }
    }
  });

  if (tabName === 'history' && window.scanManager) {
    window.scanManager.loadScanHistory();
  }
};

document.addEventListener('DOMContentLoaded', () => {
  window.scanManager = new ScanManager();
});

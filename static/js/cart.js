/**
 * Kitchen Mate v2 — Smart Replenishment Cart Frontend Controller
 * Connects pantry inventory, expiry tracking, shopping cart, and grocery budget
 * with real-time SSE multi-tab synchronization and undo support.
 */

let cartState = {
  items: [],
  budget: {},
  settings: {},
  can_undo: false,
  pendingItemForOverride: null,
  pantryCheckTimeout: null
};

document.addEventListener("DOMContentLoaded", () => {
  if (document.getElementById("autoReplenishList") || window.location.pathname.startsWith("/cart")) {
    loadCartData();
  }
  setupSSEListeners();
});

window.addEventListener("km:pageloaded", (e) => {
  if (document.getElementById("autoReplenishList") || window.location.pathname.startsWith("/cart")) {
    loadCartData();
  }
});

window.loadCartData = loadCartData;

// ----------------------------------------------------
// 1. DATA LOADING & RENDERING
// ----------------------------------------------------

async function loadCartData() {
  try {
    const res = await fetch("/api/cart", {
      headers: { "Accept": "application/json" }
    });
    if (!res.ok) throw new Error("Failed to load cart");
    const data = await res.json();

    cartState.items = data.items || [];
    cartState.budget = data.budget || {};
    cartState.settings = data.settings || {};
    cartState.can_undo = Boolean(data.can_undo);

    renderCartView();
  } catch (err) {
    console.error("[SmartCart] Error loading cart:", err);
  }
}

function renderCartView() {
  const { items, budget, settings, can_undo } = cartState;

  // 0. Update Navbar Badge everywhere
  if (typeof window.updateNavCartBadge === 'function') {
    window.updateNavCartBadge(items.length);
  } else {
    const navBadge = document.getElementById("navCartBadge");
    if (navBadge) {
      if (items.length > 0) {
        navBadge.textContent = items.length;
        navBadge.classList.remove("hidden");
      } else {
        navBadge.classList.add("hidden");
      }
    }
  }

  // If not on cart page, exit early safely
  if (!document.getElementById("autoReplenishList") && !document.getElementById("cartTotalDisplay")) {
    return;
  }

  // 1. Budget Protector Rendering
  renderBudgetWidget(budget, settings);

  // 2. Undo Banner
  const undoBanner = document.getElementById("cartUndoBanner");
  if (undoBanner) {
    if (can_undo && cartState.last_undo_description) {
      document.getElementById("cartUndoMessage").textContent = cartState.last_undo_description;
      undoBanner.classList.remove("hidden");
    } else {
      undoBanner.classList.add("hidden");
    }
  }

  // 3. Separate Auto Replacements vs Manual Items
  const autoItems = items.filter(it => it.origin === "auto_expiry");
  const manualItems = items.filter(it => it.origin !== "auto_expiry");

  // Update Badges
  const autoBadge = document.getElementById("autoReplenishBadge");
  if (autoBadge) autoBadge.textContent = autoItems.length;

  const manualBadge = document.getElementById("manualItemsBadge");
  if (manualBadge) manualBadge.textContent = manualItems.length;

  [document.getElementById("navCartBadge"), document.getElementById("mobileNavCartBadge")].filter(Boolean).forEach((badge) => {
    if (items.length > 0) {
      badge.textContent = items.length > 99 ? "99+" : String(items.length);
      badge.classList.remove("hidden");
    } else {
      badge.classList.add("hidden");
    }
  });

  // 4. Render Lists
  renderAutoReplacements(autoItems);
  renderManualItems(manualItems);

  // 5. Empty State
  const emptyState = document.getElementById("emptyCartState");
  if (emptyState) {
    if (items.length === 0) {
      emptyState.classList.remove("hidden");
    } else {
      emptyState.classList.add("hidden");
    }
  }

  // 6. Interactive Visualizations
  renderCartVisualizations();
}

function renderCartVisualizations() {
  if (!window.KMVisuals || !document.getElementById('chartCartCategorySpending')) return;
  const items = cartState.items || [];
  const budget = cartState.budget || {};

  // Category spending
  const catSpendMap = {};
  items.forEach(it => {
    const c = it.category || 'General';
    const price = parseFloat(it.estimated_price) || 0;
    const qty = parseFloat(it.quantity) || 1;
    const cost = price * qty;
    catSpendMap[c] = (catSpendMap[c] || 0) + cost;
  });

  const catLabels = Object.keys(catSpendMap);
  const catValues = Object.values(catSpendMap).map(v => Math.round(v * 100) / 100);

  KMVisuals.createDonutChart('chartCartCategorySpending', {
    labels: catLabels,
    data: catValues,
    unit: '₹'
  });

  // Price Quality: Verified vs Estimated vs Unpriced
  const verified = parseFloat(budget.verified_cost) || 0;
  const estimated = parseFloat(budget.estimated_cost) || 0;
  const unpriced = parseInt(budget.unpriced_items_count) || 0;

  KMVisuals.createBarChart('chartCartPriceQuality', {
    labels: ['Verified Benchmarks (₹)', 'Estimated Prices (₹)', 'Unpriced Items (Count)'],
    data: [verified, estimated, unpriced],
    colors: [
      KMVisuals.PALETTE.positive,
      KMVisuals.PALETTE.warning,
      '#78716C'
    ],
    datasetLabel: 'Amount'
  });
}

function renderBudgetWidget(budget, settings) {
  const currency = budget.budget_currency || "₹";
  const total = (budget.total_cost || 0).toFixed(2);
  const limit = budget.budget_limit || 0;
  const verified = (budget.verified_cost || 0).toFixed(2);
  const estimated = (budget.estimated_cost || 0).toFixed(2);
  const unpriced = budget.unpriced_items_count || 0;
  const usedPct = budget.budget_used_percentage || 0;

  // Text Totals
  const totalDisplay = document.getElementById("cartTotalDisplay");
  if (totalDisplay) totalDisplay.textContent = `${currency}${total}`;

  const limitDisplay = document.getElementById("cartBudgetLimitDisplay");
  if (limitDisplay) {
    limitDisplay.textContent = limit > 0 ? `of ${currency}${limit.toFixed(2)} budget limit` : "No budget limit configured";
  }

  const verifiedDisplay = document.getElementById("verifiedCostDisplay");
  if (verifiedDisplay) verifiedDisplay.textContent = `${currency}${verified}`;

  const estDisplay = document.getElementById("estimatedCostDisplay");
  if (estDisplay) estDisplay.textContent = `${currency}${estimated}`;

  const unpricedDisplay = document.getElementById("unpricedCountDisplay");
  if (unpricedDisplay) {
    unpricedDisplay.textContent = unpriced > 0 ? `• ${unpriced} unpriced item(s)` : "";
  }

  // Progress Bar
  const progressBar = document.getElementById("budgetProgressBar");
  const percentageDisplay = document.getElementById("budgetPercentageDisplay");
  const budgetMessage = document.getElementById("budgetMessageDisplay");
  const statusPill = document.getElementById("budgetStatusPill");
  const overAlert = document.getElementById("overBudgetAlert");
  const overAlertText = document.getElementById("overBudgetAlertText");

  if (limit > 0) {
    const visualPct = Math.min(100, usedPct);
    if (progressBar) progressBar.style.width = `${visualPct}%`;
    if (percentageDisplay) percentageDisplay.textContent = `${usedPct}%`;

    if (budget.is_over_budget) {
      if (progressBar) progressBar.className = "h-full bg-rose-500 rounded-full transition-all duration-500";
      if (statusPill) {
        statusPill.className = "px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30";
        statusPill.textContent = "Over Budget";
      }
      if (overAlert) {
        overAlert.classList.remove("hidden");
        overAlertText.textContent = budget.status_message;
      }
    } else if (usedPct >= 85) {
      if (progressBar) progressBar.className = "h-full bg-amber-500 rounded-full transition-all duration-500";
      if (statusPill) {
        statusPill.className = "px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30";
        statusPill.textContent = "Near Budget";
      }
      if (overAlert) overAlert.classList.add("hidden");
    } else {
      if (progressBar) progressBar.className = "h-full bg-emerald-600 rounded-full transition-all duration-500";
      if (statusPill) {
        statusPill.className = "px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-500/30";
        statusPill.textContent = "Within Budget";
      }
      if (overAlert) overAlert.classList.add("hidden");
    }

    if (budgetMessage) budgetMessage.textContent = budget.status_message;
  } else {
    if (progressBar) progressBar.style.width = `0%`;
    if (percentageDisplay) percentageDisplay.textContent = `N/A`;
    if (statusPill) {
      statusPill.className = "px-2.5 py-0.5 rounded-full text-xs font-bold bg-[var(--km-surface-2)] text-[var(--km-text-muted)] border border-[var(--km-border)]";
      statusPill.textContent = "Budget Not Set";
    }
    if (budgetMessage) budgetMessage.textContent = "Set a grocery budget in Settings to enable the Budget Protector.";
    if (overAlert) overAlert.classList.add("hidden");
  }
}

function renderAutoReplacements(items) {
  const container = document.getElementById("autoReplenishList");
  if (!container) return;

  if (items.length === 0) {
    container.innerHTML = `
      <div class="col-span-full p-6 rounded-2xl border border-[var(--km-border)] lak-card text-center">
        <div class="w-10 h-10 mx-auto rounded-full bg-teal-500/10 text-teal-700 dark:text-teal-300 flex items-center justify-center mb-2">
          <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>
        </div>
        <div class="font-bold text-xs text-[var(--km-text)]">All pantry items are fresh</div>
        <div class="text-[11px] text-[var(--km-text-muted)] mt-0.5">No automatic replacement suggestions needed right now.</div>
      </div>
    `;
    return;
  }

  container.innerHTML = items.map(item => {
    const isExpired = item.reason && item.reason.toLowerCase().includes("expired");
    const badgeBg = isExpired 
      ? "bg-rose-500/15 text-rose-800 dark:text-rose-300 border-rose-500/35" 
      : "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/30";
    const badgeLabel = isExpired ? "Safe Replacement (Expired)" : "Smart Auto-Replenish";
    const isVerified = item.price_type === "verified" || item.price_type === "verified_history";
    const priceDisplay = item.estimated_price > 0 ? `₹${item.estimated_price.toFixed(2)}` : "Price unlisted";
    const priceTagClass = isVerified ? "text-emerald-700 dark:text-emerald-300 font-bold" : "text-amber-700 dark:text-amber-300 font-semibold";
    const priceSubtext = item.price_type === "verified_history" ? "Verified history" : (item.price_type === "verified" ? "Verified price" : "Est. benchmark");

    const isChecked = Boolean(item.is_checked);
    return `
      <div class="rounded-2xl border border-[var(--km-border)] lak-card p-4 shadow-sm hover:border-emerald-500/40 transition-all space-y-3 relative overflow-hidden group">
        <div class="flex items-start justify-between gap-3">
          <div class="flex items-center gap-2.5">
            <input type="checkbox" ${isChecked ? "checked" : ""} onchange="toggleCartItemChecked(${item.id})"
                   class="w-4 h-4 accent-emerald-600 rounded cursor-pointer flex-shrink-0">
            <div>
              <div class="font-bold text-sm ${isChecked ? "opacity-60 line-through text-[var(--km-text-muted)]" : "text-[var(--km-text)]"} flex items-center gap-1.5 flex-wrap">
                <span>${escapeHtml(item.name)}</span>
                <span class="px-2 py-0.5 text-[10px] font-bold rounded-full border ${badgeBg}">${badgeLabel}</span>
              </div>
              <div class="text-[11px] text-[var(--km-text-muted)] mt-0.5">
                ${escapeHtml(item.reason || "Expiry replacement suggestion")}
              </div>
            </div>
          </div>
          <button onclick="deleteCartItem(${item.id})" class="text-[var(--km-text-muted)] hover:text-rose-500 text-xs p-1.5 rounded-lg" title="Dismiss suggestion" aria-label="Dismiss suggestion">&times;</button>
        </div>

        <div class="flex items-center justify-between pt-2 border-t border-[var(--km-border)] text-xs">
          <div class="flex items-center gap-1.5 bg-[var(--km-surface-2)] px-2 py-0.5 rounded-xl border border-[var(--km-border)]">
            <button onclick="adjustQuantity(${Number(item.id)}, ${Number(item.quantity) - 1}, this.dataset.unit)" data-unit="${escapeHtml(item.unit)}" class="min-w-[28px] min-h-[28px] inline-flex items-center justify-center text-[var(--km-text-muted)] hover:text-[var(--km-text)] font-bold" aria-label="Decrease quantity">&minus;</button>
            <span class="font-bold font-mono tabular-nums text-[var(--km-text)] px-1">${Number(item.quantity)} ${escapeHtml(item.unit)}</span>
            <button onclick="adjustQuantity(${Number(item.id)}, ${Number(item.quantity) + 1}, this.dataset.unit)" data-unit="${escapeHtml(item.unit)}" class="min-w-[28px] min-h-[28px] inline-flex items-center justify-center text-[var(--km-text-muted)] hover:text-[var(--km-text)] font-bold" aria-label="Increase quantity">&#43;</button>
          </div>

          <div class="text-right font-mono tabular-nums">
            <span class="text-xs ${priceTagClass}">${priceDisplay}</span>
            <span class="text-[10px] font-sans text-[var(--km-text-muted)] block">${priceSubtext}</span>
          </div>
        </div>
      </div>
    `;
  }).join("");
}

function renderManualItems(items) {
  const container = document.getElementById("manualItemsList");
  if (!container) return;

  if (items.length === 0) {
    container.innerHTML = `
      <div class="col-span-full p-6 rounded-2xl border border-[var(--km-border)] lak-card text-center">
        <div class="w-10 h-10 mx-auto rounded-full bg-[var(--km-surface-2)] text-[var(--km-text-muted)] flex items-center justify-center mb-2">
          <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
        </div>
        <div class="font-bold text-xs text-[var(--km-text)]">No custom items yet</div>
        <div class="text-[11px] text-[var(--km-text-muted)] mt-0.5">Click "+ Add Item" above to add your grocery essentials.</div>
      </div>
    `;
    return;
  }

  container.innerHTML = items.map(item => {
    const isChecked = Boolean(item.is_checked);
    const checkedClass = isChecked ? "opacity-60 line-through text-[var(--km-text-muted)]" : "text-[var(--km-text)]";
    const priceDisplay = item.estimated_price > 0 ? `₹${item.estimated_price.toFixed(2)}` : "Price unlisted";

    return `
      <div class="rounded-2xl border border-[var(--km-border)] lak-card p-4 shadow-sm hover:border-emerald-500/40 transition-all space-y-3 relative group">
        <div class="flex items-center justify-between gap-3">
          <div class="flex items-center gap-3">
            <input type="checkbox" ${isChecked ? "checked" : ""} onchange="toggleCartItemChecked(${item.id})"
                   class="w-4 h-4 accent-emerald-600 rounded cursor-pointer">
            <div>
              <div class="font-bold text-sm ${checkedClass}">
                ${escapeHtml(item.name)}
              </div>
              <div class="text-[11px] text-[var(--km-text-muted)]">
                ${escapeHtml(item.category || "General")} &middot; Manual
              </div>
            </div>
          </div>
          <button onclick="deleteCartItem(${Number(item.id)})" class="text-[var(--km-text-muted)] hover:text-rose-500 text-xs p-1.5 rounded-lg" title="Remove item" aria-label="Remove item">&times;</button>
        </div>

        <div class="flex items-center justify-between pt-2 border-t border-[var(--km-border)] text-xs">
          <div class="flex items-center gap-1.5 bg-[var(--km-surface-2)] px-2 py-0.5 rounded-xl border border-[var(--km-border)]">
            <button onclick="adjustQuantity(${Number(item.id)}, ${Number(item.quantity) - 1}, this.dataset.unit)" data-unit="${escapeHtml(item.unit)}" class="min-w-[28px] min-h-[28px] inline-flex items-center justify-center text-[var(--km-text-muted)] hover:text-[var(--km-text)] font-bold" aria-label="Decrease quantity">&minus;</button>
            <span class="font-bold font-mono tabular-nums text-[var(--km-text)] px-1">${Number(item.quantity)} ${escapeHtml(item.unit)}</span>
            <button onclick="adjustQuantity(${Number(item.id)}, ${Number(item.quantity) + 1}, this.dataset.unit)" data-unit="${escapeHtml(item.unit)}" class="min-w-[28px] min-h-[28px] inline-flex items-center justify-center text-[var(--km-text-muted)] hover:text-[var(--km-text)] font-bold" aria-label="Increase quantity">&#43;</button>
          </div>

          <div class="text-right font-mono tabular-nums">
            <span class="text-xs font-bold text-emerald-700 dark:text-emerald-300">${priceDisplay}</span>
            <span class="text-[10px] font-sans text-[var(--km-text-muted)] block">${item.price_type === 'verified_history' ? 'Verified history' : (item.price_type === 'verified' ? 'Verified price' : 'Estimated price')}</span>
          </div>
        </div>
      </div>
    `;
  }).join("");
}

// ----------------------------------------------------
// 2. USER ACTIONS (ADD, EDIT, DELETE, TOGGLE)
// ----------------------------------------------------

async function adjustQuantity(itemId, newQty, unit) {
  if (newQty <= 0) {
    const ok = await window.kmConfirm("Remove Item?", "Remove this item from your Smart Cart?", "Remove", "danger");
    if (ok) {
      deleteCartItem(itemId);
    }
    return;
  }
  try {
    const res = await fetch(`/api/cart/${itemId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ quantity: newQty })
    });
    if (res.ok) {
      loadCartData();
    }
  } catch (err) {
    console.error("[SmartCart] Error updating quantity:", err);
  }
}

async function toggleCartItemChecked(itemId) {
  try {
    const res = await fetch(`/api/cart/${itemId}/toggle`, { method: "POST" });
    if (res.ok) {
      loadCartData();
    }
  } catch (err) {
    console.error("[SmartCart] Error toggling item:", err);
  }
}

async function deleteCartItem(itemId) {
  try {
    const res = await fetch(`/api/cart/${itemId}`, { method: "DELETE" });
    if (res.ok) {
      showToast("Removed from cart", "info");
      loadCartData();
    }
  } catch (err) {
    console.error("[SmartCart] Error deleting item:", err);
  }
}

async function clearAllCartItems() {
  const ok = await window.kmConfirm("Clear Smart Cart?", "Clear all items from your shopping list? You can undo this action right away.", "Clear Cart", "danger");
  if (!ok) return;
  try {
    const res = await fetch("/api/cart/clear", { method: "POST" });
    if (res.ok) {
      showToast("Cart cleared (Undo available)", "info");
      loadCartData();
    }
  } catch (err) {
    console.error("[SmartCart] Error clearing cart:", err);
  }
}

async function checkoutCartToPantry() {
  const items = cartState.items || [];
  if (items.length === 0) {
    showToast("Your Smart Cart is empty.", "warning");
    return;
  }
  const checked = items.filter(it => Boolean(it.is_checked));
  const countLabel = checked.length > 0 ? `${checked.length} checked item(s)` : `all ${items.length} cart item(s)`;
  const ok = await window.kmConfirm(
    "Restock Groceries to Pantry?",
    `Move ${countLabel} straight into My Kitchen inventory and record estimated costs in Price Intel?`,
    "Move to Pantry"
  );
  if (!ok) return;

  const btn = document.getElementById("cartCheckoutPantryBtn");
  if (btn) window.setButtonLoading?.(btn, true);
  try {
    const res = await fetch("/api/cart/checkout-to-pantry", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        item_ids: checked.length > 0 ? checked.map(c => c.id) : undefined,
        default_expiry_days: 7
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Checkout failed");
    showToast(data.message || "Groceries restocked into My Kitchen!", "success", {
      label: "Open Kitchen",
      callback: () => window.kmSmoothRouter ? window.kmSmoothRouter.navigate("/kitchen", true) : (window.location.href = "/kitchen")
    });
    window.burstConfetti?.();
    loadCartData();
  } catch (err) {
    showToast(err.message || "Could not restock items", "error");
  } finally {
    if (btn) window.setButtonLoading?.(btn, false);
  }
}

async function copyShoppingList() {
  const items = cartState.items || [];
  if (items.length === 0) {
    showToast("Your shopping list is empty.", "warning");
    return;
  }
  const lines = [
    "Kitchen Mate Shopping List",
    "--------------------------",
    ...items.map(it => {
      const box = it.is_checked ? "[x]" : "[ ]";
      const price = it.estimated_price > 0 ? ` — ₹${Number(it.estimated_price).toFixed(0)}` : "";
      return `${box} ${it.name} (${it.quantity} ${it.unit})${price}`;
    })
  ];
  const text = lines.join("\n");
  try {
    await navigator.clipboard.writeText(text);
    showToast(`Copied ${items.length} shopping list item(s) to clipboard`, "success");
  } catch (e) {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    showToast(`Copied ${items.length} shopping list item(s)`, "success");
  }
}

window.checkoutCartToPantry = checkoutCartToPantry;
window.copyShoppingList = copyShoppingList;
window.toggleCartItemChecked = toggleCartItemChecked;

async function applyCartUndoAction() {
  try {
    const res = await fetch("/api/cart/undo", { method: "POST" });
    const data = await res.json();
    if (res.ok) {
      showToast(data.message || "Action undone", "success");
      dismissCartUndoBanner();
      loadCartData();
    } else {
      showToast(data.message || "Nothing to undo.", "warning");
    }
  } catch (err) {
    console.error("[SmartCart] Error applying undo:", err);
  }
}

function dismissCartUndoBanner() {
  const banner = document.getElementById("cartUndoBanner");
  if (banner) banner.classList.add("hidden");
}

function dismissCartAmbiguityBanner() {
  const banner = document.getElementById("cartAmbiguityBanner");
  if (banner) banner.classList.add("hidden");
}

// ----------------------------------------------------
// 3. PANTRY AWARENESS & ADD MODAL
// ----------------------------------------------------

function openAddCartModal() {
  document.getElementById("addCartName").value = "";
  document.getElementById("addCartQty").value = "1";
  document.getElementById("addCartPrice").value = "";
  document.getElementById("inlinePantryAlert").classList.add("hidden");
  if (typeof window.openModal === "function") window.openModal("addCartModal");
  else document.getElementById("addCartModal").classList.remove("hidden");
  setTimeout(() => document.getElementById("addCartName").focus(), 60);
}

function closeAddCartModal() {
  if (typeof window.closeModal === "function") window.closeModal("addCartModal");
  else document.getElementById("addCartModal").classList.add("hidden");
  cartState.pendingItemForOverride = null;
}

function debouncePantryAwarenessCheck(val) {
  clearTimeout(cartState.pantryCheckTimeout);
  const trimmed = (val || "").trim();
  if (trimmed.length < 2) {
    document.getElementById("inlinePantryAlert").classList.add("hidden");
    return;
  }

  cartState.pantryCheckTimeout = setTimeout(async () => {
    try {
      const res = await fetch("/api/cart/check-pantry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed })
      });
      const data = await res.json();
      const alertBox = document.getElementById("inlinePantryAlert");
      const alertText = document.getElementById("inlinePantryAlertText");

      if (data.has_usable_stock) {
        alertText.textContent = data.warning_message;
        alertBox.classList.remove("hidden");
      } else {
        alertBox.classList.add("hidden");
      }
    } catch (e) {
      // Non-blocking
    }
  }, 250);
}

async function submitAddCartForm(e) {
  e.preventDefault();
  const name = document.getElementById("addCartName").value.trim();
  const qty = parseFloat(document.getElementById("addCartQty").value) || 1.0;
  const unit = document.getElementById("addCartUnit").value;
  const priceVal = document.getElementById("addCartPrice").value;
  const price = priceVal ? parseFloat(priceVal) : null;

  try {
    const res = await fetch("/api/cart", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, quantity: qty, unit, price, force: false })
    });
    const data = await res.json();

    if (data.pantry_warning) {
      cartState.pendingItemForOverride = data.pending_item;
      closeAddCartModal();
      openPantryConfirmModal(data.message);
      return;
    }

    if (res.ok) {
      showToast(`Added ${name} to cart`, "success");
      closeAddCartModal();
      loadCartData();
    } else {
      showToast(data.error || "Failed to add item", "danger");
    }
  } catch (err) {
    console.error("[SmartCart] Error adding item:", err);
  }
}

function openPantryConfirmModal(message) {
  document.getElementById("pantryConfirmMessageText").textContent = message;
  if (typeof window.openModal === "function") window.openModal("pantryConfirmModal");
  else document.getElementById("pantryConfirmModal").classList.remove("hidden");
}

function closePantryConfirmModal() {
  if (typeof window.closeModal === "function") window.closeModal("pantryConfirmModal");
  else document.getElementById("pantryConfirmModal").classList.add("hidden");
}

async function confirmKeepInCart() {
  if (!cartState.pendingItemForOverride) return;
  const item = cartState.pendingItemForOverride;

  try {
    const res = await fetch("/api/cart", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...item, force: true })
    });
    if (res.ok) {
      showToast(`Added ${item.name} to cart`, "info");
      closePantryConfirmModal();
      loadCartData();
    }
  } catch (err) {
    console.error("[SmartCart] Error forcing add:", err);
  }
}

function cancelAddToCart() {
  closePantryConfirmModal();
  showToast("Kept your existing pantry stock.", "info");
}

// ----------------------------------------------------
// 4. SETTINGS MODAL
// ----------------------------------------------------

function openCartSettingsModal() {
  const { settings } = cartState;
  document.getElementById("settingAutoReplenishToggle").checked = Boolean(settings.auto_replenish_enabled);
  document.getElementById("settingThresholdDays").value = settings.threshold_days || 1;
  document.getElementById("settingBudgetLimit").value = settings.budget_limit || 0;
  if (typeof window.openModal === "function") window.openModal("cartSettingsModal");
  else document.getElementById("cartSettingsModal").classList.remove("hidden");
}

function closeCartSettingsModal() {
  if (typeof window.closeModal === "function") window.closeModal("cartSettingsModal");
  else document.getElementById("cartSettingsModal").classList.add("hidden");
}

async function submitCartSettings(e) {
  e.preventDefault();
  const autoRep = document.getElementById("settingAutoReplenishToggle").checked;
  const thresh = parseInt(document.getElementById("settingThresholdDays").value) || 1;
  const budget = parseFloat(document.getElementById("settingBudgetLimit").value) || 0;

  try {
    const res = await fetch("/api/cart/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        auto_replenish_enabled: autoRep,
        threshold_days: thresh,
        budget_limit: budget
      })
    });
    if (res.ok) {
      showToast("Cart and budget settings saved", "success");
      closeCartSettingsModal();
      loadCartData();
    }
  } catch (err) {
    console.error("[SmartCart] Error saving settings:", err);
  }
}

async function triggerAutoReplenishScan() {
  try {
    showToast("Scanning pantry for expiring items...", "info");
    const res = await fetch("/api/cart/run-auto-replenish", { method: "POST" });
    const data = await res.json();
    if (res.ok) {
      showToast(data.message, data.count > 0 ? "success" : "info");
      loadCartData();
    }
  } catch (err) {
    console.error("[SmartCart] Error running replenish scan:", err);
  }
}

// ----------------------------------------------------
// 5. REAL-TIME MULTI-TAB SSE SYNCHRONIZATION
// ----------------------------------------------------

function setupSSEListeners() {
  window.addEventListener("cart:updated", () => loadCartData());
  if (typeof window.eventSource !== "undefined" && window.eventSource) {
    window.eventSource.addEventListener("cart.updated", () => loadCartData());
    window.eventSource.addEventListener("cart.item_added", (e) => {
      loadCartData();
      try {
        const payload = JSON.parse(e.data);
        if (payload.toast) showToast(payload.toast, "info");
      } catch (err) {}
    });
    window.eventSource.addEventListener("cart.sync_restocked", (e) => {
      loadCartData();
      try {
        const payload = JSON.parse(e.data);
        if (payload.message) {
          cartState.last_undo_description = payload.message;
          const undoBanner = document.getElementById("cartUndoBanner");
          if (undoBanner) {
            document.getElementById("cartUndoMessage").textContent = payload.message;
            undoBanner.classList.remove("hidden");
          }
          showToast(payload.message, "info");
        }
      } catch (err) {}
    });
    window.eventSource.addEventListener("cart.ambiguity_detected", (e) => {
      try {
        const payload = JSON.parse(e.data);
        const banner = document.getElementById("cartAmbiguityBanner");
        if (banner) {
          document.getElementById("cartAmbiguityMessage").textContent = payload.message;
          const confirmBtn = document.getElementById("cartAmbiguityConfirmBtn");
          if (confirmBtn && payload.cart_item) {
            confirmBtn.onclick = () => {
              deleteCartItem(payload.cart_item.id);
              dismissCartAmbiguityBanner();
            };
          }
          banner.classList.remove("hidden");
        }
      } catch (err) {}
    });
  }
}

function escapeHtml(str) {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

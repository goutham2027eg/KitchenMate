/**
 * Kitchen Mate v2 - Smart Product Scanner & Receipt OCR Engine
 * Handles:
 * 1. Smart Product Scanner: Single Product Image Recognition & Multi-Product Bulk Detection
 *    (/api/scan/smart/analyze, /api/scan/smart/confirm)
 * 2. Physical Label Ingredient Safety Analysis (/api/scan/analyze-ingredients)
 * 3. Supermarket Receipt / Bill OCR & Bulk Confirm (/api/scan/bill & /api/scan/bill/confirm)
 * 4. Scan History & Inaccuracy Reporting (/api/scan/history & /api/scan/report-wrong-data)
 */

const SMART_ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const SMART_ALLOWED_EXT_REGEX = /\.(jpe?g|png|webp)$/i;
const SMART_MAX_RAW_BYTES = 18 * 1024 * 1024;
const SMART_MAX_DIMENSION = 1600;
const SMART_CATEGORIES = [
  'Produce',
  'Dairy',
  'Bakery',
  'Pantry',
  'Staples',
  'Health Drink Mix',
  'Snacks',
  'Beverages',
  'Spices',
  'Frozen',
  'Meat & Eggs',
  'General',
];
const SMART_UNITS = ['pcs', 'pack', 'kg', 'g', 'L', 'ml', 'bottle', 'jar', 'box'];

class ScanManager {
  constructor() {
    this.smartMode = 'single_image'; // 'single_image' | 'bulk_image'
    this.smartImageDataUrl = null;
    this.smartImageElement = null;
    this.smartScanId = null;
    this.smartSubmissionId = null;
    this.smartSingleCandidate = null;
    this.smartBulkItems = [];
    this.smartLastFailedKeys = new Set();
    this.isAnalyzing = false;
    this.isConfirming = false;

    this.receiptItems = [];
    this.init();
  }

  init() {
    // Smart Scanner mode toggles
    const singleBtn = document.getElementById('smartModeSingleBtn');
    const bulkBtn = document.getElementById('smartModeBulkBtn');
    if (singleBtn) singleBtn.addEventListener('click', () => this.setSmartMode('single_image'));
    if (bulkBtn) bulkBtn.addEventListener('click', () => this.setSmartMode('bulk_image'));

    // Upload & Camera buttons + Dropzone
    const fileInput = document.getElementById('pkgImageInput');
    const cameraInput = document.getElementById('smartCameraInput');
    const uploadBtn = document.getElementById('smartUploadBtn');
    const cameraBtn = document.getElementById('smartCameraBtn');
    const dropzone = document.getElementById('pkgUploadDropzone');

    if (uploadBtn && fileInput) {
      uploadBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        fileInput.value = '';
        fileInput.click();
      });
    }
    if (cameraBtn && cameraInput) {
      cameraBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        cameraInput.value = '';
        cameraInput.click();
      });
    }
    if (fileInput) {
      fileInput.addEventListener('change', (e) => {
        const f = e.target.files && e.target.files[0];
        if (f) this.handleSmartImageSelection(f);
      });
    }
    if (cameraInput) {
      cameraInput.addEventListener('change', (e) => {
        const f = e.target.files && e.target.files[0];
        if (f) this.handleSmartImageSelection(f);
      });
    }
    if (dropzone && fileInput) {
      dropzone.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        fileInput.value = '';
        fileInput.click();
      });
      dropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropzone.classList.add('border-emerald-500');
      });
      dropzone.addEventListener('dragleave', () => {
        dropzone.classList.remove('border-emerald-500');
      });
      dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('border-emerald-500');
        const f = e.dataTransfer?.files && e.dataTransfer.files[0];
        if (f) this.handleSmartImageSelection(f);
      });
    }

    // Preview controls
    document.getElementById('smartReplaceBtn')?.addEventListener('click', () => {
      if (fileInput) {
        fileInput.value = '';
        fileInput.click();
      }
    });
    document.getElementById('smartRemoveBtn')?.addEventListener('click', () => this.resetSmartScanner(false));
    document.getElementById('smartReanalyzeBtn')?.addEventListener('click', () => this.analyzeCurrentSmartImage());
    document.getElementById('smartRetryBtn')?.addEventListener('click', () => this.analyzeCurrentSmartImage());
    document.getElementById('smartFallbackManualBtn')?.addEventListener('click', () => {
      if (this.smartMode === 'bulk_image') {
        this.hideSmartError();
        if (this.smartBulkItems.length === 0) {
          this.addManualBulkProduct();
        }
        document.getElementById('smartBulkResults')?.classList.remove('hidden');
        this.setSmartStep(4);
      } else {
        this.hideSmartError();
        this.renderSingleReviewForm(this.createEmptyCandidate());
        this.setSmartStep(4);
      }
    });

    // Single product confirm
    document.getElementById('savePkgToKitchenBtn')?.addEventListener('click', () => this.confirmSingleProduct());

    // Bulk product toolbar & confirm
    document.getElementById('smartBulkSelectAllBtn')?.addEventListener('click', () => this.setAllBulkSelected(true));
    document.getElementById('smartBulkDeselectAllBtn')?.addEventListener('click', () => this.setAllBulkSelected(false));
    document.getElementById('smartBulkAddMissingBtn')?.addEventListener('click', () => this.addManualBulkProduct());
    document.getElementById('smartBulkConfirmBtn')?.addEventListener('click', () => this.confirmBulkProducts());

    // Save results actions
    document.getElementById('smartScanAnotherBtn')?.addEventListener('click', () => this.resetSmartScanner(false));
    document.getElementById('smartRetryFailedBtn')?.addEventListener('click', () => this.openFailedItemsForRetry());

    // Receipt OCR inputs (preserved)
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
      rctDrop.addEventListener('dragover', (e) => {
        e.preventDefault();
        rctDrop.classList.add('border-emerald-500');
      });
      rctDrop.addEventListener('dragleave', () => rctDrop.classList.remove('border-emerald-500'));
      rctDrop.addEventListener('drop', (e) => {
        e.preventDefault();
        rctDrop.classList.remove('border-emerald-500');
        if (e.dataTransfer.files && e.dataTransfer.files[0]) {
          this.processReceiptFile(e.dataTransfer.files[0]);
        }
      });
    }

    document.getElementById('confirmReceiptBtn')?.addEventListener('click', () => this.confirmReceiptItems());
    document.getElementById('submitWrongDataReportBtn')?.addEventListener('click', () => this.submitWrongDataReport());

    this.setSmartMode('single_image', { silent: true });
  }

  getCsrfToken() {
    return document.querySelector('meta[name="csrf-token"]')?.getAttribute('content') || '';
  }

  escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  generateSubmissionId() {
    return `sub_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  }

  createEmptyCandidate() {
    return {
      temp_id: `manual_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: '',
      brand: '',
      category: 'Pantry',
      variant: '',
      package_size: '',
      visible_quantity: 1,
      unit: 'pcs',
      manufacturer: '',
      expiry_date: '',
      mfg_date: '',
      date_type: 'unknown',
      batch_no: '',
      cost: '',
      store_name: '',
      purchase_date: '',
      confidence: 1,
      confidence_level: 'high',
      needs_review: false,
      review_reasons: [],
      bounding_box: null,
      thumbnail: null,
      include: true,
      is_manual: true,
      duplicate_info: {
        is_duplicate: false,
        kind: 'none',
        in_image_group_id: null,
        in_image_count: 1,
        existing_matches: [],
        recommended_resolution: 'add_separate',
      },
      duplicate_action: 'add_separate',
      target_inventory_id: null,
    };
  }

  setSmartMode(mode, opts = {}) {
    this.smartMode = mode === 'bulk_image' ? 'bulk_image' : 'single_image';
    const singleBtn = document.getElementById('smartModeSingleBtn');
    const bulkBtn = document.getElementById('smartModeBulkBtn');
    const dropTitle = document.getElementById('smartDropzoneTitle');
    const dropHint = document.getElementById('smartDropzoneHint');

    const activeCls =
      'text-left p-3 rounded-2xl border transition-all bg-emerald-500/12 border-emerald-500/60 shadow-xs';
    const idleCls =
      'text-left p-3 rounded-2xl border transition-all bg-[var(--km-surface-2)]/70 border-[var(--km-border)] hover:border-emerald-500/40';

    if (singleBtn) singleBtn.className = this.smartMode === 'single_image' ? activeCls : idleCls;
    if (bulkBtn) bulkBtn.className = this.smartMode === 'bulk_image' ? activeCls : idleCls;

    if (dropTitle) {
      dropTitle.textContent =
        this.smartMode === 'bulk_image'
          ? 'Upload or capture a photo with multiple grocery products'
          : 'Upload or capture a single product photo';
    }
    if (dropHint) {
      dropHint.textContent =
        this.smartMode === 'bulk_image'
          ? 'Shopping haul, kitchen counter, or pantry shelf • JPG, JPEG, PNG, WebP • Max 10 MB'
          : 'Extracts product name, brand, category, weight, expiry & batch • JPG, PNG, WebP';
    }

    if (!opts.silent) {
      document.getElementById('pkgScanResults')?.classList.add('hidden');
      document.getElementById('smartBulkResults')?.classList.add('hidden');
      document.getElementById('smartSaveResultBox')?.classList.add('hidden');
      this.hideSmartError();
      this.clearOverlayCanvas();
      this.smartSubmissionId = null;

      if (this.smartImageDataUrl) {
        this.setSmartStep(2);
        const reanalyzeBtn = document.getElementById('smartReanalyzeBtn');
        if (reanalyzeBtn) {
          reanalyzeBtn.textContent =
            this.smartMode === 'bulk_image' ? 'Detect Multiple Products' : 'Analyze Single Product';
        }
      } else {
        this.setSmartStep(1);
      }
    }
  }

  setSmartStep(activeStep) {
    const strip = document.getElementById('smartStepStrip');
    if (!strip) return;
    strip.querySelectorAll('[data-step]').forEach((el) => {
      const stepNum = Number(el.getAttribute('data-step') || 1);
      if (stepNum < activeStep) {
        el.className =
          'px-2 py-1.5 rounded-xl bg-emerald-600/20 text-emerald-400 border border-emerald-500/40 text-center';
      } else if (stepNum === activeStep) {
        el.className =
          'px-2 py-1.5 rounded-xl bg-emerald-600 text-white border border-emerald-500 text-center shadow-xs';
      } else {
        el.className =
          'px-2 py-1.5 rounded-xl bg-[var(--km-surface-2)] text-[var(--km-text-muted)] border border-[var(--km-border)] text-center';
      }
    });
  }

  resetSmartScanner(keepMode = true) {
    if (!keepMode) {
      this.smartMode = this.smartMode || 'single_image';
    }
    this.smartImageDataUrl = null;
    this.smartImageElement = null;
    this.smartScanId = null;
    this.smartSubmissionId = null;
    this.smartSingleCandidate = null;
    this.smartBulkItems = [];
    this.smartLastFailedKeys.clear();

    const fileInput = document.getElementById('pkgImageInput');
    const camInput = document.getElementById('smartCameraInput');
    if (fileInput) fileInput.value = '';
    if (camInput) camInput.value = '';

    document.getElementById('pkgUploadDropzone')?.classList.remove('hidden');
    document.getElementById('smartPreviewCard')?.classList.add('hidden');
    document.getElementById('pkgScanSpinner')?.classList.add('hidden');
    document.getElementById('pkgScanResults')?.classList.add('hidden');
    document.getElementById('smartBulkResults')?.classList.add('hidden');
    document.getElementById('smartSaveResultBox')?.classList.add('hidden');
    document.getElementById('pkgIngredientsAnalysisBox')?.classList.add('hidden');
    this.hideSmartError();
    this.clearOverlayCanvas();
    this.setSmartStep(1);
  }

  showSmartError(title, message) {
    const box = document.getElementById('smartErrorBox');
    const titleEl = document.getElementById('smartErrorTitle');
    const msgEl = document.getElementById('smartErrorMsg');
    if (titleEl) titleEl.textContent = title || 'Scanner notice';
    if (msgEl) msgEl.textContent = message || 'Please retry or enter product details manually.';
    if (box) box.classList.remove('hidden');
  }

  hideSmartError() {
    document.getElementById('smartErrorBox')?.classList.add('hidden');
  }

  setLoadingState(visible, label = 'Analyzing image with AI Vision...', pct = 40) {
    const spinner = document.getElementById('pkgScanSpinner');
    const labelEl = document.getElementById('smartLoadingLabel');
    const pctEl = document.getElementById('smartLoadingPct');
    const barEl = document.getElementById('smartLoadingBar');
    if (labelEl) labelEl.textContent = label;
    if (pctEl) pctEl.textContent = `${Math.round(pct)}%`;
    if (barEl) barEl.style.width = `${Math.max(5, Math.min(100, pct))}%`;
    if (spinner) {
      if (visible) spinner.classList.remove('hidden');
      else spinner.classList.add('hidden');
    }
  }

  fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Could not read the selected file.'));
      reader.readAsDataURL(file);
    });
  }

  loadImageElement(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('The selected file is not a readable image.'));
      img.src = dataUrl;
    });
  }

  async optimizeImageFile(file) {
    const typeLower = (file.type || '').toLowerCase();
    const validType =
      SMART_ALLOWED_MIME_TYPES.has(typeLower) ||
      typeLower.startsWith('image/') ||
      (!typeLower && SMART_ALLOWED_EXT_REGEX.test(file.name || ''));
    if (!validType) {
      throw new Error('Unsupported file type. Please upload a photo image (JPG, PNG, or WebP).');
    }
    if (file.size > SMART_MAX_RAW_BYTES) {
      throw new Error('Image is too large. Please select an image under 18 MB.');
    }

    const rawDataUrl = await this.fileToBase64(file);
    const img = await this.loadImageElement(rawDataUrl);

    let targetW = img.naturalWidth || img.width;
    let targetH = img.naturalHeight || img.height;
    const isStandardWebMime = SMART_ALLOWED_MIME_TYPES.has(typeLower);
    const needsResize = targetW > SMART_MAX_DIMENSION || targetH > SMART_MAX_DIMENSION;
    const needsCompress = !isStandardWebMime || file.size > 2.5 * 1024 * 1024 || needsResize;

    if (!needsCompress) {
      return {
        dataUrl: rawDataUrl,
        img,
        width: targetW,
        height: targetH,
        approxBytes: file.size,
      };
    }

    const scale = Math.min(1, SMART_MAX_DIMENSION / Math.max(targetW, targetH));
    targetW = Math.max(16, Math.round(targetW * scale));
    targetH = Math.max(16, Math.round(targetH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return { dataUrl: rawDataUrl, img, width: targetW, height: targetH, approxBytes: file.size };
    }
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const outMime = typeLower === 'image/webp' ? 'image/webp' : 'image/jpeg';
    const optimizedUrl = canvas.toDataURL(outMime, 0.86);
    const optimizedImg = await this.loadImageElement(optimizedUrl);
    const approxBytes = Math.round((optimizedUrl.length * 3) / 4);

    return {
      dataUrl: optimizedUrl,
      img: optimizedImg,
      width: targetW,
      height: targetH,
      approxBytes,
    };
  }

  async handleSmartImageSelection(file) {
    this.hideSmartError();
    document.getElementById('pkgScanResults')?.classList.add('hidden');
    document.getElementById('smartBulkResults')?.classList.add('hidden');
    document.getElementById('smartSaveResultBox')?.classList.add('hidden');

    this.setSmartStep(2);
    this.setLoadingState(true, 'Validating & optimizing photo on device...', 22);

    try {
      const prepared = await this.optimizeImageFile(file);
      this.smartImageDataUrl = prepared.dataUrl;
      this.smartImageElement = prepared.img;
      this.smartSubmissionId = null;

      const previewImg = document.getElementById('pkgScanPreview');
      const previewCard = document.getElementById('smartPreviewCard');
      const metaEl = document.getElementById('smartPreviewMeta');
      const dropzone = document.getElementById('pkgUploadDropzone');

      if (previewImg) {
        previewImg.src = prepared.dataUrl;
      }
      if (metaEl) {
        const kb = Math.max(1, Math.round(prepared.approxBytes / 1024));
        const modeLabel = this.smartMode === 'bulk_image' ? 'Multi-Product Mode' : 'Single Product Mode';
        metaEl.textContent = `${modeLabel} • ${prepared.width}×${prepared.height}px • ${kb} KB`;
      }
      if (previewCard) previewCard.classList.remove('hidden');
      if (dropzone) dropzone.classList.add('hidden');
      this.clearOverlayCanvas();

      await this.analyzeCurrentSmartImage();
    } catch (err) {
      this.setLoadingState(false);
      this.showSmartError('Invalid Image', err.message || 'Please choose a valid JPG, PNG, or WebP photo.');
      if (window.showToast) window.showToast(err.message || 'Invalid image file', 'warning');
    }
  }

  async analyzeCurrentSmartImage() {
    if (!this.smartImageDataUrl || this.isAnalyzing) return;
    this.isAnalyzing = true;
    this.hideSmartError();
    document.getElementById('pkgScanResults')?.classList.add('hidden');
    document.getElementById('smartBulkResults')?.classList.add('hidden');
    document.getElementById('smartSaveResultBox')?.classList.add('hidden');
    this.clearOverlayCanvas();

    this.setSmartStep(3);
    const label =
      this.smartMode === 'bulk_image'
        ? 'Detecting all products & bounding regions with AI Vision...'
        : 'Identifying product name, brand, weight & printed dates...';
    this.setLoadingState(true, label, 55);

    let progressTimer = setInterval(() => {
      const bar = document.getElementById('smartLoadingBar');
      const pct = document.getElementById('smartLoadingPct');
      if (!bar || !pct) return;
      const cur = parseFloat(bar.style.width) || 55;
      if (cur < 90) {
        const next = Math.min(90, cur + 7);
        bar.style.width = `${next}%`;
        pct.textContent = `${Math.round(next)}%`;
      }
    }, 600);

    try {
      const res = await fetch('/api/scan/smart/analyze', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': this.getCsrfToken(),
        },
        body: JSON.stringify({
          mode: this.smartMode,
          image: this.smartImageDataUrl,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Vision analysis failed (HTTP ${res.status})`);
      }

      this.setLoadingState(true, 'Preparing review screen...', 100);
      this.smartScanId = data.scan_id || null;
      this.smartSubmissionId = this.generateSubmissionId();
      this.smartLastFailedKeys.clear();

      const products = Array.isArray(data.products) ? data.products : [];
      if (products.length === 0) {
        this.showSmartError(
          'No Grocery Products Recognized',
          data.message || 'No grocery items were clearly detected. Try a brighter photo or enter details manually.'
        );
        this.setSmartStep(3);
        return;
      }

      if (this.smartMode === 'single_image') {
        const first = products[0];
        this.smartSingleCandidate = first;
        this.drawBoundingBoxes([first]);
        this.renderSingleReviewForm(first, data.message);
      } else {
        this.drawBoundingBoxes(products);
        this.smartBulkItems = products.map((p, idx) => this.prepareBulkItemState(p, idx));
        this.renderBulkReviewList();
      }
      this.setSmartStep(4);
    } catch (err) {
      console.error('[ScanManager] Smart scan error:', err);
      this.showSmartError('AI Vision Scan Failed', err.message || 'Unable to analyze this image right now.');
      if (window.showToast) window.showToast(err.message || 'Smart scan failed', 'danger');
    } finally {
      clearInterval(progressTimer);
      this.isAnalyzing = false;
      this.setLoadingState(false);
    }
  }

  clearOverlayCanvas() {
    const canvas = document.getElementById('smartOverlayCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    canvas.classList.add('hidden');
  }

  drawBoundingBoxes(products) {
    const canvas = document.getElementById('smartOverlayCanvas');
    const imgEl = document.getElementById('pkgScanPreview');
    if (!canvas || !imgEl) return;

    const boxed = products.filter((p) => p && p.bounding_box);
    if (boxed.length === 0) {
      this.clearOverlayCanvas();
      return;
    }

    const render = () => {
      const rect = imgEl.getBoundingClientRect();
      const parentRect = imgEl.parentElement?.getBoundingClientRect();
      if (!rect.width || !rect.height || !parentRect) return;

      canvas.width = parentRect.width;
      canvas.height = parentRect.height;
      const offsetX = rect.left - parentRect.left;
      const offsetY = rect.top - parentRect.top;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      products.forEach((p, idx) => {
        if (!p || !p.bounding_box) return;
        const b = p.bounding_box;
        const x = offsetX + b.x * rect.width;
        const y = offsetY + b.y * rect.height;
        const w = b.width * rect.width;
        const h = b.height * rect.height;

        const stroke = p.duplicate_info?.is_duplicate
          ? '#f59e0b'
          : p.needs_review
          ? '#fbbf24'
          : '#10b981';

        ctx.strokeStyle = stroke;
        ctx.lineWidth = 2;
        ctx.strokeRect(x, y, w, h);

        const label = `#${idx + 1}`;
        ctx.font = 'bold 11px sans-serif';
        const tw = ctx.measureText(label).width + 10;
        ctx.fillStyle = stroke;
        ctx.fillRect(x, Math.max(0, y - 18), tw, 18);
        ctx.fillStyle = '#0A0C0E';
        ctx.fillText(label, x + 5, Math.max(13, y - 5));
      });

      canvas.classList.remove('hidden');
    };

    if (imgEl.complete) {
      requestAnimationFrame(render);
    } else {
      imgEl.addEventListener('load', () => requestAnimationFrame(render), { once: true });
    }
  }

  cropThumbnailForBox(bbox) {
    if (!bbox || !this.smartImageElement) return null;
    try {
      const img = this.smartImageElement;
      const nw = img.naturalWidth || img.width;
      const nh = img.naturalHeight || img.height;
      if (!nw || !nh) return null;

      const sx = Math.max(0, Math.floor(bbox.x * nw));
      const sy = Math.max(0, Math.floor(bbox.y * nh));
      const sw = Math.max(8, Math.min(nw - sx, Math.ceil(bbox.width * nw)));
      const sh = Math.max(8, Math.min(nh - sy, Math.ceil(bbox.height * nh)));

      const outSize = 96;
      const scale = Math.min(outSize / sw, outSize / sh);
      const dw = Math.max(16, Math.round(sw * scale));
      const dh = Math.max(16, Math.round(sh * scale));

      const canvas = document.createElement('canvas');
      canvas.width = dw;
      canvas.height = dh;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh);
      return canvas.toDataURL('image/jpeg', 0.8);
    } catch {
      return null;
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // SINGLE PRODUCT REVIEW & CONFIRMATION
  // ─────────────────────────────────────────────────────────────────────────

  renderSingleReviewForm(candidate, statusText = '') {
    const panel = document.getElementById('pkgScanResults');
    if (!panel) return;

    const setVal = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.value = val !== null && val !== undefined ? String(val) : '';
    };

    setVal('pkgNameInput', candidate.name || '');
    setVal('pkgBrandInput', candidate.brand || '');
    setVal('pkgCategorySelect', SMART_CATEGORIES.includes(candidate.category) ? candidate.category : 'Pantry');
    setVal('pkgVariantInput', candidate.variant || '');
    setVal('pkgPackageSizeInput', candidate.package_size || '');
    setVal('pkgQuantityInput', candidate.visible_quantity || 1);
    setVal('pkgUnitSelect', SMART_UNITS.includes(candidate.unit) ? candidate.unit : 'pcs');
    setVal('pkgCostInput', '');
    setVal('pkgExpiryInput', candidate.expiry_date || '');
    setVal('pkgDateTypeSelect', candidate.date_type || (candidate.expiry_date ? 'expiry' : 'unknown'));
    setVal('pkgManufacturerInput', candidate.manufacturer || '');
    setVal('pkgMfgDateInput', candidate.mfg_date || '');
    setVal('pkgBatchInput', candidate.batch_no || '');
    setVal('pkgStoreInput', '');
    setVal('pkgPurchaseDateInput', '');

    // Confidence & review status
    const badge = document.getElementById('pkgConfidenceBadge');
    const level = (candidate.confidence_level || 'low').toLowerCase();
    const pct = Math.round((Number(candidate.confidence) || 0) * 100);
    if (badge) {
      badge.textContent = `${level.toUpperCase()} CONFIDENCE (${pct}%)`;
      badge.className = `font-mono tabular-nums px-2 py-0.5 rounded-md text-[10px] font-extrabold uppercase border ${
        level === 'high'
          ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/35'
          : level === 'medium'
          ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/35'
          : 'bg-rose-500/15 text-rose-800 dark:text-rose-300 border-rose-500/35'
      }`;
    }

    const reviewBadge = document.getElementById('smartSingleReviewBadge');
    if (reviewBadge) {
      if (candidate.needs_review) reviewBadge.classList.remove('hidden');
      else reviewBadge.classList.add('hidden');
    }

    const statusMsg = document.getElementById('pkgStatusMessage');
    if (statusMsg) {
      if (candidate.expiry_date) {
        statusMsg.innerHTML = `<span class="text-emerald-700 dark:text-emerald-300 font-bold">Readable Expiry: ${this.escapeHtml(candidate.expiry_date)}</span>`;
      } else {
        statusMsg.innerHTML = `<span class="text-amber-700 dark:text-amber-300 font-bold">Expiry not readable — enter manually if available</span>`;
      }
    }

    const reasonsBox = document.getElementById('smartSingleReviewReasons');
    const reasons = Array.isArray(candidate.review_reasons) ? candidate.review_reasons : [];
    if (reasonsBox) {
      if (reasons.length > 0) {
        reasonsBox.innerHTML = reasons.map((r) => `<div>&bull; ${this.escapeHtml(r)}</div>`).join('');
        reasonsBox.classList.remove('hidden');
      } else {
        reasonsBox.classList.add('hidden');
      }
    }

    // Duplicate detection banner
    const dupBox = document.getElementById('smartSingleDuplicateBox');
    const dupText = document.getElementById('smartSingleDupText');
    const dupAction = document.getElementById('smartSingleDupAction');
    const dupTarget = document.getElementById('smartSingleDupTarget');
    const existingMatches = candidate.duplicate_info?.existing_matches || [];

    if (dupBox && existingMatches.length > 0) {
      if (dupText) {
        dupText.textContent = `Possible duplicate: ${existingMatches.length} matching item${existingMatches.length > 1 ? 's' : ''} already in your pantry.`;
      }
      if (dupTarget) {
        dupTarget.innerHTML = existingMatches
          .map(
            (m) =>
              `<option value="${m.inventory_id}">${this.escapeHtml(m.name)}${m.brand ? ` (${this.escapeHtml(m.brand)})` : ''} — ${m.quantity} ${this.escapeHtml(m.unit)}${m.expiry_date ? ` · Exp ${this.escapeHtml(m.expiry_date)}` : ''}</option>`
          )
          .join('');
      }
      if (dupAction) dupAction.value = candidate.duplicate_info?.recommended_resolution || 'increase_quantity';
      dupBox.classList.remove('hidden');
    } else if (dupBox) {
      dupBox.classList.add('hidden');
    }

    // Optional physical label ingredients safety check
    if (candidate.ingredients_text) {
      this.analyzeScannedIngredients(candidate.name || 'Packaged Food', candidate.ingredients_text);
    } else {
      document.getElementById('pkgIngredientsAnalysisBox')?.classList.add('hidden');
    }

    panel.classList.remove('hidden');
  }

  async confirmSingleProduct() {
    if (this.isConfirming) return;

    const name = document.getElementById('pkgNameInput')?.value.trim() || '';
    const existingMatches = this.smartSingleCandidate?.duplicate_info?.existing_matches || [];
    const dupAction =
      existingMatches.length > 0
        ? document.getElementById('smartSingleDupAction')?.value || 'add_separate'
        : 'add_separate';
    const targetInvId =
      dupAction === 'increase_quantity'
        ? Number(document.getElementById('smartSingleDupTarget')?.value || existingMatches[0]?.inventory_id || 0) || null
        : null;

    if (dupAction !== 'ignore' && !name) {
      if (window.showToast) window.showToast('Please enter a product name before saving.', 'warning');
      return;
    }

    const qty = Number(document.getElementById('pkgQuantityInput')?.value || 1);
    if (dupAction !== 'ignore' && (!Number.isFinite(qty) || qty <= 0)) {
      if (window.showToast) window.showToast('Quantity must be greater than zero.', 'warning');
      return;
    }

    const itemPayload = {
      client_key: this.smartSingleCandidate?.temp_id || 'single_1',
      name,
      brand: document.getElementById('pkgBrandInput')?.value.trim() || null,
      category: document.getElementById('pkgCategorySelect')?.value || 'Pantry',
      variant: document.getElementById('pkgVariantInput')?.value.trim() || null,
      package_size: document.getElementById('pkgPackageSizeInput')?.value.trim() || null,
      manufacturer: document.getElementById('pkgManufacturerInput')?.value.trim() || null,
      quantity: qty,
      unit: document.getElementById('pkgUnitSelect')?.value || 'pcs',
      cost: Number(document.getElementById('pkgCostInput')?.value || 0) || 0,
      expiry_date: document.getElementById('pkgExpiryInput')?.value || null,
      date_type: document.getElementById('pkgDateTypeSelect')?.value || 'unknown',
      mfg_date: document.getElementById('pkgMfgDateInput')?.value || null,
      batch_no: document.getElementById('pkgBatchInput')?.value.trim() || null,
      store_name: document.getElementById('pkgStoreInput')?.value.trim() || null,
      purchase_date: document.getElementById('pkgPurchaseDateInput')?.value || null,
      confidence: this.smartSingleCandidate?.confidence ?? null,
      duplicate_action: dupAction,
      target_inventory_id: targetInvId,
      include: true,
    };

    const btn = document.getElementById('savePkgToKitchenBtn');
    this.isConfirming = true;
    if (btn) {
      btn.disabled = true;
      btn.classList.add('opacity-60');
    }

    try {
      const submissionId = this.smartSubmissionId || this.generateSubmissionId();
      this.smartSubmissionId = submissionId;

      const res = await fetch('/api/scan/smart/confirm', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': this.getCsrfToken(),
        },
        body: JSON.stringify({
          mode: 'single_image',
          scan_id: this.smartScanId,
          submission_id: submissionId,
          items: [itemPayload],
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok && !data.summary) {
        throw new Error(data.error || 'Failed to save scanned product.');
      }

      this.renderSaveResult(data);
      this.refreshKitchenInventory();
    } catch (err) {
      console.error('[ScanManager] Confirm single error:', err);
      if (window.showToast) window.showToast(err.message || 'Could not save product', 'danger');
    } finally {
      this.isConfirming = false;
      if (btn) {
        btn.disabled = false;
        btn.classList.remove('opacity-60');
      }
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // MULTI-PRODUCT BULK REVIEW & CONFIRMATION
  // ─────────────────────────────────────────────────────────────────────────

  prepareBulkItemState(candidate, idx) {
    const existingMatches = candidate.duplicate_info?.existing_matches || [];
    const defaultAction =
      existingMatches.length > 0
        ? candidate.duplicate_info?.recommended_resolution || 'increase_quantity'
        : 'add_separate';

    return {
      ...candidate,
      client_key: candidate.temp_id || `bulk_${idx + 1}`,
      name: candidate.name || '',
      brand: candidate.brand || '',
      category: SMART_CATEGORIES.includes(candidate.category) ? candidate.category : 'Pantry',
      variant: candidate.variant || '',
      package_size: candidate.package_size || '',
      quantity: candidate.visible_quantity || 1,
      unit: SMART_UNITS.includes(candidate.unit) ? candidate.unit : 'pcs',
      cost: '',
      expiry_date: candidate.expiry_date || '',
      mfg_date: candidate.mfg_date || '',
      batch_no: candidate.batch_no || '',
      manufacturer: candidate.manufacturer || '',
      include: true,
      expanded: false,
      thumbnail: this.cropThumbnailForBox(candidate.bounding_box),
      duplicate_action: defaultAction,
      target_inventory_id: existingMatches[0]?.inventory_id || null,
    };
  }

  updateBulkSummaryCounters() {
    const total = this.smartBulkItems.length;
    const selected = this.smartBulkItems.filter((it) => it.include).length;
    const excluded = total - selected;

    const detEl = document.getElementById('smartBulkDetectedCount');
    const selEl = document.getElementById('smartBulkSelectedCount');
    const excEl = document.getElementById('smartBulkExcludedCount');
    const confirmLabel = document.getElementById('smartBulkConfirmLabel');
    const confirmBtn = document.getElementById('smartBulkConfirmBtn');

    if (detEl) detEl.textContent = String(total);
    if (selEl) selEl.textContent = String(selected);
    if (excEl) excEl.textContent = String(excluded);
    if (confirmLabel) {
      confirmLabel.textContent = `Confirm & Save Selected Products (${selected})`;
    }
    if (confirmBtn) {
      confirmBtn.disabled = selected === 0;
      confirmBtn.classList.toggle('opacity-50', selected === 0);
    }
  }

  setAllBulkSelected(checked) {
    this.smartBulkItems.forEach((it) => {
      it.include = Boolean(checked);
    });
    this.renderBulkReviewList();
  }

  addManualBulkProduct() {
    const item = this.createEmptyCandidate();
    item.client_key = item.temp_id;
    item.quantity = 1;
    item.expanded = true;
    this.smartBulkItems.push(item);
    this.renderBulkReviewList();
  }

  removeBulkItem(index) {
    if (index < 0 || index >= this.smartBulkItems.length) return;
    this.smartBulkItems.splice(index, 1);
    this.renderBulkReviewList();
  }

  syncBulkItemFromDom(index, field, value) {
    const it = this.smartBulkItems[index];
    if (!it) return;
    if (field === 'include') {
      it.include = Boolean(value);
      this.updateBulkSummaryCounters();
      const card = document.querySelector(`[data-bulk-card="${index}"]`);
      if (card) card.classList.toggle('opacity-55', !it.include);
      return;
    }
    if (field === 'target_inventory_id') {
      it.target_inventory_id = Number(value) || null;
      return;
    }
    it[field] = value;
  }

  renderBulkReviewList() {
    const container = document.getElementById('smartBulkResults');
    const listEl = document.getElementById('smartBulkItemsList');
    if (!container || !listEl) return;

    if (this.smartBulkItems.length === 0) {
      listEl.innerHTML = `
        <div class="p-6 rounded-2xl bg-[var(--km-surface-2)] border border-[var(--km-border)] text-center text-xs text-[var(--km-text-muted)]">
          No items in this scan list. Click <strong>+ Add Missing</strong> to add products manually or scan another photo.
        </div>
      `;
      this.updateBulkSummaryCounters();
      container.classList.remove('hidden');
      return;
    }

    listEl.innerHTML = this.smartBulkItems
      .map((it, idx) => {
        const level = (it.confidence_level || 'medium').toLowerCase();
        const pct = Math.round((Number(it.confidence) || 0) * 100);
        const confClass =
          level === 'high'
            ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/35'
            : level === 'medium'
            ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/35'
            : 'bg-rose-500/15 text-rose-800 dark:text-rose-300 border-rose-500/35';

        const dup = it.duplicate_info || {};
        const existingMatches = dup.existing_matches || [];
        const isInImageDup = dup.kind === 'in_image' || dup.kind === 'both';
        const hasExistingDup = existingMatches.length > 0;
        const failedHighlight = this.smartLastFailedKeys.has(it.client_key)
          ? 'border-rose-500/70 bg-rose-500/8'
          : 'border-[var(--km-border)] bg-[var(--km-surface-2)]/70';

        const thumbHtml = it.thumbnail
          ? `<img src="${it.thumbnail}" alt="Product #${idx + 1}" class="w-12 h-12 rounded-xl object-cover border border-[var(--km-border)] shrink-0 bg-black/20">`
          : `<div class="w-12 h-12 rounded-xl bg-[var(--km-surface)] border border-[var(--km-border)] flex items-center justify-center text-xs font-extrabold font-mono text-emerald-700 dark:text-emerald-300 shrink-0">#${idx + 1}</div>`;

        const dupHtml =
          isInImageDup || hasExistingDup
            ? `
          <div class="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/35 space-y-2">
            <div class="text-[11px] font-bold text-amber-800 dark:text-amber-300">
              ${
                hasExistingDup && isInImageDup
                  ? `Duplicate detected: ${dup.in_image_count} similar items in this photo &amp; already in your pantry.`
                  : hasExistingDup
                  ? `Already in your pantry (${existingMatches[0].quantity} ${this.escapeHtml(existingMatches[0].unit)}). Choose how to handle:`
                  : `Repeated in this photo (${dup.in_image_count} identical units detected). Keep separate or ignore:`
              }
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <select data-bulk-idx="${idx}" data-bulk-field="duplicate_action" class="smart-bulk-field w-full px-2 py-1.5 rounded-lg bg-[var(--km-surface)] border border-[var(--km-border)] text-[11px] font-semibold text-[var(--km-text)]">
                ${
                  hasExistingDup
                    ? `<option value="increase_quantity" ${it.duplicate_action === 'increase_quantity' ? 'selected' : ''}>Increase existing pantry qty</option>`
                    : ''
                }
                <option value="add_separate" ${it.duplicate_action === 'add_separate' ? 'selected' : ''}>Add as separate entry</option>
                <option value="ignore" ${it.duplicate_action === 'ignore' ? 'selected' : ''}>Ignore duplicate</option>
              </select>
              ${
                hasExistingDup
                  ? `<select data-bulk-idx="${idx}" data-bulk-field="target_inventory_id" class="smart-bulk-field w-full px-2 py-1.5 rounded-lg bg-[var(--km-surface)] border border-[var(--km-border)] text-[11px] text-[var(--km-text)]">
                      ${existingMatches
                        .map(
                          (m) =>
                            `<option value="${m.inventory_id}" ${Number(it.target_inventory_id) === Number(m.inventory_id) ? 'selected' : ''}>${this.escapeHtml(m.name)}${m.brand ? ` (${this.escapeHtml(m.brand)})` : ''} · ${m.quantity} ${this.escapeHtml(m.unit)}</option>`
                        )
                        .join('')}
                    </select>`
                  : `<div class="text-[10px] text-[var(--km-text-muted)] self-center">Tip: Keep both if you bought multiple packs.</div>`
              }
            </div>
          </div>`
            : '';

        return `
          <div data-bulk-card="${idx}" class="p-3 rounded-2xl border ${failedHighlight} space-y-2.5 transition-opacity ${it.include ? '' : 'opacity-55'}">
            <div class="flex items-start gap-2.5">
              <input type="checkbox" data-bulk-idx="${idx}" data-bulk-field="include" ${it.include ? 'checked' : ''}
                class="smart-bulk-check mt-1 w-4 h-4 accent-emerald-500 rounded cursor-pointer shrink-0" aria-label="Include product #${idx + 1}">
              ${thumbHtml}
              <div class="flex-1 min-w-0 space-y-1.5">
                <div class="flex flex-wrap items-center justify-between gap-1.5">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <span class="text-[10px] font-extrabold text-[var(--km-text-muted)] uppercase">Item #${idx + 1}</span>
                    ${
                      it.is_manual
                        ? `<span class="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/30">Manual</span>`
                        : `<span class="font-mono tabular-nums px-1.5 py-0.5 rounded-md text-[10px] font-extrabold uppercase border ${confClass}">${level} ${pct}%</span>`
                    }
                    ${
                      it.needs_review
                        ? `<span class="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30">Review</span>`
                        : ''
                    }
                  </div>
                  <button type="button" data-remove-idx="${idx}" class="smart-bulk-remove px-2 py-0.5 rounded-lg text-[11px] font-bold text-rose-700 dark:text-rose-300 hover:bg-rose-500/15 transition-colors" title="Remove detection">
                    Remove
                  </button>
                </div>

                <!-- Row 1: Name & Brand -->
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <label class="block text-[9px] font-bold text-[var(--km-text-muted)] uppercase mb-0.5">Product Name *</label>
                    <input type="text" data-bulk-idx="${idx}" data-bulk-field="name" value="${this.escapeHtml(it.name)}" placeholder="Enter product name"
                      class="smart-bulk-field w-full px-2.5 py-1.5 rounded-lg bg-[var(--km-surface)] border border-[var(--km-border)] text-xs font-semibold text-[var(--km-text)]">
                  </div>
                  <div>
                    <label class="block text-[9px] font-bold text-[var(--km-text-muted)] uppercase mb-0.5">Brand</label>
                    <input type="text" data-bulk-idx="${idx}" data-bulk-field="brand" value="${this.escapeHtml(it.brand)}" placeholder="Brand (optional)"
                      class="smart-bulk-field w-full px-2.5 py-1.5 rounded-lg bg-[var(--km-surface)] border border-[var(--km-border)] text-xs text-[var(--km-text)]">
                  </div>
                </div>

                <!-- Row 2: Category, Package Size, Variant -->
                <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div>
                    <label class="block text-[9px] font-bold text-[var(--km-text-muted)] uppercase mb-0.5">Category</label>
                    <select data-bulk-idx="${idx}" data-bulk-field="category" class="smart-bulk-field w-full px-2 py-1.5 rounded-lg bg-[var(--km-surface)] border border-[var(--km-border)] text-xs text-[var(--km-text)]">
                      ${SMART_CATEGORIES.map((c) => `<option value="${c}" ${c === it.category ? 'selected' : ''}>${c}</option>`).join('')}
                    </select>
                  </div>
                  <div>
                    <label class="block text-[9px] font-bold text-[var(--km-text-muted)] uppercase mb-0.5">Package Size</label>
                    <input type="text" data-bulk-idx="${idx}" data-bulk-field="package_size" value="${this.escapeHtml(it.package_size)}" placeholder="e.g. 500g, 1L"
                      class="smart-bulk-field w-full px-2 py-1.5 rounded-lg bg-[var(--km-surface)] border border-[var(--km-border)] text-xs text-[var(--km-text)]">
                  </div>
                  <div>
                    <label class="block text-[9px] font-bold text-[var(--km-text-muted)] uppercase mb-0.5">Variant</label>
                    <input type="text" data-bulk-idx="${idx}" data-bulk-field="variant" value="${this.escapeHtml(it.variant)}" placeholder="Flavour / type"
                      class="smart-bulk-field w-full px-2 py-1.5 rounded-lg bg-[var(--km-surface)] border border-[var(--km-border)] text-xs text-[var(--km-text)]">
                  </div>
                </div>

                <!-- Row 3: Qty, Unit, Price, Expiry Date -->
                <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div>
                    <label class="block text-[9px] font-bold text-[var(--km-text-muted)] uppercase mb-0.5">Qty *</label>
                    <input type="number" step="0.5" min="0.1" data-bulk-idx="${idx}" data-bulk-field="quantity" value="${this.escapeHtml(it.quantity)}"
                      class="smart-bulk-field w-full px-2 py-1.5 rounded-lg bg-[var(--km-surface)] border border-[var(--km-border)] text-xs font-mono text-center text-[var(--km-text)]">
                  </div>
                  <div>
                    <label class="block text-[9px] font-bold text-[var(--km-text-muted)] uppercase mb-0.5">Unit</label>
                    <select data-bulk-idx="${idx}" data-bulk-field="unit" class="smart-bulk-field w-full px-2 py-1.5 rounded-lg bg-[var(--km-surface)] border border-[var(--km-border)] text-xs text-[var(--km-text)]">
                      ${SMART_UNITS.map((u) => `<option value="${u}" ${u === it.unit ? 'selected' : ''}>${u}</option>`).join('')}
                    </select>
                  </div>
                  <div>
                    <label class="block text-[9px] font-bold text-[var(--km-text-muted)] uppercase mb-0.5">Price (₹)</label>
                    <input type="number" step="0.5" min="0" data-bulk-idx="${idx}" data-bulk-field="cost" value="${this.escapeHtml(it.cost)}" placeholder="0"
                      class="smart-bulk-field w-full px-2 py-1.5 rounded-lg bg-[var(--km-surface)] border border-[var(--km-border)] text-xs font-mono tabular-nums text-right text-teal-700 dark:text-teal-300 font-bold">
                  </div>
                  <div>
                    <label class="block text-[9px] font-bold text-[var(--km-text-muted)] uppercase mb-0.5">Expiry Date</label>
                    <input type="date" data-bulk-idx="${idx}" data-bulk-field="expiry_date" value="${this.escapeHtml(it.expiry_date)}"
                      class="smart-bulk-field w-full px-2 py-1.5 rounded-lg bg-[var(--km-surface)] border border-[var(--km-border)] text-xs font-mono text-[var(--km-text)]">
                  </div>
                </div>

                ${dupHtml}
              </div>
            </div>
          </div>
        `;
      })
      .join('');

    // Wire dynamic handlers cleanly
    listEl.querySelectorAll('.smart-bulk-check').forEach((cb) => {
      cb.addEventListener('change', (e) => {
        const idx = Number(e.target.getAttribute('data-bulk-idx'));
        this.syncBulkItemFromDom(idx, 'include', e.target.checked);
      });
    });

    listEl.querySelectorAll('.smart-bulk-field').forEach((input) => {
      const evt = input.tagName === 'SELECT' ? 'change' : 'input';
      input.addEventListener(evt, (e) => {
        const idx = Number(e.target.getAttribute('data-bulk-idx'));
        const field = e.target.getAttribute('data-bulk-field');
        this.syncBulkItemFromDom(idx, field, e.target.value);
      });
    });

    listEl.querySelectorAll('.smart-bulk-remove').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const idx = Number(e.currentTarget.getAttribute('data-remove-idx'));
        this.removeBulkItem(idx);
      });
    });

    this.updateBulkSummaryCounters();
    container.classList.remove('hidden');
  }

  async confirmBulkProducts() {
    if (this.isConfirming) return;

    const selectedItems = this.smartBulkItems.filter((it) => it.include);
    if (selectedItems.length === 0) {
      if (window.showToast) window.showToast('Select at least one product to save.', 'warning');
      return;
    }

    const defaultStore = document.getElementById('smartBulkStoreInput')?.value.trim() || null;
    const defaultPurchaseDate = document.getElementById('smartBulkPurchaseDateInput')?.value || null;

    const payloadItems = this.smartBulkItems.map((it) => ({
      client_key: it.client_key,
      include: Boolean(it.include),
      name: String(it.name || '').trim(),
      brand: String(it.brand || '').trim() || null,
      category: it.category || 'Pantry',
      variant: String(it.variant || '').trim() || null,
      package_size: String(it.package_size || '').trim() || null,
      manufacturer: String(it.manufacturer || '').trim() || null,
      quantity: Number(it.quantity),
      unit: it.unit || 'pcs',
      cost: it.cost !== '' && it.cost !== null && it.cost !== undefined ? Number(it.cost) : 0,
      expiry_date: it.expiry_date || null,
      mfg_date: it.mfg_date || null,
      batch_no: it.batch_no || null,
      date_type: it.expiry_date ? it.date_type || 'expiry' : 'unknown',
      confidence: it.confidence ?? null,
      duplicate_action: it.duplicate_action || 'add_separate',
      target_inventory_id: it.duplicate_action === 'increase_quantity' ? it.target_inventory_id : null,
    }));

    const btn = document.getElementById('smartBulkConfirmBtn');
    this.isConfirming = true;
    if (btn) {
      btn.disabled = true;
      btn.classList.add('opacity-60');
    }

    try {
      const submissionId = this.smartSubmissionId || this.generateSubmissionId();
      this.smartSubmissionId = submissionId;

      const res = await fetch('/api/scan/smart/confirm', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': this.getCsrfToken(),
        },
        body: JSON.stringify({
          mode: 'bulk_image',
          scan_id: this.smartScanId,
          submission_id: submissionId,
          store_name: defaultStore,
          purchase_date: defaultPurchaseDate,
          items: payloadItems,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok && !data.summary) {
        throw new Error(data.error || 'Bulk save failed.');
      }

      this.renderSaveResult(data);
      this.refreshKitchenInventory();
    } catch (err) {
      console.error('[ScanManager] Bulk confirm error:', err);
      if (window.showToast) window.showToast(err.message || 'Bulk save failed', 'danger');
    } finally {
      this.isConfirming = false;
      if (btn) {
        btn.disabled = false;
        btn.classList.remove('opacity-60');
      }
    }
  }

  renderSaveResult(data) {
    const box = document.getElementById('smartSaveResultBox');
    const titleEl = document.getElementById('smartSaveResultTitle');
    const badgeEl = document.getElementById('smartSaveResultBadge');
    const detailsEl = document.getElementById('smartSaveResultDetails');
    const retryFailedBtn = document.getElementById('smartRetryFailedBtn');
    if (!box || !detailsEl) return;

    const summary = data.summary || {};
    const added = Array.isArray(data.added) ? data.added : [];
    const updated = Array.isArray(data.updated) ? data.updated : [];
    const skipped = Array.isArray(data.skipped) ? data.skipped : [];
    const failed = Array.isArray(data.failed) ? data.failed : [];

    this.smartLastFailedKeys = new Set(failed.map((f) => f.client_key));

    const savedTotal = added.length + updated.length;
    if (titleEl) {
      if (failed.length > 0 && savedTotal > 0) {
        titleEl.textContent = `Partial Save: ${savedTotal} Saved, ${failed.length} Failed`;
      } else if (failed.length > 0) {
        titleEl.textContent = `Save Failed (${failed.length} item${failed.length > 1 ? 's' : ''} need fixes)`;
      } else {
        titleEl.textContent = `Saved ${savedTotal} Product${savedTotal === 1 ? '' : 's'} to My Kitchen`;
      }
    }

    if (badgeEl) {
      if (failed.length > 0) {
        badgeEl.textContent = savedTotal > 0 ? 'Partial Failure' : 'Needs Fix';
        badgeEl.className =
          'px-2 py-0.5 rounded-md text-[10px] font-extrabold uppercase bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/40';
      } else {
        badgeEl.textContent = data.idempotent_replay ? 'Already Saved' : 'Saved';
        badgeEl.className =
          'px-2 py-0.5 rounded-md text-[10px] font-extrabold uppercase bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-500/30';
      }
    }

    let html = `
      <div class="grid grid-cols-4 gap-2 text-center">
        <div class="p-2 rounded-xl bg-[var(--km-surface)] border border-[var(--km-border)]">
          <div class="font-mono tabular-nums font-extrabold text-sm text-emerald-700 dark:text-emerald-300">${summary.added || 0}</div>
          <div class="text-[10px] text-[var(--km-text-muted)]">Added</div>
        </div>
        <div class="p-2 rounded-xl bg-[var(--km-surface)] border border-[var(--km-border)]">
          <div class="font-mono tabular-nums font-extrabold text-sm text-teal-700 dark:text-teal-300">${summary.updated || 0}</div>
          <div class="text-[10px] text-[var(--km-text-muted)]">Merged</div>
        </div>
        <div class="p-2 rounded-xl bg-[var(--km-surface)] border border-[var(--km-border)]">
          <div class="font-mono tabular-nums font-extrabold text-sm text-[var(--km-text-muted)]">${summary.skipped || 0}</div>
          <div class="text-[10px] text-[var(--km-text-muted)]">Skipped</div>
        </div>
        <div class="p-2 rounded-xl bg-[var(--km-surface)] border border-[var(--km-border)]">
          <div class="font-mono tabular-nums font-extrabold text-sm text-rose-700 dark:text-rose-300">${summary.failed || 0}</div>
          <div class="text-[10px] text-[var(--km-text-muted)]">Failed</div>
        </div>
      </div>
    `;

    if (added.length > 0) {
      html += `
        <div class="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 space-y-1">
          <div class="text-[10px] font-extrabold uppercase text-emerald-800 dark:text-emerald-300">Added to Pantry</div>
          ${added
            .map(
              (a) =>
                `<div class="text-[11px] text-[var(--km-text)]">&check; ${this.escapeHtml(a.name)}${a.brand ? ` (${this.escapeHtml(a.brand)})` : ''} — <span class="font-mono tabular-nums">${a.quantity} ${this.escapeHtml(a.unit)}</span></div>`
            )
            .join('')}
        </div>
      `;
    }

    if (updated.length > 0) {
      html += `
        <div class="p-2.5 rounded-xl bg-teal-500/10 border border-teal-500/25 space-y-1">
          <div class="text-[10px] font-extrabold uppercase text-teal-800 dark:text-teal-300">Existing Quantity Increased</div>
          ${updated
            .map(
              (u) =>
                `<div class="text-[11px] text-[var(--km-text)]">&uarr; ${this.escapeHtml(u.name)} — now <span class="font-mono tabular-nums">${u.quantity} ${this.escapeHtml(u.unit)}</span></div>`
            )
            .join('')}
        </div>
      `;
    }

    if (failed.length > 0) {
      html += `
        <div class="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/35 space-y-1">
          <div class="text-[10px] font-extrabold uppercase text-rose-800 dark:text-rose-300">Failed Items (Not Saved)</div>
          ${failed
            .map(
              (f) =>
                `<div class="text-[11px] text-rose-800 dark:text-rose-200">&times; <strong>${this.escapeHtml(f.name)}</strong>: ${this.escapeHtml(f.error)}</div>`
            )
            .join('')}
        </div>
      `;
    }

    if (skipped.length > 0) {
      html += `
        <div class="text-[11px] text-[var(--km-text-muted)]">
          Skipped: ${skipped.map((s) => `${this.escapeHtml(s.name)} (${this.escapeHtml(s.reason)})`).join(', ')}
        </div>
      `;
    }

    detailsEl.innerHTML = html;

    if (retryFailedBtn) {
      if (failed.length > 0) retryFailedBtn.classList.remove('hidden');
      else retryFailedBtn.classList.add('hidden');
    }

    document.getElementById('pkgScanResults')?.classList.add('hidden');
    document.getElementById('smartBulkResults')?.classList.add('hidden');
    box.classList.remove('hidden');

    if (window.showToast) {
      if (failed.length > 0 && savedTotal > 0) {
        window.showToast(`Saved ${savedTotal} items, ${failed.length} failed — fix and retry.`, 'warning');
      } else if (failed.length > 0) {
        window.showToast(`${failed.length} item(s) could not be saved. Review errors.`, 'danger');
      } else if (savedTotal > 0) {
        window.showToast(`Saved ${savedTotal} product${savedTotal > 1 ? 's' : ''} to My Kitchen!`, 'success');
      }
    }
  }

  openFailedItemsForRetry() {
    document.getElementById('smartSaveResultBox')?.classList.add('hidden');
    if (this.smartMode === 'bulk_image') {
      // Keep only failed items visible/checked for retry under the same submission_id
      if (this.smartLastFailedKeys.size > 0) {
        this.smartBulkItems = this.smartBulkItems.filter((it) => this.smartLastFailedKeys.has(it.client_key));
      }
      this.renderBulkReviewList();
    } else {
      document.getElementById('pkgScanResults')?.classList.remove('hidden');
    }
  }

  refreshKitchenInventory() {
    if (typeof window.loadInventory === 'function') {
      window.loadInventory();
    }
    if (window.app && typeof window.app.loadInventory === 'function') {
      window.app.loadInventory();
    }
    window.dispatchEvent(new CustomEvent('km:inventory-updated'));
  }

  // ─────────────────────────────────────────────────────────────────────────
  // PHYSICAL PACKAGE INGREDIENT SAFETY ANALYSIS
  // ─────────────────────────────────────────────────────────────────────────

  async analyzeScannedIngredients(productName, ingredientsText) {
    const ingBox = document.getElementById('pkgIngredientsAnalysisBox');
    if (!ingBox) return;

    try {
      const res = await fetch('/api/scan/analyze-ingredients', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': this.getCsrfToken(),
        },
        body: JSON.stringify({
          product_name: productName || 'Packaged Product',
          ingredients_text: ingredientsText,
        }),
      });

      if (!res.ok) return;
      const analysis = await res.json();

      let alertsHtml = '';
      const health = analysis.health_check || {};
      const allergies = health.allergy_alerts || [];
      const conditions = health.condition_alerts || [];

      if (allergies.length > 0) {
        alertsHtml += `<div class="p-2.5 rounded-xl bg-rose-500/12 border border-rose-500/40 text-rose-800 dark:text-rose-200 text-xs font-semibold">
          Allergen Detected: ${allergies.map((a) => this.escapeHtml(a.matches)).join(', ')}
        </div>`;
      }

      if (conditions.length > 0) {
        alertsHtml += `<div class="p-2.5 rounded-xl bg-amber-500/12 border border-amber-500/40 text-amber-800 dark:text-amber-200 text-xs font-semibold">
          Health Condition Notice: ${conditions.map((c) => this.escapeHtml(c.ingredient)).join(', ')}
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

  // ─────────────────────────────────────────────────────────────────────────
  // RECEIPT / BILL OCR (PRESERVED)
  // ─────────────────────────────────────────────────────────────────────────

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
      const res = await fetch('/api/scan/bill', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': this.getCsrfToken(),
        },
        body: JSON.stringify({ image: b64 }),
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
              ${['Produce', 'Vegetables', 'Fruits', 'Dairy', 'Bakery', 'Pantry', 'Spices', 'Snacks', 'Beverages', 'Frozen', 'Meat & Eggs', 'General']
                .map((c) => `<option value="${c}" ${c === (it.category || 'General') ? 'selected' : ''}>${c}</option>`)
                .join('')}
            </select>
          </td>
          <td class="py-2.5 pr-2 w-20">
            <input type="number" step="0.5" min="0.1" value="${Number(it.quantity || 1.0)}" class="rct-item-qty w-full px-2 py-1.5 rounded-lg bg-[var(--km-surface-2)] border border-[var(--km-border)] text-xs text-center text-[var(--km-text)]">
          </td>
          <td class="py-2.5 pr-2 w-24">
            <input type="number" step="0.5" min="0" value="${Number(it.price || 0.0)}" class="rct-item-price w-full px-2 py-1.5 rounded-lg bg-[var(--km-surface-2)] border border-[var(--km-border)] text-xs font-mono tabular-nums text-right font-bold text-teal-700 dark:text-teal-300">
          </td>
          <td class="py-2.5 text-center w-10">
            <button type="button" onclick="window.scanManager.removeReceiptRow(${idx})" class="text-rose-700 dark:text-rose-300 hover:underline font-bold text-sm" title="Remove">&times;</button>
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

    rows.forEach((row) => {
      const name = row.querySelector('.rct-item-name')?.value.trim();
      const category = row.querySelector('.rct-item-cat')?.value || 'General';
      const quantity = parseFloat(row.querySelector('.rct-item-qty')?.value || '1.0');
      const price = parseFloat(row.querySelector('.rct-item-price')?.value || '0.0');

      if (name) {
        confirmedItems.push({
          name,
          category,
          quantity,
          unit: 'pcs',
          price,
          expiry_date: null,
          date_type: 'unknown',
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
      const res = await fetch('/api/scan/bill/confirm', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': this.getCsrfToken(),
        },
        body: JSON.stringify({
          items: confirmedItems,
          store_name,
          purchase_date,
        }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to confirm receipt items');
      }

      const data = await res.json();
      if (window.showToast) {
        window.showToast(
          `Added ${data.added_count || confirmedItems.length} items to My Kitchen with purchase prices recorded!`,
          'success'
        );
      }
      if (window.closeModal) window.closeModal('addFoodModal');
      this.refreshKitchenInventory();
    } catch (e) {
      console.error('[ScanManager] Receipt confirm error:', e);
      if (window.showToast) window.showToast(e.message || 'Error confirming receipt items', 'danger');
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // SCAN HISTORY & WRONG DATA REPORT (PRESERVED)
  // ─────────────────────────────────────────────────────────────────────────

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
            No past scans registered yet. Use the Smart Scanner or Receipt OCR to view historical records here.
          </div>
        `;
        return;
      }

      let html = '';
      history.forEach((item) => {
        const score = item.health_score !== null && item.health_score !== undefined ? `${item.health_score}/10` : null;
        html += `
          <div class="p-3 rounded-2xl bg-[var(--km-surface-2)] border border-[var(--km-border)] flex items-center justify-between gap-3 text-xs">
            <div>
              <div class="font-extrabold text-[var(--km-text)]">${this.escapeHtml(item.product_name || 'Scanned Item')}</div>
              <div class="text-[11px] text-[var(--km-text-muted)] mt-0.5">${this.escapeHtml(item.brand || 'Smart Scan')} &bull; Scanned ${this.escapeHtml(item.scanned_at || '')}</div>
            </div>
            <div class="text-right">
              ${
                score
                  ? `<span class="font-mono tabular-nums px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-500/30">Score: ${this.escapeHtml(score)}</span>`
                  : `<span class="px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-500/30">Vision Scan</span>`
              }
              <div class="text-[10px] text-[var(--km-text-muted)] mt-1">${this.escapeHtml(item.verdict || 'Recorded')}</div>
            </div>
          </div>
        `;
      });
      listEl.innerHTML = html;
    } catch (e) {
      console.error('[ScanManager] History error:', e);
      listEl.innerHTML = `<div class="py-4 text-center text-xs text-rose-700 dark:text-rose-300">Failed to load history</div>`;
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
      const res = await fetch('/api/scan/report-wrong-data', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': this.getCsrfToken(),
        },
        body: JSON.stringify({ barcode, product_name, correction }),
      });

      if (!res.ok) throw new Error('Failed to submit report');
      const data = await res.json();
      if (window.showToast) window.showToast(data.message || 'Report submitted successfully.', 'success');

      if (document.getElementById('reportProductName')) document.getElementById('reportProductName').value = '';
      if (document.getElementById('reportCorrection')) document.getElementById('reportCorrection').value = '';
    } catch (e) {
      console.error('[ScanManager] Report error:', e);
      if (window.showToast) window.showToast('Error submitting inaccuracy report', 'danger');
    }
  }
}

// Global Tab Switcher for Scan & Lookup Modal
window.switchScanTab = function (tabName) {
  const tabs = ['lookup', 'manual', 'package', 'receipt', 'history'];
  tabs.forEach((t) => {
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
        btn.className =
          'flex-1 py-2 px-2 rounded-xl transition-all bg-[var(--km-surface)] text-emerald-600 dark:text-emerald-400 border border-[var(--km-border)] shadow-xs whitespace-nowrap';
      } else {
        btn.className =
          'flex-1 py-2 px-2 rounded-xl transition-all text-[var(--km-text-muted)] hover:text-[var(--km-text)] whitespace-nowrap';
      }
    }
  });

  if (tabName === 'history' && window.scanManager) {
    window.scanManager.loadScanHistory();
  }
};

function initScanManager() {
  if (document.getElementById('pane-package')) {
    window.scanManager = new ScanManager();
  }
}

document.addEventListener('DOMContentLoaded', initScanManager);
document.addEventListener('km:pageloaded', initScanManager);

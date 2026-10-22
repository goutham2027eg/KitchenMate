/**
 * Kitchen Mate v2 - AI Chef Inheritance (Family Recipes)
 * Spoken Voice Capture, AI Recipe Structuring & Heritage Recipe Vault
 */

if (typeof window.FamilyRecipeManager === 'undefined') {
window.FamilyRecipeManager = class FamilyRecipeManager {
  constructor() {
    this.recognition = null;
    this.mediaRecorder = null;
    this.audioChunks = [];
    this.isRecording = false;
    this.recordTimer = null;
    this.recordSeconds = 0;
    this.fullTranscript = '';
    this.selectedPerson = 'Amma';
    this.selectedLanguage = 'en-IN';
    this.recipesList = [];
    this.activeFilter = 'all';
    this.searchQuery = '';

    this.init();
  }

  init() {
    // Determine current page context
    if (document.getElementById('recipeGrid')) {
      this.initRecipeListPage();
    }
    if (document.getElementById('masterRecordBtn')) {
      this.initRecordingStudioPage();
    }
    let recipeId = window.currentRecipeId;
    if (!recipeId) {
      const match = window.location.pathname.match(/\/recipe[s]?\/(\d+)/);
      if (match) recipeId = parseInt(match[1], 10);
    }
    if (recipeId && document.getElementById('recipeTitle')) {
      this.initRecipeDetailPage(recipeId);
    }
  }

  // ═══════════════════════════════════════════════════════
  // 1. RECIPE LIST PAGE (/recipes)
  // ═══════════════════════════════════════════════════════

  initRecipeListPage() {
    this.loadRecipes();

    // Filter tabs
    document.querySelectorAll('.recipe-filter-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.recipe-filter-tab').forEach(b => {
          b.className = 'recipe-filter-tab px-4 py-2 rounded-xl text-xs font-semibold bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300 hover:bg-stone-200 transition-all';
        });
        btn.className = 'recipe-filter-tab px-4 py-2 rounded-xl text-xs font-bold transition-all bg-amber-600 text-white shadow-sm';
        this.activeFilter = btn.getAttribute('data-filter') || 'all';
        this.renderRecipeGrid();
      });
    });

    // Search filter input with smooth debounce
    const searchInput = document.getElementById('recipeSearchInput');
    if (searchInput) {
      let searchTimer = null;
      searchInput.addEventListener('input', (e) => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
          this.searchQuery = e.target.value.toLowerCase().trim();
          this.renderRecipeGrid();
        }, 120);
      });
    }
  }

  async loadRecipes() {
    const grid = document.getElementById('recipeGrid');
    if (grid) {
      grid.innerHTML = `
        <div class="skeleton h-64 rounded-3xl"></div>
        <div class="skeleton h-64 rounded-3xl"></div>
        <div class="skeleton h-64 rounded-3xl"></div>
      `;
    }
    try {
      const res = await fetch('/api/recipes');
      if (!res.ok) throw new Error('Failed to fetch recipes');
      this.recipesList = await res.json();
      this.renderRecipeGrid();
      this.renderRecipeCharts();
    } catch (err) {
      console.error('Error loading family recipes:', err);
      window.showToast?.('Unable to load family recipes', 'error');
    }
  }

  renderRecipeCharts() {
    if (!window.KMVisuals || !document.getElementById('chartRecipesContributors')) return;
    const recipes = this.recipesList || [];
    if (!recipes.length) return;

    // Contributors
    const pMap = {};
    recipes.forEach(r => {
      const p = r.source_person || 'Amma';
      pMap[p] = (pMap[p] || 0) + 1;
    });

    KMVisuals.createDonutChart('chartRecipesContributors', {
      labels: Object.keys(pMap),
      data: Object.values(pMap),
      colors: [KMVisuals.PALETTE.insight, KMVisuals.PALETTE.warning, KMVisuals.PALETTE.positive, KMVisuals.PALETTE.teal],
      unit: 'recipes'
    });

    // Cook Time Brackets
    const timeMap = {
      'Quick (<15m)': 0,
      'Comfort (15-30m)': 0,
      'Slow Feast (>30m)': 0
    };

    recipes.forEach(r => {
      const ct = parseInt(r.cook_time || r.cooking_time_minutes || 20, 10);
      if (ct <= 15) timeMap['Quick (<15m)']++;
      else if (ct <= 30) timeMap['Comfort (15-30m)']++;
      else timeMap['Slow Feast (>30m)']++;
    });

    KMVisuals.createBarChart('chartRecipesCookTime', {
      labels: Object.keys(timeMap),
      data: Object.values(timeMap),
      colors: [KMVisuals.PALETTE.positive, KMVisuals.PALETTE.warning, KMVisuals.PALETTE.urgent],
      datasetLabel: 'Recipes'
    });
  }

  renderRecipeGrid() {
    const grid = document.getElementById('recipeGrid');
    const emptyState = document.getElementById('recipeEmptyState');
    const badge = document.getElementById('recipeCountBadge');
    if (!grid) return;

    let filtered = this.recipesList.filter(r => {
      const person = (r.source_person || 'Amma').toLowerCase();
      const cat = (r.category || '').toLowerCase();
      const occ = (r.occasion || '').toLowerCase();
      const name = (r.recipe_name || r.title || '').toLowerCase();
      const ings = JSON.stringify(r.ingredients || []).toLowerCase();

      // Filter tab check
      if (this.activeFilter !== 'all') {
        const filterVal = this.activeFilter.toLowerCase();
        if (filterVal === 'amma' && person !== 'amma') return false;
        if (filterVal === 'paati' && person !== 'paati') return false;
        if (filterVal === 'appa' && person !== 'appa') return false;
        if (filterVal === 'festival' && !occ.includes('festival') && !cat.includes('festival')) return false;
        if (filterVal === 'daily' && !occ.includes('daily') && !cat.includes('daily')) return false;
      }

      // Search query check
      if (this.searchQuery) {
        return name.includes(this.searchQuery) || ings.includes(this.searchQuery) || cat.includes(this.searchQuery);
      }

      return true;
    });

    if (badge && window.countUp) {
      window.countUp(badge, filtered.length);
    } else if (badge) {
      badge.textContent = filtered.length;
    }

    if (filtered.length === 0) {
      grid.innerHTML = '';
      if (emptyState) emptyState.classList.remove('hidden');
      return;
    }

    if (emptyState) emptyState.classList.add('hidden');

    grid.innerHTML = filtered.map((r, index) => {
      const person = r.source_person || 'Amma';
      const personEmoji = person.toLowerCase() === 'paati' ? '👵' : person.toLowerCase() === 'appa' ? '👨' : '👩';
      const name = r.recipe_name || r.title || 'Family Special';
      const time = r.cooking_time_minutes || r.cook_time || 20;
      const diff = r.difficulty || 'Easy';
      const category = r.category || 'Indian';
      const stepsCount = Array.isArray(r.steps) ? r.steps.length : 4;
      const ingCount = Array.isArray(r.ingredients) ? r.ingredients.length : 5;

      const nameLower = name.toLowerCase();
      let imgPath = '/static/img/hero_cooking.jpg';
      if (nameLower.includes('upma') || nameLower.includes('rava') || nameLower.includes('khichdi')) {
        imgPath = '/static/img/recipe_vegetable_upma.jpg';
      } else if (nameLower.includes('tomato') && nameLower.includes('rice')) {
        imgPath = '/static/img/recipe_tomato_rice.jpg';
      } else if (nameLower.includes('biryani') || nameLower.includes('rice') || nameLower.includes('pulao')) {
        imgPath = '/static/img/biryani.jpg';
      } else if (nameLower.includes('dosa') || nameLower.includes('idli') || nameLower.includes('breakfast') || nameLower.includes('chutney')) {
        imgPath = '/static/img/masala_dosa.jpg';
      } else if (nameLower.includes('paneer') || nameLower.includes('curry') || nameLower.includes('dal') || nameLower.includes('sambar') || nameLower.includes('masala')) {
        imgPath = '/static/img/paneer_curry.jpg';
      }

      const delay = Math.min(index * 50, 400);

      return `
        <div class="bg-[var(--surface)] border border-[var(--border)] rounded-3xl overflow-hidden shadow-sm hover:shadow-xl transition-all duration-300 flex flex-col justify-between group card-hover-lift km-fade-in-up" style="animation-delay: ${delay}ms;">
          <!-- Card Image Thumbnail with Gradient Overlay -->
          <div class="relative h-44 overflow-hidden">
            <img src="${imgPath}" alt="${this.escapeHtml(name)}" class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500 filter brightness-[0.95] dark:brightness-[0.75]">
            <div class="absolute inset-0 bg-gradient-to-t from-[var(--surface)] via-transparent to-black/30"></div>
            
            <div class="absolute top-3 left-3 flex items-center gap-1 px-3 py-1 rounded-full bg-black/60 backdrop-blur-md text-amber-300 text-xs font-bold border border-white/20 shadow-md">
              <span>${personEmoji}</span>
              <span>By ${person}</span>
            </div>
            
            <div class="absolute top-3 right-3 text-[11px] px-2.5 py-0.5 rounded-full bg-black/60 backdrop-blur-md text-white font-medium border border-white/10">
              ${category}
            </div>
          </div>

          <div class="p-5 pt-3 space-y-3 flex-1 flex flex-col justify-between">
            <div>
              <a href="/recipe/${r.id}" class="font-extrabold text-lg text-stone-900 dark:text-white group-hover:text-amber-600 transition-colors block font-heading">
                ${this.escapeHtml(name)}
              </a>
              <p class="text-xs text-stone-500 dark:text-stone-400 mt-1 line-clamp-2">
                ${this.escapeHtml(r.description || `Preserved family recipe with authentic ingredients & voice instructions.`)}
              </p>
            </div>

            <!-- Metadata Pills -->
            <div class="flex items-center gap-2.5 text-xs text-stone-600 dark:text-stone-400 pt-1">
              <span class="px-2.5 py-1 rounded-lg bg-[var(--surface-soft)] border border-[var(--border)] font-semibold">⏱️ ${time}m</span>
              <span class="px-2.5 py-1 rounded-lg bg-[var(--surface-soft)] border border-[var(--border)] font-semibold">🥗 ${ingCount} items</span>
              <span class="px-2.5 py-1 rounded-lg bg-[var(--surface-soft)] border border-[var(--border)] capitalize font-semibold">🔥 ${diff}</span>
            </div>

            <!-- Bottom Actions -->
            <div class="flex items-center justify-between pt-3 border-t border-[var(--border)] mt-2">
              <button onclick="window.recipeManager.speakRecipeSummary('${name.replace(/'/g, "\\'")}', '${person}', '${time}')" class="px-3.5 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 text-amber-800 dark:text-amber-200 text-xs font-bold transition-all flex items-center gap-1.5 shadow-sm" title="Audio Preview">
                <span>▶</span>
                <span>Preview Voice</span>
              </button>
              <a href="/recipe/${r.id}" class="px-3.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold transition-all flex items-center gap-1 shadow-sm">
                <span>View</span>
                <span>→</span>
              </a>
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  speakRecipeSummary(name, person, time) {
    const text = `This is ${person}'s recipe for ${name}. It takes about ${time} minutes to cook. Click view recipe for complete step-by-step instructions.`;
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = 0.95;
      utter.pitch = 1.05;
      window.speechSynthesis.speak(utter);
      window.showToast?.(`Playing preview of ${person}'s ${name}`, 'info');
    } else {
      window.showToast?.('Audio synthesis not supported in this browser', 'warning');
    }
  }

  // ═══════════════════════════════════════════════════════
  // 2. RECIPE RECORDING EXPERIENCE (/recipe/record)
  // ═══════════════════════════════════════════════════════

  initRecordingStudioPage() {
    const recordBtn = document.getElementById('masterRecordBtn');
    const stopProcessBtn = document.getElementById('stopAndProcessBtn');
    const manualToggleBtn = document.getElementById('toggleManualTextBtn');
    const manualContainer = document.getElementById('manualTextContainer');
    const manualInput = document.getElementById('manualTranscriptInput');
    const langSelect = document.getElementById('recordLanguageSelect');

    // Person choice pills
    document.querySelectorAll('.person-choice-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.person-choice-btn').forEach(b => {
          b.className = 'person-choice-btn py-2.5 rounded-xl border border-[var(--border)] bg-stone-50 dark:bg-stone-800 text-stone-600 dark:text-stone-300 font-medium text-xs text-center transition-all hover:border-amber-300';
        });
        btn.className = 'person-choice-btn py-2.5 rounded-xl border border-amber-500 bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 font-bold text-xs text-center transition-all shadow-sm';
        this.selectedPerson = btn.getAttribute('data-person') || 'Amma';
        
        const label = document.getElementById('recordingStatusLabel');
        if (label && !this.isRecording) {
          label.textContent = `Ready to record ${this.selectedPerson}'s voice`;
        }
      });
    });

    if (langSelect) {
      langSelect.addEventListener('change', (e) => {
        this.selectedLanguage = e.target.value;
      });
    }

    if (recordBtn) {
      recordBtn.addEventListener('click', () => {
        if (!this.isRecording) {
          this.startVoiceRecording();
        } else {
          this.stopVoiceRecording();
        }
      });
    }

    if (stopProcessBtn) {
      stopProcessBtn.addEventListener('click', () => {
        this.processAndSaveRecipe();
      });
    }

    if (manualToggleBtn && manualContainer) {
      manualToggleBtn.addEventListener('click', () => {
        manualContainer.classList.toggle('hidden');
      });
    }

    if (manualInput) {
      manualInput.addEventListener('input', () => {
        this.updateTranscriptState();
      });
    }
  }

  async startVoiceRecording() {
    if (window.location.hostname === '127.0.0.1') {
      window.location.href = window.location.href.replace('127.0.0.1', 'localhost');
      return;
    }

    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      window.showToast?.('Speech recognition is not supported in this browser. Please use manual input below.', 'warning');
      const manualContainer = document.getElementById('manualTextContainer');
      if (manualContainer) manualContainer.classList.remove('hidden');
    }

    try {
      // Audio MediaRecorder
      if (navigator.mediaDevices?.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        this.audioChunks = [];
        this.mediaRecorder = new MediaRecorder(stream);
        this.mediaRecorder.ondataavailable = (e) => {
          if (e.data.size > 0) this.audioChunks.push(e.data);
        };
        this.mediaRecorder.start();
      }
    } catch (e) {
      console.warn('Microphone stream access notice:', e);
    }

    // Initialize Web Speech Recognition for live real-time transcript streaming
    if (SpeechRecognition) {
      this.recognition = new SpeechRecognition();
      this.recognition.continuous = true;
      this.recognition.interimResults = true;
      this.recognition.lang = this.selectedLanguage === 'tanglish' ? 'ta-IN' : this.selectedLanguage;

      this.recognition.onresult = (event) => {
        let interim = '';
        let final = '';
        for (let i = 0; i < event.results.length; i++) {
          if (event.results[i].isFinal) {
            final += event.results[i][0].transcript + ' ';
          } else {
            interim += event.results[i][0].transcript;
          }
        }
        this.fullTranscript = (final + ' ' + interim).trim();
        this.updateTranscriptUI(this.fullTranscript);
      };

      this.recognition.onerror = (e) => {
        console.warn('Speech recognition warning:', e.error);
      };

      this.recognition.onend = () => {
        if (this.isRecording && this.recognition) {
          try { this.recognition.start(); } catch(e) {}
        }
      };

      try {
        this.recognition.start();
      } catch (e) {}
    }

    this.isRecording = true;
    this.recordSeconds = 0;
    this.updateRecordingUI(true);

    // Start timer tick
    this.recordTimer = setInterval(() => {
      this.recordSeconds++;
      const mins = String(Math.floor(this.recordSeconds / 60)).padStart(2, '0');
      const secs = String(this.recordSeconds % 60).padStart(2, '0');
      const timerEl = document.getElementById('recordingTimer');
      if (timerEl) timerEl.textContent = `${mins}:${secs}`;
    }, 1000);

    window.showToast?.(`🎙️ Recording ${this.selectedPerson}'s voice...`, 'info');
  }

  stopVoiceRecording() {
    this.isRecording = false;
    clearInterval(this.recordTimer);

    if (this.recognition) {
      try { this.recognition.stop(); } catch(e) {}
      this.recognition = null;
    }

    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      try { this.mediaRecorder.stop(); } catch(e) {}
    }

    this.updateRecordingUI(false);
    this.updateTranscriptState();

    window.showToast?.('Recording paused. Click "Stop & Structure Recipe" when ready.', 'success');
  }

  updateRecordingUI(recording) {
    const btn = document.getElementById('masterRecordBtn');
    const ring = document.getElementById('recordPulseRing');
    const label = document.getElementById('recordingStatusLabel');
    const btnIcon = document.getElementById('recordBtnIcon');
    const btnSubtext = document.getElementById('recordBtnSubtext');

    if (recording) {
      if (btn) btn.className = 'w-36 h-36 rounded-full flex flex-col items-center justify-center text-white text-4xl shadow-2xl transition-all duration-300 bg-gradient-to-tr from-rose-600 to-rose-500 scale-105 focus:outline-none focus:ring-4 focus:ring-rose-400/50 cursor-pointer animate-pulse';
      if (ring) ring.classList.remove('hidden');
      if (label) label.innerHTML = `<span class="text-rose-600 dark:text-rose-400 font-bold animate-pulse">● Listening to ${this.selectedPerson}... Speak freely</span>`;
      if (btnIcon) btnIcon.textContent = '⏹';
      if (btnSubtext) btnSubtext.textContent = 'Tap to Pause';
    } else {
      if (btn) btn.className = 'w-36 h-36 rounded-full flex flex-col items-center justify-center text-white text-4xl shadow-xl transition-all duration-300 bg-gradient-to-tr from-amber-600 to-amber-500 hover:scale-105 active:scale-95 focus:outline-none focus:ring-4 focus:ring-amber-400/50 cursor-pointer';
      if (ring) ring.classList.add('hidden');
      if (label) label.textContent = `Recording paused for ${this.selectedPerson}`;
      if (btnIcon) btnIcon.textContent = '🎙️';
      if (btnSubtext) btnSubtext.textContent = 'Resume Recording';
    }
  }

  updateTranscriptUI(text) {
    const box = document.getElementById('liveTranscriptBox');
    const countEl = document.getElementById('transcriptWordCount');
    if (box) {
      box.textContent = text || 'Listening...';
      box.scrollTop = box.scrollHeight;
    }
    const words = text ? text.split(/\s+/).filter(Boolean).length : 0;
    if (countEl) countEl.textContent = `${words} words`;

    this.updateTranscriptState();
  }

  updateTranscriptState() {
    const manualInput = document.getElementById('manualTranscriptInput');
    const manualText = manualInput ? manualInput.value.trim() : '';
    const textToProcess = this.fullTranscript.trim() || manualText;

    const stopProcessBtn = document.getElementById('stopAndProcessBtn');
    if (stopProcessBtn) {
      if (textToProcess.length > 5) {
        stopProcessBtn.disabled = false;
        stopProcessBtn.className = 'px-8 py-3.5 rounded-2xl bg-gradient-to-r from-amber-600 to-amber-500 hover:from-amber-700 text-white font-bold text-sm transition-all flex items-center gap-2 cursor-pointer shadow-lg hover:scale-105 active:scale-95';
      } else {
        stopProcessBtn.disabled = true;
        stopProcessBtn.className = 'px-8 py-3.5 rounded-2xl bg-stone-300 dark:bg-stone-700 text-stone-500 dark:text-stone-400 font-bold text-sm transition-all flex items-center gap-2 cursor-not-allowed shadow-sm';
      }
    }
  }

  async processAndSaveRecipe() {
    const manualInput = document.getElementById('manualTranscriptInput');
    const manualText = manualInput ? manualInput.value.trim() : '';
    const transcript = this.fullTranscript.trim() || manualText;

    if (!transcript) {
      window.showToast?.('Please speak or type recipe instructions before structuring', 'warning');
      return;
    }

    // Show emotional heart animation modal
    const modal = document.getElementById('processingModal');
    const personText = document.getElementById('processingPersonText');
    if (personText) personText.textContent = `${this.selectedPerson}'s Voice • ${this.selectedPerson}'s Food`;
    if (modal) modal.classList.remove('hidden');

    try {
      const csrfToken = window.csrfToken || document.querySelector('meta[name="csrf-token"]')?.getAttribute('content') || '';
      const response = await fetch('/api/recipe/record', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': csrfToken
        },
        body: JSON.stringify({
          source_person: this.selectedPerson,
          transcript: transcript,
          audio_url: 'voice_recording_saved',
          csrf_token: csrfToken
        })
      });

      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.error || 'Structuring failed');
      }

      const result = await response.json();
      window.showToast?.(`✨ ${this.selectedPerson}'s recipe preserved forever!`, 'success');

      // Seamless redirect to structured recipe detail page
      setTimeout(() => {
        window.location.href = `/recipe/${result.recipe_id}`;
      }, 1000);

    } catch (err) {
      console.error('Recipe structuring error:', err);
      if (modal) modal.classList.add('hidden');
      window.showToast?.(`Error structuring recipe: ${err.message}`, 'error');
    }
  }

  // ═══════════════════════════════════════════════════════
  // 3. RECIPE DETAIL PAGE (/recipe/<id>)
  // ═══════════════════════════════════════════════════════

  async initRecipeDetailPage(recipeId) {
    try {
      const res = await fetch(`/api/recipe/${recipeId}`);
      if (!res.ok) throw new Error('Recipe not found');
      const recipe = await res.json();
      this.renderRecipeDetail(recipe);
    } catch (err) {
      console.error('Error loading recipe detail:', err);
      window.showToast?.('Unable to load recipe detail', 'error');
    }
  }

  renderRecipeDetail(recipe) {
    const person = recipe.source_person || 'Amma';
    const personEmoji = person.toLowerCase() === 'paati' ? '👵' : person.toLowerCase() === 'appa' ? '👨' : '👩';
    const name = recipe.recipe_name || recipe.title || 'Family Recipe';
    const cookTime = recipe.cooking_time_minutes || recipe.cook_time || 20;
    const serves = recipe.serves || 4;
    const difficulty = recipe.difficulty || 'Easy';
    const category = recipe.category || 'Indian';
    const occasion = recipe.occasion || 'Daily';
    const createdAt = recipe.created_at || 'Recently Preserved';

    // Populate header & quotes
    const quoteEl = document.getElementById('recipeEmotionalQuote');
    const sourceText = document.getElementById('sourcePersonText');
    const titleEl = document.getElementById('recipeTitle');
    const descEl = document.getElementById('recipeDesc');
    const dateEl = document.getElementById('recipeDateBadge');
    const catEl = document.getElementById('recipeCategoryBadge');
    const occEl = document.getElementById('recipeOccasionBadge');
    const timeEl = document.getElementById('recipeTimeText');
    const servesEl = document.getElementById('recipeServesText');
    const diffEl = document.getElementById('recipeDifficultyText');
    const tipsHeading = document.getElementById('tipsHeading');

    if (quoteEl) quoteEl.textContent = `${person}'s Voice • ${person}'s Food • Forever`;
    if (sourceText) sourceText.textContent = `${person}'s Recipe`;
    if (titleEl) titleEl.textContent = name;
    if (descEl) descEl.textContent = recipe.description || `Preserved family treasure spoken with authentic wisdom by ${person}.`;
    if (dateEl) dateEl.textContent = `Preserved on: ${createdAt}`;
    if (catEl) catEl.textContent = category;
    if (tipsHeading) tipsHeading.textContent = `${person}'s Secret Cooking Tips`;

    // Dynamic Dish Image Matching
    const heroImg = document.getElementById('recipeHeroImage');
    if (heroImg) {
      const nameLower = name.toLowerCase();
      if (nameLower.includes('upma') || nameLower.includes('rava') || nameLower.includes('khichdi')) {
        heroImg.src = '/static/img/recipe_vegetable_upma.jpg';
      } else if (nameLower.includes('tomato') && nameLower.includes('rice')) {
        heroImg.src = '/static/img/recipe_tomato_rice.jpg';
      } else if (nameLower.includes('biryani') || nameLower.includes('rice') || nameLower.includes('pulao')) {
        heroImg.src = '/static/img/biryani.jpg';
      } else if (nameLower.includes('dosa') || nameLower.includes('idli') || nameLower.includes('breakfast') || nameLower.includes('chutney')) {
        heroImg.src = '/static/img/masala_dosa.jpg';
      } else if (nameLower.includes('paneer') || nameLower.includes('curry') || nameLower.includes('dal') || nameLower.includes('sambar') || nameLower.includes('masala')) {
        heroImg.src = '/static/img/paneer_curry.jpg';
      } else {
        heroImg.src = '/static/img/hero_cooking.jpg';
      }
    }

    // Master Audio Play Button
    const masterPlayBtn = document.getElementById('masterAudioPlayBtn');
    if (masterPlayBtn) {
      masterPlayBtn.addEventListener('click', () => {
        this.speakFullRecipe(recipe);
      });
    }

    // Render Cooking Timeline & Prep Visualizer
    if (window.KMVisuals) {
      const cookTime = parseInt(recipe.cooking_time_minutes || recipe.cook_time || 20, 10);
      const serves = recipe.serves || 4;
      const difficulty = recipe.difficulty || 'Easy';

      KMVisuals.renderGauge('recipeTimelineBar', {
        value: cookTime,
        max: 60,
        label: '⏱️ Total Preparation & Cook Time',
        statusText: `${cookTime} mins`,
        colorClass: cookTime <= 20 ? 'km-gauge-fill-positive' : (cookTime <= 40 ? 'km-gauge-fill-warning' : 'km-gauge-fill-insight'),
        subtext: `Serves ${serves} People • Difficulty: ${difficulty} • ${person}'s Style`
      });

      // Ingredients Availability Gauge
      const ings = Array.isArray(recipe.ingredients) ? recipe.ingredients : [];
      if (ings.length > 0) {
        KMVisuals.renderGauge('recipeIngredientAvailabilityWrap', {
          value: ings.length,
          max: ings.length,
          label: 'Required Ingredients Checklist',
          statusText: `${ings.length} listed`,
          colorClass: 'km-gauge-fill-positive',
          subtext: 'Check off items as you prep in your kitchen'
        });
      }
    }

    // Ingredients Checklist
    const ingList = document.getElementById('ingredientsList');
    const ingCount = document.getElementById('ingredientCount');
    const ingredients = Array.isArray(recipe.ingredients) ? recipe.ingredients : [];
    if (ingCount) ingCount.textContent = `${ingredients.length} items`;

    if (ingList) {
      ingList.innerHTML = ingredients.map((ing, i) => {
        const ingName = typeof ing === 'object' ? ing.name : String(ing);
        const ingQty = typeof ing === 'object' && ing.quantity ? ing.quantity : '';
        const ingNotes = typeof ing === 'object' && ing.notes ? `(${ing.notes})` : '';

        return `
          <li class="flex items-start gap-2.5 p-2 rounded-xl hover:bg-stone-50 dark:hover:bg-stone-800/50 transition-colors">
            <input type="checkbox" id="ing_check_${i}" class="mt-1 rounded border-stone-300 text-amber-600 focus:ring-amber-500 cursor-pointer">
            <label for="ing_check_${i}" class="text-xs text-stone-700 dark:text-stone-300 leading-snug cursor-pointer flex-1">
              <span class="font-bold text-stone-900 dark:text-white">${ingName}</span>
              ${ingQty ? `<span class="text-amber-700 dark:text-amber-400 font-semibold ml-1">— ${ingQty}</span>` : ''}
              ${ingNotes ? `<span class="text-stone-400 text-[11px] block mt-0.5">${ingNotes}</span>` : ''}
            </label>
          </li>
        `;
      }).join('');
    }

    // Tips List
    const tipsList = document.getElementById('tipsList');
    const tips = Array.isArray(recipe.tips_list) ? recipe.tips_list : [];
    if (tipsList) {
      if (tips.length === 0) {
        tipsList.innerHTML = `<li class="italic text-stone-400">Cook slowly with care and love.</li>`;
      } else {
        tipsList.innerHTML = tips.map(tip => `
          <li class="flex items-start gap-2">
            <span class="text-amber-500">✦</span>
            <span>${typeof tip === 'string' ? tip : JSON.stringify(tip)}</span>
          </li>
        `).join('');
      }
    }

    // Step-by-Step Cooking Steps
    const stepsContainer = document.getElementById('stepsContainer');
    const stepBadge = document.getElementById('stepCountBadge');
    const steps = Array.isArray(recipe.steps) ? recipe.steps : [];
    if (stepBadge) stepBadge.textContent = `${steps.length} Steps`;

    if (stepsContainer) {
      stepsContainer.innerHTML = steps.map((step, idx) => {
        const stepNum = typeof step === 'object' && step.step_number ? step.step_number : idx + 1;
        const instruction = typeof step === 'object' && step.instruction ? step.instruction : String(step);
        const duration = typeof step === 'object' && step.duration_minutes ? `${step.duration_minutes} mins` : '';
        const tip = typeof step === 'object' && step.tips ? step.tips : '';

        return `
          <div class="p-4 md:p-5 rounded-2xl bg-stone-50 dark:bg-stone-800/50 border border-[var(--border)] space-y-3">
            <div class="flex items-center justify-between">
              <div class="flex items-center gap-2.5">
                <span class="w-7 h-7 rounded-full bg-amber-600 text-white font-extrabold text-xs flex items-center justify-center shadow-sm">
                  ${stepNum}
                </span>
                <span class="text-xs font-bold text-stone-500 uppercase tracking-wider">Step ${stepNum}</span>
              </div>

              <div class="flex items-center gap-2">
                ${duration ? `<span class="text-[11px] font-semibold text-stone-400 bg-stone-200/60 dark:bg-stone-700/60 px-2 py-0.5 rounded-full">⏱️ ${duration}</span>` : ''}
                <button onclick="window.recipeManager.speakStepInstruction('${person}', ${stepNum}, '${instruction.replace(/'/g, "\\'")}')" class="px-3 py-1 rounded-full bg-amber-100 dark:bg-amber-950/60 hover:bg-amber-200 text-amber-900 dark:text-amber-200 text-xs font-bold flex items-center gap-1 transition-all" title="Listen to ${person}'s instruction">
                  <span>▶</span>
                  <span>Play ${person}'s Voice</span>
                </button>
              </div>
            </div>

            <p class="text-sm text-stone-800 dark:text-stone-200 leading-relaxed">
              ${instruction}
            </p>

            ${tip ? `
              <div class="p-2.5 rounded-xl bg-amber-50/60 dark:bg-amber-950/30 border border-amber-200/50 dark:border-amber-800/40 text-[11px] text-amber-900 dark:text-amber-200 flex items-center gap-2 font-medium">
                <span>💡</span>
                <span><b>${person}'s Secret:</b> ${tip}</span>
              </div>
            ` : ''}
          </div>
        `;
      }).join('');
    }

    // WhatsApp Share Button
    const shareBtn = document.getElementById('shareWhatsAppBtn');
    if (shareBtn) {
      shareBtn.addEventListener('click', () => {
        const text = `📖 *${person}'s ${name}* (Preserved on Kitchen Mate)\n\n⏱️ Time: ${cookTime} mins\n🥗 Ingredients: ${ingredients.map(ig => typeof ig === 'object' ? ig.name : ig).join(', ')}\n\nCheck out our family recipe!`;
        window.open(`https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`, '_blank');
      });
    }

    // Delete Recipe Button
    const deleteBtn = document.getElementById('deleteRecipeBtn');
    if (deleteBtn) {
      deleteBtn.addEventListener('click', async () => {
        if (confirm(`Are you sure you want to remove ${name} from your Family Recipe Vault?`)) {
          const csrfToken = window.csrfToken || '';
          await fetch(`/api/recipe/${recipe.id}`, {
            method: 'DELETE',
            headers: { 'X-CSRFToken': csrfToken }
          });
          window.showToast?.('Recipe removed from vault', 'info');
          window.location.href = '/recipes';
        }
      });
    }
  }

  speakStepInstruction(person, stepNum, instruction) {
    const text = `Step ${stepNum}. ${instruction}`;
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = 0.95;
      utter.pitch = 1.05;
      window.speechSynthesis.speak(utter);
      window.showToast?.(`Playing step ${stepNum} spoken by ${person}`, 'info');
    }
  }

  speakFullRecipe(recipe) {
    const person = recipe.source_person || 'Amma';
    const name = recipe.recipe_name || recipe.title || 'Recipe';
    const steps = Array.isArray(recipe.steps) ? recipe.steps : [];
    const stepsText = steps.map((s, idx) => `Step ${idx+1}: ${typeof s === 'object' ? s.instruction : s}`).join('. ');
    const fullText = `Cooking ${name}, preserved with love by ${person}. ${stepsText}. Enjoy your meal!`;

    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(fullText);
      utter.rate = 0.95;
      utter.pitch = 1.05;
      window.speechSynthesis.speak(utter);
      window.showToast?.(`Playing full spoken recipe for ${name}`, 'info');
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
};
}

// Global initialization
document.addEventListener('DOMContentLoaded', () => {
  window.recipeManager = new FamilyRecipeManager();
});
document.addEventListener('km:pageloaded', () => {
  if (document.getElementById('recipeGrid') || document.getElementById('masterRecordBtn') || (window.currentRecipeId && document.getElementById('recipeTitle'))) {
    window.recipeManager = new FamilyRecipeManager();
  }
});

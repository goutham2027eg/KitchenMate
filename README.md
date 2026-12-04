# Kitchen Mate — Hybrid AI-Powered Smart Kitchen Ecosystem (Maya AI 3.0)

> Kitchen Mate is an intelligent household pantry management, expiry reduction, food rescue, budget forecasting, and multilingual voice assistant platform powered by **Maya AI 3.0**.

---

## Architecture Overview

- **Backend Runtime:** Node.js `>=22` (tested on Node `v24.14.1`), TypeScript, Express 5, Nunjucks SSR templates, Server-Sent Events (`/api/events`).
- **Hybrid AI Layer (`src/ai/`):**
  - **Online Cloud Mode:** Google Gemini (`@google/genai`) with Groq (`GROQ_API_KEY`) automatic failover.
  - **Local LLM Mode:** Ollama (`LOCAL_LLM_ENABLED=true`, `/api/tags` + `/api/chat`) when offline or in fallback.
  - **Deterministic Fallback Mode:** Always-available offline NLU and rule engine ensuring core voice/chat website control works even with zero API keys or external models.
  - **Resilience:** Per-provider circuit breakers (3 consecutive failures or `429` -> 60s cooldown), bounded retries, timeouts, and transparent active mode indicator (`GET /api/ai/health`).
- **Voice AI (`static/js/maya*.js`):** Browser Web Speech API wake-word detection (`"Hey Maya"` / `"Maya"`), bilingual English/Tamil/Tanglish command recognition, dual-mode TTS (`Gemini TTS -> Google Cloud TTS -> Cartesia -> Browser SpeechSynthesis`), speaker-echo pause interlock, audio waveform + central animated orb, and developer diagnostics drawer (`DBG`).
- **Persistence & Migrations (`src/db/`):** `InMemoryStore` + Firebase Firestore client hydration (`src/client/firebaseClient.ts`) for interactive pantry/cart sessions alongside versioned SQLite migrations (`node:sqlite`, `kitchenmate.db`) persisting AI conversations, messages, action confirmations, execution audit logs, user AI preferences, personal memory records, and AI feedback.
- **Automation & Memory (`src/ai/workflows/`, `src/ai/memory/`):** Stateful multi-step workflows (`PENDING -> RUNNING -> WAITING_FOR_CONFIRMATION -> COMPLETED / FAILED / CANCELLED`) and session-isolated user memory CRUD (`/api/ai/memory`, `/settings`).
- **Security (`src/security/`):** HMAC-signed session cookies (`SECRET_KEY`), cross-origin CSRF validation, sliding-window rate limiting on AI/Scan routes, prompt-injection detection (`promptGuard.ts`), output secret redaction, allowlisted typed tool execution (`mayaCommandRegistry.ts`), and explicit batch confirmation for destructive operations.

---

## Installation & Local Development

```bash
cd "d:\Final Year project 1\food project"
npm install
cp .env.example .env
```

1. Set `PORT=5000` (or desired port) and a random `SECRET_KEY` (16+ chars) in `.env`.
2. Build client bundle and TypeScript server:
   ```bash
   npm run build
   ```
3. Run development or production server:
   ```bash
   npm run dev     # tsx watch/dev mode
   npm start       # node dist/server.js
   ```
4. Open http://localhost:5000 in Google Chrome or Microsoft Edge.

---

## Online & Offline Operating Instructions

- **Online Cloud Mode:** Set `GEMINI_API_KEY` and/or `GROQ_API_KEY` in `.env`. Maya displays `Cloud (gemini)` or `Cloud (groq)` in the header pill and unlocks cloud tool calling, receipt/package vision OCR, grounded web search, and optional neural TTS (`GEMINI_API_KEY` / `GOOGLE_TTS_API_KEY` / `CARTESIA_API_KEY`).
- **Offline Local LLM Mode (Ollama):** Install Ollama, pull a model (e.g., `ollama pull llama3.2`), and set `LOCAL_LLM_ENABLED=true` in `.env`. If cloud keys are unset or fail, Maya switches to `Local LLM`.
- **Zero-Dependency Deterministic Offline Mode & Privacy Mode:** Works with no keys and no local model. Toggling **Voice Privacy Mode** inside Maya Settings guarantees zero audio or prompt uploads leave the device (`403` enforced on `/api/maya/transcribe`).

---

## Automated Tests & Typechecking

```bash
npm run lint    # tsc --noEmit
npm run build   # esbuild Firebase bundle + tsc
npm test        # runs maya.test.ts, full_project.test.ts, and ai_architecture.test.ts
```

---

## Troubleshooting

- **"Hey Maya" / Microphone Not Activating:** Ensure you access the site via `http://localhost:5000` or `https://` (browsers block microphone access on plain HTTP LAN IPs), grant Chrome microphone permission, and click anywhere on the page after reload if browser autoplay/gesture policies pause background listening. Note that continuous background listening only runs while the browser tab is active and foregrounded.
- **No Tamil Voice Output on Windows:** Some desktop OS installations omit `ta-IN` SpeechSynthesis voices. Maya supplies `spoken_text_en` fallback automatically when no Tamil voice is installed.
- **SQLite Lock or Test Database:** Tests run with isolated `:memory:` SQLite automatically when `KM_NO_LISTEN=1`. Production sets `PRAGMA busy_timeout = 5000` and `PRAGMA journal_mode = WAL`.

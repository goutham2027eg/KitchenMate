# Architecture map | Local working tree

The parent app.py coordinates the Node process and optional services. npm run dev uses tsx server.ts. npm run build bundles the Firebase client with esbuild and compiles NodeNext TypeScript targeting ES2022. npm start runs dist/server.js. vercel.json declares only a schema. No tracked GitHub Actions workflow was found on this local snapshot.

## Request and data flow

1. Express 5 parses JSON/form bodies and cookies, serves static files and sets security headers for application responses. Nunjucks autoescaping is enabled. Browser JavaScript enhances server-rendered pages.
2. Signed guest or authenticated cookies and verified Firebase bearer tokens establish session identity. CSRF and rate checks precede API handlers. Guests have local functionality. Account-only operations require independent checks.
3. Inventory, recipes, meal plans, replenishment, pricing and insights use the session store and catalog. SQLite persists snapshots and dedicated records. Firebase client listeners and /api/cloud/hydrate bridge selected cloud state. Firestore rules scope user records, inventory, cart, plans, purchases and search data to verified owners.
4. Notification events feed rules, preferences, history, queue and delivery services. Session SSE connects /api/events to sse.js. Web Push uses the service worker. Email modules support local Mailpit and Gmail transports. Scheduler locks and delivery records are separate from browser connections.
5. Maya combines browser commands, voiceBridge, native HTTP and live WebSocket handling, tool dispatch, speech normalization and TTS. Provider management includes Gemini, local Ollama and deterministic fallback. Memory, planner, workflows and audit logs have separate responsibilities. Media privacy guards return 403 on protected paths. Optional services require independent health checks.

## SQLite schema families

Migrations 001 through 009 cover AI history and preferences, session snapshots and workflows, notification jobs and subscriptions, voice settings and transcripts, email queues and verification, voice upgrades, unified delivery and scheduling, personalized inbox and Gmail OAuth state. Disk mode attempts WAL. Tests default to memory with KM_NO_LISTEN unless explicitly forced to a temporary database. No live database inspection or migration was performed.

## Direct TypeScript dependencies

Generated from import declarations and literal dynamic imports. Paths are relative to the importing file. Built-ins retain their node names. Runtime HTTP and browser globals require the flow description above.

| Module | Imports |
|---|---|
| server.ts | dotenv/config, crypto, http, path, express, cookie-parser, nunjucks, ./src/eventManager.js, ./src/store.js, ./src/services/inventoryService.js, ./src/services/priceService.js, ./src/services/recipeService.js, ./src/services/replenishmentService.js, ./src/services/insightsService.js, ./src/services/productLookupService.js, ./src/services/mealPlanService.js, ./src/db/sqliteClient.js, ./src/security/firebaseTokenVerifier.js, ./src/security/envValidator.js, ./src/security/sessionAuth.js, ./src/security/csrfAndRateLimit.js, ./src/security/promptGuard.js, ./src/ai/providers/providerManager.js, ./src/ai/providers/ollamaProvider.js, ./src/ai/memory/memoryService.js, ./src/ai/orchestrator/auditLogger.js, ./src/ai/planner/autonomousPlanner.js, ./src/ai/proactive/proactiveEngine.js, ./src/ai/workflows/workflowEngine.js, ./src/services/searchGroundingService.js, ./src/services/smartScannerService.js, ./src/notifications/NotificationEventService.js, ./src/notifications/NotificationHistoryService.js, ./src/notifications/NotificationPreferenceService.js, ./src/notifications/NotificationPushService.js, ./src/notifications/NotificationEmailService.js, ./src/notifications/GmailOAuthService.js, ./src/notifications/GmailSmtpService.js, ./src/notifications/NotificationQueue.js, ./src/notifications/NotificationScheduler.js, ./src/email/emailQueue.js, ./src/email/emailService.js, ./src/voiceBridge.js |
| src/ai/memory/memoryService.ts | ../../db/sqliteClient.js, ../../security/promptGuard.js, ../types.js |
| src/ai/orchestrator/auditLogger.ts | ../../db/sqliteClient.js, ../../security/promptGuard.js, ../types.js |
| src/ai/planner/autonomousPlanner.ts | crypto, ../../db/sqliteClient.js, ../../security/promptGuard.js, ../../services/inventoryService.js, ../../services/insightsService.js, ../../services/mealPlanService.js, ../../services/recipeService.js, ../../services/replenishmentService.js, ../../store.js, ../../notifications/NotificationEventService.js, ../memory/memoryService.js, ../orchestrator/auditLogger.js, ../proactive/proactiveEngine.js, ../types.js |
| src/ai/proactive/proactiveEngine.ts | ../../store.js, ../../services/insightsService.js, ../../services/inventoryService.js, ../../services/recipeService.js, ../../services/replenishmentService.js, ../../services/smartScannerService.js |
| src/ai/providers/geminiProvider.ts | @google/genai, ../../geminiClient.js, ../../services/searchGroundingService.js, ../../utils/common.js, ../types.js |
| src/ai/providers/ollamaProvider.ts | ../types.js |
| src/ai/providers/providerManager.ts | ../types.js, ./geminiProvider.js, ./ollamaProvider.js |
| src/ai/types.ts | None |
| src/ai/workflows/workflowEngine.ts | crypto, ../../db/sqliteClient.js, ../../services/inventoryService.js, ../../services/mealPlanService.js, ../../services/priceService.js, ../../services/recipeService.js, ../../services/replenishmentService.js, ../../store.js, ../../services/smartScannerService.js, ../types.js, ../orchestrator/auditLogger.js |
| src/catalog.ts | None |
| src/client/firebaseClient.ts | firebase/app, firebase/auth, firebase/firestore, ../../firebase-applet-config.json |
| src/db/migrations/001_ai_tables.ts | node:sqlite |
| src/db/migrations/002_app_persistence.ts | node:sqlite, ./001_ai_tables.js |
| src/db/migrations/003_notifications.ts | node:sqlite, ./001_ai_tables.js |
| src/db/migrations/004_voice_super_engine.ts | node:sqlite, ./001_ai_tables.js |
| src/db/migrations/005_email_infrastructure.ts | node:sqlite, ./001_ai_tables.js |
| src/db/migrations/006_maya_voice_v5.ts | node:sqlite, ./001_ai_tables.js |
| src/db/migrations/007_unified_notifications_gmail.ts | node:sqlite, ./001_ai_tables.js |
| src/db/migrations/008_personalized_notification_inbox.ts | node:sqlite, ./001_ai_tables.js |
| src/db/migrations/009_gmail_api_oauth.ts | node:sqlite, ./001_ai_tables.js |
| src/db/sqliteClient.ts | path, node:sqlite, ./migrations/001_ai_tables.js, ./migrations/002_app_persistence.js, ./migrations/003_notifications.js, ./migrations/004_voice_super_engine.js, ./migrations/005_email_infrastructure.js, ./migrations/006_maya_voice_v5.js, ./migrations/007_unified_notifications_gmail.js, ./migrations/008_personalized_notification_inbox.js, ./migrations/009_gmail_api_oauth.js |
| src/email/emailConfig.ts | None |
| src/email/emailQueue.ts | crypto, ../db/sqliteClient.js, ./emailConfig.js, ./emailRetry.js, ./emailTemplates.js, ./emailTransport.js |
| src/email/emailRetry.ts | ./emailConfig.js |
| src/email/emailService.ts | crypto, ../db/sqliteClient.js, ../notifications/NotificationPreferenceService.js, ../notifications/NotificationEventService.js, ../store.js, ./emailConfig.js, ./emailQueue.js, ./emailTemplates.js, ./emailTransport.js |
| src/email/emailTemplates.ts | ./emailConfig.js |
| src/email/emailTransport.ts | nodemailer, nodemailer/lib/mailer/index.js, ./emailConfig.js |
| src/eventManager.ts | express |
| src/geminiClient.ts | @google/genai |
| src/notifications/GmailOAuthService.ts | crypto, fs, path, ../db/sqliteClient.js, ../email/emailConfig.js, ../store.js, ./types.js |
| src/notifications/GmailSmtpService.ts | ../db/sqliteClient.js, ../email/emailConfig.js, ../email/emailRetry.js, ../email/emailTransport.js, ./types.js |
| src/notifications/NotificationDeliveryService.ts | crypto, ../db/sqliteClient.js, ../eventManager.js, ../store.js, ./mayaAnnouncementBuilder.js, ./NotificationEmailService.js, ./NotificationHistoryService.js, ./NotificationPreferenceService.js, ./NotificationPushService.js, ./NotificationQueue.js, ./NotificationRuleEngine.js, ./types.js |
| src/notifications/NotificationEmailService.ts | ../email/emailConfig.js, ../email/emailRetry.js, ../email/emailTransport.js, ./GmailOAuthService.js, ./GmailSmtpService.js, ./NotificationPreferenceService.js, ./types.js |
| src/notifications/NotificationEventService.ts | crypto, ../db/sqliteClient.js, ./NotificationDeliveryService.js, ./NotificationHistoryService.js, ./NotificationQueue.js, ./NotificationRuleEngine.js, ./types.js |
| src/notifications/NotificationHistoryService.ts | crypto, ../db/sqliteClient.js, ./NotificationPreferenceService.js, ./types.js |
| src/notifications/NotificationPreferenceService.ts | crypto, ../db/sqliteClient.js, ../store.js, ../security/promptGuard.js, ./types.js |
| src/notifications/NotificationPushService.ts | crypto, web-push, ../db/sqliteClient.js, ../security/promptGuard.js, ./types.js |
| src/notifications/NotificationQueue.ts | crypto, ../db/sqliteClient.js, ./types.js |
| src/notifications/NotificationRuleEngine.ts | ../store.js, ../email/emailConfig.js, ./NotificationHistoryService.js, ./NotificationPreferenceService.js, ./NotificationPushService.js, ./types.js |
| src/notifications/NotificationScheduler.ts | crypto, ../db/sqliteClient.js, ../store.js, ../services/inventoryService.js, ../services/recipeService.js, ../services/replenishmentService.js, ../ai/proactive/proactiveEngine.js, ./NotificationDeliveryService.js, ./NotificationEventService.js, ./NotificationPreferenceService.js |
| src/notifications/mayaAnnouncementBuilder.ts | ./types.js |
| src/notifications/types.ts | None |
| src/security/csrfAndRateLimit.ts | crypto, express |
| src/security/envValidator.ts | None |
| src/security/firebaseTokenVerifier.ts | crypto, fs, path |
| src/security/promptGuard.ts | None |
| src/security/sessionAuth.ts | crypto, ../db/sqliteClient.js, ./envValidator.js |
| src/services/insightsService.ts | ../store.js, ../utils/common.js, ./inventoryService.js, ./priceService.js, ./replenishmentService.js |
| src/services/inventoryService.ts | ../eventManager.js, ../notifications/NotificationEventService.js, ../notifications/NotificationHistoryService.js, ../notifications/NotificationPreferenceService.js, ../store.js, ../utils/common.js, ./priceService.js, ./replenishmentService.js |
| src/services/mealPlanService.ts | ../ai/memory/memoryService.js, @google/genai, ../geminiClient.js, ../store.js, ../utils/common.js, ./insightsService.js, ./inventoryService.js, ./priceService.js, ./replenishmentService.js |
| src/services/priceService.ts | ../catalog.js, ../store.js, ../utils/common.js |
| src/services/productLookupService.ts | @google/genai, ../geminiClient.js, ../store.js, ../utils/common.js |
| src/services/recipeService.ts | ../catalog.js, ../notifications/NotificationEventService.js, ../store.js, ./inventoryService.js |
| src/services/replenishmentService.ts | ../catalog.js, ../eventManager.js, ../notifications/NotificationEventService.js, ../notifications/NotificationPreferenceService.js, ../store.js, ../utils/common.js, ./priceService.js |
| src/services/searchGroundingService.ts | ../geminiClient.js |
| src/services/smartScannerService.ts | crypto, @google/genai, ../geminiClient.js, ../notifications/NotificationEventService.js, ../store.js, ../utils/common.js, ./inventoryService.js, ./replenishmentService.js |
| src/store.ts | ./catalog.js, ./db/sqliteClient.js |
| src/utils/common.ts | None |
| src/utils/foodMatcher.ts | None |
| src/utils/storageZone.ts | None |
| src/voice/mayaHttpRouter.ts | ../ai/memory/memoryService.js, os, express, ../geminiClient.js, ../store.js, ../ai/providers/ollamaProvider.js, ../services/inventoryService.js, ./mayaSuperEngine.js, ./mayaTtsAdapter.js, ./mayaTools.js |
| src/voice/mayaLanguageEngine.ts | None |
| src/voice/mayaLiveWs.ts | ../ai/memory/memoryService.js, @google/genai, ws, ../geminiClient.js, ../store.js, ../services/inventoryService.js, ./mayaSuperEngine.js, ./mayaTools.js |
| src/voice/mayaSpeechNormalizer.ts | ./mayaLanguageEngine.js |
| src/voice/mayaSuperEngine.ts | ../geminiClient.js, ../db/sqliteClient.js, ../eventManager.js, ../store.js, ../services/inventoryService.js, ../services/recipeService.js, ../services/mealPlanService.js, ../services/replenishmentService.js, ../ai/memory/memoryService.js, ../ai/providers/ollamaProvider.js, ../services/searchGroundingService.js, ./mayaTools.js, ./mayaLanguageEngine.js, ./mayaSpeechNormalizer.js, ./mayaTtsAdapter.js |
| src/voice/mayaTools.ts | ../db/sqliteClient.js, ../eventManager.js, ../store.js, ../services/inventoryService.js, ../services/recipeService.js, ../services/productLookupService.js, ../services/replenishmentService.js, ../services/mealPlanService.js, ../services/priceService.js, ../services/insightsService.js, ../ai/orchestrator/auditLogger.js, ../ai/memory/memoryService.js, ../ai/planner/autonomousPlanner.js, ../services/searchGroundingService.js, ../notifications/NotificationEventService.js, ../notifications/NotificationHistoryService.js, ../security/promptGuard.js, ./mayaTtsAdapter.js, ./mayaLanguageEngine.js |
| src/voice/mayaTtsAdapter.ts | crypto, ../db/sqliteClient.js, ./mayaSpeechNormalizer.js, ./mayaLanguageEngine.js |
| src/voiceBridge.ts | crypto, fs, http, path, child_process, express, ws, ./eventManager.js, ./store.js, ./services/inventoryService.js, ./services/recipeService.js, ./services/productLookupService.js, ./services/replenishmentService.js, ./security/sessionAuth.js, ./ai/memory/memoryService.js, ./voice/mayaHttpRouter.js, ./voice/mayaLiveWs.js |

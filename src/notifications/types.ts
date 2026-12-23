export type NotificationCategory =
  | 'expiry'
  | 'expired'
  | 'medicine'
  | 'inventory'
  | 'low_stock'
  | 'use_first'
  | 'food_rescue'
  | 'shopping'
  | 'order'
  | 'recipes'
  | 'maya'
  | 'announcement'
  | 'system'
  | 'security';

export const ALL_NOTIFICATION_CATEGORIES: NotificationCategory[] = [
  'expiry',
  'expired',
  'medicine',
  'inventory',
  'low_stock',
  'use_first',
  'food_rescue',
  'shopping',
  'order',
  'recipes',
  'maya',
  'announcement',
  'system',
  'security',
];

export type PostExpiryPolicy = 'once' | 'daily' | 'off';
export type NotificationInboxTab = 'all' | 'unread' | 'read' | 'important';

export type NotificationPriority = 'critical' | 'high' | 'normal' | 'low';
export type NotificationChannel = 'in_app' | 'push' | 'email' | 'maya';
export type FrequencyMode = 'immediate' | 'daily_digest';
export type MayaAnnouncementLanguage = 'auto' | 'en' | 'ta' | 'tanglish';
export type EmailSenderMode = 'auto' | 'gmail_api' | 'gmail_smtp' | 'mailpit';
export type GmailSmtpStatus = 'connected' | 'not_configured' | 'error';
export type GmailOAuthStatus =
  | 'connected'
  | 'revoked'
  | 'expired'
  | 'error'
  | 'disconnected'
  | 'not_configured';
export type JobStatus =
  | 'pending'
  | 'processing'
  | 'sent'
  | 'retrying'
  | 'failed'
  | 'cancelled'
  | 'suppressed';

export interface CategoryChannelPrefs {
  in_app: boolean;
  push: boolean;
  email: boolean;
  maya: boolean;
}

export type CategoryPreferencesMap = Record<NotificationCategory, CategoryChannelPrefs>;

export interface NotificationPreferencesRecord {
  session_id: string;
  owner_uid: string | null;
  email: string | null;
  email_verified: boolean;
  email_unsubscribed: boolean;
  custom_recipient_email: string | null;
  custom_recipient_verified: boolean;
  email_sender_mode: EmailSenderMode;
  in_app_enabled: boolean;
  push_enabled: boolean;
  email_enabled: boolean;
  maya_enabled: boolean;
  maya_muted: boolean;
  maya_language: MayaAnnouncementLanguage;
  frequency_mode: FrequencyMode;
  daily_digest_hour: number;
  preferred_timezone: string;
  quiet_hours_enabled: boolean;
  quiet_hours_start: string;
  quiet_hours_end: string;
  important_categories: NotificationCategory[];
  post_expiry_policy: PostExpiryPolicy;
  general_enabled: boolean;
  expiry_reminders_enabled: boolean;
  low_stock_alerts_enabled: boolean;
  inventory_notifications_enabled: boolean;
  categories: CategoryPreferencesMap;
  updated_at: string;
}

export interface GmailOAuthPublicStatus {
  configured: boolean;
  auth_required: boolean;
  status: GmailOAuthStatus;
  client_id_hint: string | null;
  reuses_google_signin_client: boolean;
  redirect_uri: string;
  gmail_email: string | null;
  has_refresh_token: boolean;
  has_send_scope: boolean;
  scope: string | null;
  token_expiry: string | null;
  connected_at: string | null;
  last_verified_at: string | null;
  last_error: string | null;
  last_error_code: string | null;
  missing_env_keys: string[];
  quota: {
    sent_today: number;
    daily_limit: number;
    remaining_today: number;
    sent_hour: number;
    hourly_limit: number;
  };
}

export interface GmailSmtpPublicStatus {
  configured: boolean;
  status: GmailSmtpStatus;
  sender_email: string | null;
  from: string;
  host: string;
  port: number;
  secure: boolean;
  starttls: boolean;
  last_verified_at: string | null;
  last_error: string | null;
  missing_env_keys: string[];
  mailpit: {
    configured: boolean;
    reachable: boolean;
    host: string;
    port: number;
    web_url: string;
    detail: string;
  };
}

export interface MayaAnnouncementRecord {
  id: string;
  session_id: string;
  notification_id: string;
  language: string;
  spoken_text: string;
  status: 'queued' | 'announced' | 'skipped_muted' | 'skipped_inactive' | 'failed';
  announced_at: string | null;
  created_at: string;
  title?: string;
  category?: string;
  action_url?: string | null;
}

export interface NotificationRecord {
  id: string;
  session_id: string;
  user_id: string;
  owner_uid: string | null;
  product_id: string | null;
  category: NotificationCategory;
  type: NotificationCategory;
  event_type: string;
  priority: NotificationPriority;
  title: string;
  message: string;
  action_label: string | null;
  action_url: string | null;
  dedupe_key: string | null;
  group_key: string | null;
  source_entity_type: string | null;
  source_entity_id: string | null;
  metadata: Record<string, any>;
  is_read: boolean;
  is_important: boolean;
  read_at: string | null;
  deleted_at: string | null;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface PushSubscriptionRecord {
  id: string;
  session_id: string;
  owner_uid: string | null;
  endpoint: string;
  p256dh: string;
  auth: string;
  user_agent: string | null;
  device_label: string | null;
  is_active: boolean;
  fail_count: number;
  last_error: string | null;
  last_used_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SafePushSubscriptionView {
  id: string;
  endpoint_preview: string;
  device_label: string;
  user_agent: string | null;
  is_active: boolean;
  fail_count: number;
  last_error: string | null;
  last_used_at: string | null;
  created_at: string;
}

export interface NotificationJobRecord {
  id: string;
  session_id: string;
  notification_id: string;
  channel: NotificationChannel;
  status: JobStatus;
  idempotency_key: string;
  scheduled_for: string;
  attempts: number;
  max_attempts: number;
  next_retry_at: string | null;
  locked_at: string | null;
  locked_by: string | null;
  payload_json: string;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface NotificationDeliveryRecord {
  id: string;
  job_id: string;
  notification_id: string;
  session_id: string;
  channel: NotificationChannel;
  recipient_or_endpoint: string | null;
  provider: string | null;
  status: string;
  provider_message_id: string | null;
  error_code: string | null;
  error_message: string | null;
  attempt_number: number;
  created_at: string;
}

export interface EmitNotificationInput {
  sessionId: string;
  ownerUid?: string | null;
  category: NotificationCategory;
  eventType: string;
  priority?: NotificationPriority;
  title: string;
  message: string;
  actionLabel?: string | null;
  actionUrl?: string | null;
  dedupeKey?: string | null;
  dedupeWindowMinutes?: number;
  groupKey?: string | null;
  sourceEntityType?: string | null;
  sourceEntityId?: string | number | null;
  metadata?: Record<string, any>;
  expiresAt?: string | null;
  channelsOverride?: NotificationChannel[];
  bypassFrequencyCap?: boolean;
  ignoreCategoryPreference?: boolean;
  processImmediately?: boolean;
}

export interface RuleChannelPlan {
  channel: NotificationChannel;
  enabled: boolean;
  scheduledFor: string;
  reason: string;
}

export interface RuleDecision {
  allowed: boolean;
  suppressionReason?: string;
  priority: NotificationPriority;
  channels: RuleChannelPlan[];
}

export interface DeliveryAttemptResult {
  ok: boolean;
  status: 'sent' | 'failed' | 'retrying' | 'suppressed' | 'skipped_unconfigured';
  provider: string;
  providerMessageId?: string | null;
  recipient?: string | null;
  retryable: boolean;
  errorCode?: string | null;
  errorMessage?: string | null;
}

export interface GroupedNotificationsResult {
  notifications: NotificationRecord[];
  groups: {
    today: NotificationRecord[];
    yesterday: NotificationRecord[];
    earlier: NotificationRecord[];
  };
  unread_count: number;
  read_count: number;
  important_count: number;
  all_count: number;
  total: number;
  page: number;
  page_size: number;
  limit: number;
  offset: number;
  total_pages: number;
  has_more: boolean;
}

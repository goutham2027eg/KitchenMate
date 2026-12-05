export type NotificationCategory =
  | 'expiry'
  | 'inventory'
  | 'use_first'
  | 'food_rescue'
  | 'shopping'
  | 'recipes'
  | 'maya'
  | 'security';

export const ALL_NOTIFICATION_CATEGORIES: NotificationCategory[] = [
  'expiry',
  'inventory',
  'use_first',
  'food_rescue',
  'shopping',
  'recipes',
  'maya',
  'security',
];

export type NotificationPriority = 'critical' | 'high' | 'normal' | 'low';
export type NotificationChannel = 'in_app' | 'push' | 'email';
export type FrequencyMode = 'immediate' | 'daily_digest';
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
}

export type CategoryPreferencesMap = Record<NotificationCategory, CategoryChannelPrefs>;

export interface NotificationPreferencesRecord {
  session_id: string;
  owner_uid: string | null;
  email: string | null;
  email_verified: boolean;
  email_unsubscribed: boolean;
  in_app_enabled: boolean;
  push_enabled: boolean;
  email_enabled: boolean;
  frequency_mode: FrequencyMode;
  daily_digest_hour: number;
  preferred_timezone: string;
  quiet_hours_enabled: boolean;
  quiet_hours_start: string;
  quiet_hours_end: string;
  categories: CategoryPreferencesMap;
  updated_at: string;
}

export interface NotificationRecord {
  id: string;
  session_id: string;
  owner_uid: string | null;
  category: NotificationCategory;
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
  read_at: string | null;
  deleted_at: string | null;
  expires_at: string | null;
  created_at: string;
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
  total: number;
}

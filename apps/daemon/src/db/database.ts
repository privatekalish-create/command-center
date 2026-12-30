import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  ACCENT_PRESET_IDS,
  AgentIconIdSchema,
  AgentApprovalModeSchema,
  BACKGROUND_PRESET_IDS,
  DashboardWidgetInputSchema,
  DashboardWidgetSchema,
  normalizeAgentEnvironmentConfig,
  type AgentInboxMessageRecord,
  type AgentInboxMessageStatus,
  type AgentApprovalMode,
  type AgentIconId,
  type AgentMcpBindingRecord,
  type AgentRecord,
  type AgentSessionRecord,
  type AgentSessionStatus,
  type DashboardRecord,
  type DashboardWidget,
  type DashboardWidgetInput,
  AgentStatus,
  ApprovalGrantHint,
  ApprovalGrantRecord,
  ApprovalRecord,
  ApprovalStatus,
  AuditLogRecord,
  type BackgroundAssetRecord,
  BrowserProfileRecord,
  ChannelRecord,
  ChannelWithMembers,
  type GlobalSettings,
  type GlobalSettingsPatch,
  GlobalSettingsSchema,
  type GlobalSettingsSection,
  HealthStatus,
  JobRecord,
  JobStatus,
  JobTriggerType,
  McpConnectionStatus,
  McpDiscoveredTool,
  McpServerRecord,
  McpTransport,
  MemoryItem,
  MemoryTier,
  MessageAttachmentKind,
  MessageAttachmentRecord,
  type MobileDevicePlatform,
  type PairedDeviceRecord,
  type ActivityStepKind,
  type ActivityStepStatus,
  type FeedbackDiagnostics,
  type FeedbackKind,
  type FeedbackReportRecord,
  type FeedbackSeverity,
  type FeedbackStatus,
  type MessageActivityStep,
  MessageRecord,
  MessageSenderType,
  type ProviderKind,
  type ProviderRecord,
  type ReasoningEffort,
  type RiskCategory,
  RecordedStep,
  RiskTier,
  RoutineRecord,
  SharedRowRecord,
  SharedTableRecord,
  SweepTablesInput,
  SweepTablesResult,
  TableColumnDef,
  validateSharedRowData,
  TeachRecordingRecord,
  TeachRecordingStatus,
  TeachTarget,
  TelemetryAnalytics,
  type BillingMode,
  type SubscriptionUsageSummary,
  type TokenAnalyticsBreakdownRow,
  type TokenAnalyticsDailyPoint,
  type TokenAnalyticsSummary,
  type TokenUsageWindowStats,
  VaultHandleRecord,
  VaultKind,
  WebhookLogEntry,
  WebhookRecord,
  RoutineRunSummary,
  type MemoryEntrySource,
  normalizeMemoryTier,
  type MemoryAutoCaptureStatus,
  type MemoryBudgetSummary,
  type SkillRevisionRecord,
  type PublishedSiteRecord,
  type EventSubscriptionRecord,
  type UsageSpendReport,
  type UsageSpendBreakdownRow,
  type UsageSpendDailyRow,
  type ChatBridgeRecord,
  type WorkflowDefinition,
  type WorkflowRunRecord,
} from '@command-center/shared';
import {
  classifyBillingMode,
  computeEstimatedCostUsd,
  PRICING_CATALOG_UPDATED_AT,
} from '../providers/pricingCatalog.js';
import { getProviderFamily } from '../providers/providerCatalog.js';
import { domainMatchesScope, normalizeHost } from '../vault/vaultService.js';

function nowIso(): string {
  return new Date().toISOString();
}

function genId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 12)}`;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function sanitizeSessionPreview(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const clean = raw
    .replace(/```[a-zA-Z0-9_-]*\r?\n?/g, ' ')
    .replace(/```/g, ' ')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*|__|~~|`/g, '')
    .replace(/(^|\s)\*([^*\n]+?)\*(?=\s|[.,!?;:]|$)/g, '$1$2')
    .replace(/(\r?\n)+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return null;
  if (clean.length <= 140) return clean;
  const maxBody = 139;
  let cut = clean.slice(0, maxBody);
  if (!/\s/.test(clean.charAt(maxBody))) {
    const lastSpace = cut.lastIndexOf(' ');
    if (lastSpace > 0) {
      cut = cut.slice(0, lastSpace);
    }
  }
  cut = cut.trimEnd().replace(/[,:;\-]+$/, '');
  if (!cut) cut = clean.slice(0, maxBody);
  return `${cut}…`;
}

const SESSION_STATS_SELECT = `SELECT s.*,
  (SELECT COUNT(*) FROM messages m WHERE m.channel_id = s.channel_id AND m.session_id = s.id AND m.sender_type IN ('user', 'agent')) AS message_count,
  COALESCE(
    (SELECT m.content_md FROM messages m WHERE m.channel_id = s.channel_id AND m.session_id = s.id AND m.sender_type IN ('user', 'agent') ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1),
    NULLIF(TRIM(COALESCE(s.compacted_summary, '')), ''),
    (SELECT m.content_md FROM messages m WHERE m.channel_id = s.channel_id AND m.session_id = s.id ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1)
  ) AS preview`;

export interface RawProviderRow {
  id: string;
  name: string;
  kind: string;
  config_json: string;
  max_slots: number;
  enabled: number;
  health_status: string;
  health_detail: string | null;
  last_latency_ms: number | null;
  last_health_at: string | null;
  created_at: string;
  updated_at: string;
}

interface RawAgentRow {
  id: string;
  slug: string;
  name: string;
  division: string;
  role: string;
  icon: string;
  workspace_path: string;
  primary_provider_id: string | null;
  fallback_provider_id: string | null;
  model_override: string | null;
  reasoning_effort?: string | null;
  browser_profile_id?: string | null;
  privacy_strict: number;
  approval_mode?: string;
  status: string;
  tool_policy_json: string;
  created_at: string;
  updated_at: string;
  dm_channel_id?: string | null;
}

interface RawChannelRow {
  id: string;
  slug: string;
  name: string;
  kind: string;
  agent_id: string | null;
  coordinator_agent_id: string | null;
  max_handoff_hops: number;
  created_at: string;
  updated_at: string;
}

interface RawMessageRow {
  id: string;
  channel_id: string;
  session_id?: string | null;
  job_id: string | null;
  sender_type: string;
  sender_agent_id: string | null;
  provider_id: string | null;
  model_used: string | null;
  content_md: string;
  metadata_json: string;
  created_at: string;
}

interface RawJobRow {
  id: string;
  channel_id: string;
  agent_id: string;
  trigger_type: string;
  status: string;
  provider_id: string | null;
  model_used: string | null;
  step_count: number;
  error_text: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

interface RawMemoryRow {
  id: string;
  agent_id: string;
  tier: string;
  category: string;
  content: string;
  pinned: number;
  source?: string | null;
  auto_captured_at?: string | null;
  undone_at?: string | null;
  created_at: string;
  updated_at: string;
}

interface RawAuditRow {
  id: string;
  job_id: string | null;
  agent_id: string | null;
  action_type: string;
  tool_name: string | null;
  account_scope: string | null;
  input_summary: string | null;
  output_summary: string | null;
  decision: string;
  risk_category?: string | null;
  risk_reason?: string | null;
  duration_ms: number | null;
  created_at: string;
}

interface RawApprovalRow {
  id: string;
  job_id: string;
  channel_id: string | null;
  agent_id: string;
  tool_name: string;
  risk_tier: string;
  account_scope: string | null;
  scope_summary: string;
  payload_json: string;
  edited_payload_json: string | null;
  grant_hint_json?: string | null;
  risk_category?: string | null;
  risk_reason?: string | null;
  status: string;
  decision_note: string | null;
  created_at: string;
  decided_at: string | null;
}

interface RawApprovalGrantRow {
  id: string;
  agent_id: string;
  tool_name: string;
  vault_handle: string | null;
  domain_scope: string | null;
  account_scope: string | null;
  label: string;
  expires_at: string | null;
  use_count: number;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
  updated_at: string;
}

interface RawMcpServerRow {
  id: string;
  name: string;
  transport: string;
  config_json: string;
  account_label: string;
  enabled: number;
  status: string;
  last_error: string | null;
  discovered_tools_json: string;
  created_at: string;
  updated_at: string;
}

interface RawAgentMcpBindingRow {
  id: string;
  agent_id: string;
  mcp_server_id: string;
  account_scope: string;
  allowed_tools_json: string;
  require_approval_overrides_json: string;
  created_at: string;
  updated_at: string;
}

interface RawRoutineRow {
  id: string;
  name: string;
  agent_id: string;
  channel_id: string;
  cron_expr: string;
  timezone: string;
  prompt_md: string;
  quiet_exit_enabled: number;
  enabled: number;
  last_run_at: string | null;
  last_status: string | null;
  next_run_at: string | null;
  created_at: string;
  updated_at: string;
}

interface RawWebhookRow {
  id: string;
  name: string;
  slug: string;
  agent_id: string;
  channel_id: string;
  secret_hash: string;
  prompt_template: string;
  quiet_exit_enabled: number;
  enabled: number;
  last_triggered_at: string | null;
  trigger_count: number;
  created_at: string;
  updated_at: string;
}

interface RawVaultHandleRow {
  id: string;
  handle: string;
  label: string;
  kind: string;
  domain_scope: string | null;
  username_hint: string | null;
  allowed_agent_ids_json: string;
  has_password: number;
  has_totp: number;
  has_secret_value: number;
  meta_json?: string;
  created_at: string;
  updated_at: string;
}

interface RawBrowserProfileRow {
  id: string;
  name: string;
  slug: string;
  agent_id: string | null;
  user_data_dir: string;
  headless_default: number;
  created_at: string;
  updated_at: string;
}

interface RawTeachRecordingRow {
  id: string;
  agent_id: string;
  profile_id: string;
  name: string;
  target?: string | null;
  status: string;
  steps_json: string;
  draft_skill_md: string;
  saved_skill_filename: string | null;
  created_at: string;
  updated_at: string;
}

interface RawSharedTableRow {
  id: string;
  name: string;
  slug: string;
  description: string;
  columns_json: string;
  is_scratch?: number;
  expires_at?: string | null;
  created_at: string;
  updated_at: string;
  row_count?: number;
}

interface RawSharedRowRecord {
  id: string;
  table_id: string;
  data_json: string;
  created_by: string;
  created_at: string;
  updated_at: string;
}

interface RawDashboardRow {
  id: string;
  slug: string;
  title: string;
  description: string;
  owner_agent_id: string | null;
  widgets_json: string;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export class CommandCenterStore {
  public readonly db: DatabaseSync;

  constructor(dbPath: string) {
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.migrate();
    this.recoverStaleRuns();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS providers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        config_json TEXT NOT NULL DEFAULT '{}',
        max_slots INTEGER NOT NULL DEFAULT 2,
        enabled INTEGER NOT NULL DEFAULT 1,
        health_status TEXT NOT NULL DEFAULT 'unknown',
        health_detail TEXT,
        last_latency_ms INTEGER,
        last_health_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        division TEXT NOT NULL DEFAULT 'Command',
        role TEXT NOT NULL DEFAULT 'Specialist Agent',
        icon TEXT NOT NULL DEFAULT 'terminal-dev',
        workspace_path TEXT NOT NULL,
        primary_provider_id TEXT REFERENCES providers(id) ON DELETE SET NULL,
        fallback_provider_id TEXT REFERENCES providers(id) ON DELETE SET NULL,
        model_override TEXT,
        privacy_strict INTEGER NOT NULL DEFAULT 0,
        approval_mode TEXT NOT NULL DEFAULT 'inherit_global',
        status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'executing', 'awaiting_auth', 'offline')),
        tool_policy_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS channels (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('dm', 'room')),
        agent_id TEXT REFERENCES agents(id) ON DELETE CASCADE,
        coordinator_agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
        max_handoff_hops INTEGER NOT NULL DEFAULT 4,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS channel_members (
        channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
        agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        PRIMARY KEY (channel_id, agent_id)
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
        job_id TEXT,
        sender_type TEXT NOT NULL CHECK (sender_type IN ('user', 'agent', 'system')),
        sender_agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
        provider_id TEXT,
        model_used TEXT,
        content_md TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_channel_created ON messages(channel_id, created_at);

      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
        agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        trigger_type TEXT NOT NULL DEFAULT 'chat' CHECK (trigger_type IN ('chat', 'cron', 'webhook', 'handoff')),
        status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'awaiting_approval', 'completed', 'quiet_exit', 'failed', 'cancelled')),
        provider_id TEXT,
        model_used TEXT,
        step_count INTEGER NOT NULL DEFAULT 0,
        error_text TEXT,
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_jobs_status_created ON jobs(status, created_at);

      CREATE TABLE IF NOT EXISTS memory_items (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        tier TEXT NOT NULL DEFAULT 'essential' CHECK (tier IN ('essential', 'searchable', 'core', 'archive')),
        category TEXT NOT NULL DEFAULT 'fact',
        content TEXT NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0,
        source TEXT NOT NULL DEFAULT 'manual',
        auto_captured_at TEXT,
        undone_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memory_agent_tier ON memory_items(agent_id, tier, pinned);

      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
        content,
        category,
        agent_id UNINDEXED,
        item_id UNINDEXED
      );

      CREATE TRIGGER IF NOT EXISTS memory_items_ai AFTER INSERT ON memory_items BEGIN
        INSERT INTO memory_fts(content, category, agent_id, item_id)
        VALUES (new.content, new.category, new.agent_id, new.id);
      END;

      CREATE TRIGGER IF NOT EXISTS memory_items_ad AFTER DELETE ON memory_items BEGIN
        DELETE FROM memory_fts WHERE item_id = old.id;
      END;

      CREATE TRIGGER IF NOT EXISTS memory_items_au AFTER UPDATE ON memory_items BEGIN
        DELETE FROM memory_fts WHERE item_id = old.id;
        INSERT INTO memory_fts(content, category, agent_id, item_id)
        VALUES (new.content, new.category, new.agent_id, new.id);
      END;

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        job_id TEXT,
        agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
        action_type TEXT NOT NULL,
        tool_name TEXT,
        account_scope TEXT,
        input_summary TEXT,
        output_summary TEXT,
        decision TEXT NOT NULL,
        risk_category TEXT,
        risk_reason TEXT,
        duration_ms INTEGER,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);

      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        channel_id TEXT,
        agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        tool_name TEXT NOT NULL,
        risk_tier TEXT NOT NULL,
        account_scope TEXT,
        scope_summary TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        edited_payload_json TEXT,
        grant_hint_json TEXT,
        risk_category TEXT,
        risk_reason TEXT,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'edited_approved', 'denied', 'expired')),
        decision_note TEXT,
        created_at TEXT NOT NULL,
        decided_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_approvals_status_created ON approvals(status, created_at DESC);

      CREATE TABLE IF NOT EXISTS approval_grants (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        tool_name TEXT NOT NULL,
        vault_handle TEXT,
        domain_scope TEXT,
        account_scope TEXT,
        label TEXT NOT NULL DEFAULT '',
        expires_at TEXT,
        use_count INTEGER NOT NULL DEFAULT 0,
        last_used_at TEXT,
        revoked_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_approval_grants_lookup ON approval_grants(agent_id, tool_name, revoked_at);

      CREATE TABLE IF NOT EXISTS message_steps (
        id TEXT PRIMARY KEY,
        message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        channel_id TEXT NOT NULL,
        job_id TEXT,
        seq INTEGER NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        label TEXT NOT NULL,
        tool_name TEXT,
        source TEXT,
        target_summary TEXT,
        summary TEXT,
        reasoning_text TEXT,
        input_args_json TEXT,
        output_text TEXT,
        decision TEXT,
        risk_category TEXT,
        risk_reason TEXT,
        model_used TEXT,
        input_tokens INTEGER,
        output_tokens INTEGER,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        duration_ms INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_message_steps_message ON message_steps(message_id, seq);

      CREATE TABLE IF NOT EXISTS mcp_servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        transport TEXT NOT NULL CHECK (transport IN ('stdio', 'sse', 'streamable_http')),
        config_json TEXT NOT NULL DEFAULT '{}',
        account_label TEXT NOT NULL DEFAULT 'default',
        enabled INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'disconnected' CHECK (status IN ('disconnected', 'connecting', 'connected', 'error')),
        last_error TEXT,
        discovered_tools_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_mcp_bindings (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        mcp_server_id TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
        account_scope TEXT NOT NULL,
        allowed_tools_json TEXT NOT NULL DEFAULT '[]',
        require_approval_overrides_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (agent_id, mcp_server_id)
      );

      CREATE TABLE IF NOT EXISTS routines (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
        cron_expr TEXT NOT NULL,
        timezone TEXT NOT NULL DEFAULT 'UTC',
        prompt_md TEXT NOT NULL,
        quiet_exit_enabled INTEGER NOT NULL DEFAULT 1,
        enabled INTEGER NOT NULL DEFAULT 1,
        last_run_at TEXT,
        last_status TEXT,
        next_run_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS webhooks (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        slug TEXT NOT NULL UNIQUE,
        agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
        secret_hash TEXT NOT NULL,
        prompt_template TEXT NOT NULL,
        quiet_exit_enabled INTEGER NOT NULL DEFAULT 1,
        enabled INTEGER NOT NULL DEFAULT 1,
        last_triggered_at TEXT,
        trigger_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS webhook_logs (
        id TEXT PRIMARY KEY,
        webhook_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'accepted',
        status_code INTEGER NOT NULL DEFAULT 202,
        success INTEGER NOT NULL DEFAULT 1,
        job_id TEXT,
        payload_preview TEXT,
        summary TEXT,
        error TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_webhook_logs_webhook_created ON webhook_logs(webhook_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS routine_runs (
        id TEXT PRIMARY KEY,
        routine_id TEXT NOT NULL,
        job_id TEXT,
        status TEXT NOT NULL DEFAULT 'started',
        started_at TEXT NOT NULL,
        finished_at TEXT,
        duration_ms INTEGER,
        error TEXT,
        summary TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_routine_runs_routine_started ON routine_runs(routine_id, started_at DESC);

      CREATE TABLE IF NOT EXISTS vault_handles (
        id TEXT PRIMARY KEY,
        handle TEXT NOT NULL UNIQUE,
        label TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'login',
        domain_scope TEXT,
        username_hint TEXT,
        allowed_agent_ids_json TEXT NOT NULL DEFAULT '[]',
        has_password INTEGER NOT NULL DEFAULT 0,
        has_totp INTEGER NOT NULL DEFAULT 0,
        has_secret_value INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS browser_profiles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        slug TEXT NOT NULL UNIQUE,
        agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
        user_data_dir TEXT NOT NULL,
        headless_default INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS teach_recordings (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        profile_id TEXT NOT NULL,
        name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'recording' CHECK (status IN ('recording', 'drafted', 'saved')),
        steps_json TEXT NOT NULL DEFAULT '[]',
        draft_skill_md TEXT NOT NULL DEFAULT '',
        saved_skill_filename TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS shared_tables (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        slug TEXT NOT NULL UNIQUE,
        description TEXT NOT NULL DEFAULT '',
        columns_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS shared_rows (
        id TEXT PRIMARY KEY,
        table_id TEXT NOT NULL REFERENCES shared_tables(id) ON DELETE CASCADE,
        data_json TEXT NOT NULL DEFAULT '{}',
        created_by TEXT NOT NULL DEFAULT 'user',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_shared_rows_table ON shared_rows(table_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS dashboards (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        owner_agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
        widgets_json TEXT NOT NULL DEFAULT '[]',
        created_by TEXT NOT NULL DEFAULT 'user',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS message_attachments (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
        message_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('image', 'file')),
        filename TEXT NOT NULL,
        stored_name TEXT NOT NULL,
        workspace_rel_path TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        text_preview TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_attachments_message ON message_attachments(message_id);

      CREATE TABLE IF NOT EXISTS agent_sessions (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
        title TEXT NOT NULL DEFAULT 'New Chat',
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
        compacted_summary TEXT,
        compacted_up_to_msg_id TEXT,
        compacted_at TEXT,
        compacted_turn_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        archived_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_agent_sessions_agent_status ON agent_sessions(agent_id, status, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_agent_sessions_channel_status ON agent_sessions(channel_id, status);
      CREATE INDEX IF NOT EXISTS idx_attachments_agent_channel ON message_attachments(agent_id, channel_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS schema_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS global_settings (
        id TEXT PRIMARY KEY CHECK (id = 'default'),
        appearance_json TEXT NOT NULL DEFAULT '{}',
        context_memory_json TEXT NOT NULL DEFAULT '{}',
        providers_json TEXT NOT NULL DEFAULT '{}',
        composio_json TEXT NOT NULL DEFAULT '{}',
        skills_json TEXT NOT NULL DEFAULT '{}',
        security_json TEXT NOT NULL DEFAULT '{}',
        notifications_backup_json TEXT NOT NULL DEFAULT '{}',
        advanced_json TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS background_assets (
        id TEXT PRIMARY KEY,
        filename TEXT NOT NULL,
        stored_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS feedback_reports (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        steps_to_reproduce TEXT,
        expected_behavior TEXT,
        actual_behavior TEXT,
        proposed_solution TEXT,
        severity TEXT NOT NULL DEFAULT 'medium',
        component TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        agent_id TEXT,
        agent_name TEXT,
        channel_id TEXT,
        source TEXT NOT NULL DEFAULT 'agent',
        diagnostics_json TEXT,
        github_issue_url TEXT,
        github_issue_number INTEGER,
        resolved_version TEXT,
        resolved_at TEXT,
        resolved_issue_number INTEGER,
        completion_seen_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_feedback_reports_created ON feedback_reports(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_feedback_reports_kind_status ON feedback_reports(kind, status);

      CREATE TABLE IF NOT EXISTS token_usage_ledger (
        id TEXT PRIMARY KEY,
        job_id TEXT,
        agent_id TEXT NOT NULL,
        channel_id TEXT,
        provider_id TEXT,
        provider_kind TEXT,
        model_id TEXT,
        billing_mode TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        uncached_input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cached_tokens INTEGER NOT NULL DEFAULT 0,
        reasoning_tokens INTEGER NOT NULL DEFAULT 0,
        estimated_cost_usd REAL NOT NULL DEFAULT 0,
        usage_source TEXT NOT NULL DEFAULT 'estimated',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_token_usage_created ON token_usage_ledger(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_token_usage_provider_created ON token_usage_ledger(provider_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_token_usage_agent_created ON token_usage_ledger(agent_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS agent_inbox_messages (
        id TEXT PRIMARY KEY,
        from_agent_id TEXT NOT NULL,
        from_agent_slug TEXT NOT NULL,
        from_agent_name TEXT NOT NULL,
        to_agent_id TEXT NOT NULL,
        to_agent_slug TEXT NOT NULL,
        to_agent_name TEXT NOT NULL,
        subject TEXT NOT NULL,
        body TEXT NOT NULL,
        payload_json TEXT,
        status TEXT NOT NULL DEFAULT 'unread',
        reply_to_id TEXT,
        created_at TEXT NOT NULL,
        read_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_agent_inbox_to_status_created ON agent_inbox_messages(to_agent_id, status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_agent_inbox_from_created ON agent_inbox_messages(from_agent_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS paired_devices (
        id TEXT PRIMARY KEY,
        device_name TEXT NOT NULL,
        platform TEXT NOT NULL,
        app_version TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        last_seen_at TEXT,
        revoked_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_paired_devices_token_hash ON paired_devices(token_hash);

      CREATE TABLE IF NOT EXISTS memory_auto_capture_meta (
        agent_id TEXT PRIMARY KEY,
        run_count INTEGER NOT NULL DEFAULT 0,
        captured_count INTEGER NOT NULL DEFAULT 0,
        last_run_at TEXT,
        last_captured_at TEXT,
        last_status TEXT NOT NULL DEFAULT 'never',
        last_skip_reason TEXT,
        last_captured_ids_json TEXT NOT NULL DEFAULT '[]'
      );

      CREATE TABLE IF NOT EXISTS skill_revisions (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        skill_filename TEXT NOT NULL,
        skill_name TEXT NOT NULL,
        step_index INTEGER NOT NULL DEFAULT 0,
        original_step_text TEXT NOT NULL,
        proposed_step_text TEXT NOT NULL,
        reason TEXT NOT NULL,
        trigger_type TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_skill_revisions_agent ON skill_revisions(agent_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS published_sites (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        agent_id TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        entry_file TEXT NOT NULL DEFAULT 'index.html',
        public_access INTEGER NOT NULL DEFAULT 0,
        local_url TEXT NOT NULL,
        remote_url TEXT,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS event_subscriptions (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        channel_id TEXT,
        job_id TEXT,
        event_type TEXT NOT NULL,
        match_key TEXT NOT NULL,
        resume_prompt TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'waiting',
        expires_at TEXT,
        triggered_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_event_subscriptions_status ON event_subscriptions(status, event_type, match_key);

      CREATE TABLE IF NOT EXISTS chat_bridges (
        id TEXT PRIMARY KEY,
        platform TEXT NOT NULL,
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'connected',
        default_agent_id TEXT,
        channel_id TEXT,
        vault_token_handle TEXT,
        vault_secret_handle TEXT,
        allow_approvals INTEGER NOT NULL DEFAULT 0,
        allow_digest_routing INTEGER NOT NULL DEFAULT 0,
        allowed_external_users_json TEXT NOT NULL DEFAULT '[]',
        webhook_url TEXT,
        last_inbound_at TEXT,
        last_error TEXT,
        config_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workflows (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        nodes_json TEXT NOT NULL DEFAULT '[]',
        edges_json TEXT NOT NULL DEFAULT '[]',
        last_run_at TEXT,
        last_status TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workflow_runs (
        id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL,
        status TEXT NOT NULL,
        trigger_type TEXT NOT NULL,
        node_states_json TEXT NOT NULL DEFAULT '{}',
        pending_approval_node_id TEXT,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        error TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_workflow_runs_workflow ON workflow_runs(workflow_id, started_at DESC);
    `);

    // Idempotent Wave 10 upgrade for memory_items CHECK constraint to allow essential/searchable tiers
    {
      const memoryTblSqlRow = this.db
        .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'memory_items'")
        .get() as unknown as { sql?: string } | undefined;
      if (memoryTblSqlRow?.sql && !memoryTblSqlRow.sql.includes("'essential'")) {
        this.db.exec('PRAGMA foreign_keys = OFF;');
        this.db.exec('BEGIN;');
        try {
          this.db.exec(`
            CREATE TABLE memory_items_new (
              id TEXT PRIMARY KEY,
              agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
              tier TEXT NOT NULL DEFAULT 'essential' CHECK (tier IN ('essential', 'searchable', 'core', 'archive')),
              category TEXT NOT NULL DEFAULT 'fact',
              content TEXT NOT NULL,
              pinned INTEGER NOT NULL DEFAULT 0,
              source TEXT NOT NULL DEFAULT 'manual',
              auto_captured_at TEXT,
              undone_at TEXT,
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL
            );
            INSERT INTO memory_items_new (id, agent_id, tier, category, content, pinned, source, auto_captured_at, undone_at, created_at, updated_at)
              SELECT id, agent_id, tier, category, content, pinned, source, auto_captured_at, undone_at, created_at, updated_at FROM memory_items;
            DROP TABLE memory_items;
            ALTER TABLE memory_items_new RENAME TO memory_items;
            CREATE INDEX IF NOT EXISTS idx_memory_agent_tier ON memory_items(agent_id, tier, pinned);
            CREATE TRIGGER IF NOT EXISTS memory_items_ai AFTER INSERT ON memory_items BEGIN
              INSERT INTO memory_fts(content, category, agent_id, item_id)
              VALUES (new.content, new.category, new.agent_id, new.id);
            END;
            CREATE TRIGGER IF NOT EXISTS memory_items_ad AFTER DELETE ON memory_items BEGIN
              DELETE FROM memory_fts WHERE item_id = old.id;
            END;
            CREATE TRIGGER IF NOT EXISTS memory_items_au AFTER UPDATE ON memory_items BEGIN
              DELETE FROM memory_fts WHERE item_id = old.id;
              INSERT INTO memory_fts(content, category, agent_id, item_id)
              VALUES (new.content, new.category, new.agent_id, new.id);
            END;
          `);
          this.db.exec('COMMIT;');
        } catch (err) {
          this.db.exec('ROLLBACK;');
          this.db.exec('PRAGMA foreign_keys = ON;');
          throw err;
        }
        this.db.exec('PRAGMA foreign_keys = ON;');
      }
    }

    // Idempotent column upgrades for pre-Phase-2 SQLite databases
    const agentCols = new Set(
      (this.db.prepare('PRAGMA table_info(agents)').all() as unknown as Array<{ name: string }>).map((c) => c.name),
    );
    if (!agentCols.has('icon')) {
      this.db.exec(`ALTER TABLE agents ADD COLUMN icon TEXT NOT NULL DEFAULT 'terminal-dev';`);
      this.db.exec(`UPDATE agents SET icon = 'strategy-map' WHERE slug = 'coordinator';`);
      this.db.exec(`UPDATE agents SET icon = 'code-editor' WHERE slug = 'engineer';`);
      this.db.exec(`UPDATE agents SET icon = 'doc-writer' WHERE slug = 'researcher';`);
    }
    if (!agentCols.has('reasoning_effort')) {
      this.db.exec(`ALTER TABLE agents ADD COLUMN reasoning_effort TEXT;`);
    }
    const gsCols = new Set(
      (this.db.prepare('PRAGMA table_info(global_settings)').all() as unknown as Array<{ name: string }>).map((c) => c.name),
    );
    if (!gsCols.has('desktop_environments_json')) {
      this.db.exec(`ALTER TABLE global_settings ADD COLUMN desktop_environments_json TEXT NOT NULL DEFAULT '{}';`);
    }
    if (!gsCols.has('composio_json')) {
      this.db.exec(`ALTER TABLE global_settings ADD COLUMN composio_json TEXT NOT NULL DEFAULT '{}';`);
    }

    // One-time migration dropping narrow CHECK constraint on providers.kind for Claude/ChatGPT/Grok
    const provMig = this.db
      .prepare('SELECT value FROM schema_meta WHERE key = ?')
      .get('migration_providers_multi_v1') as unknown as { value: string } | undefined;
    if (!provMig) {
      const tblSqlRow = this.db
        .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'providers'")
        .get() as unknown as { sql?: string } | undefined;
      if (tblSqlRow?.sql && tblSqlRow.sql.includes('CHECK')) {
        this.db.exec('PRAGMA foreign_keys = OFF;');
        this.db.exec('BEGIN;');
        try {
          this.db.exec(`
            CREATE TABLE providers_new (
              id TEXT PRIMARY KEY,
              name TEXT NOT NULL,
              kind TEXT NOT NULL,
              config_json TEXT NOT NULL DEFAULT '{}',
              max_slots INTEGER NOT NULL DEFAULT 2,
              enabled INTEGER NOT NULL DEFAULT 1,
              health_status TEXT NOT NULL DEFAULT 'unknown',
              health_detail TEXT,
              last_latency_ms INTEGER,
              last_health_at TEXT,
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL
            );
            INSERT INTO providers_new SELECT * FROM providers;
            DROP TABLE providers;
            ALTER TABLE providers_new RENAME TO providers;
          `);
          this.db.exec('COMMIT;');
        } catch (err) {
          this.db.exec('ROLLBACK;');
          this.db.exec('PRAGMA foreign_keys = ON;');
          throw err;
        }
        this.db.exec('PRAGMA foreign_keys = ON;');
      }
      this.db
        .prepare('INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?, ?)')
        .run('migration_providers_multi_v1', nowIso());
    }

    const approvalCols = new Set(
      (this.db.prepare('PRAGMA table_info(approvals)').all() as unknown as Array<{ name: string }>).map((c) => c.name),
    );
    if (!approvalCols.has('channel_id')) {
      this.db.exec('ALTER TABLE approvals ADD COLUMN channel_id TEXT;');
    }
    if (!approvalCols.has('account_scope')) {
      this.db.exec('ALTER TABLE approvals ADD COLUMN account_scope TEXT;');
    }
    if (!approvalCols.has('decision_note')) {
      this.db.exec('ALTER TABLE approvals ADD COLUMN decision_note TEXT;');
    }
    if (!approvalCols.has('grant_hint_json')) {
      this.db.exec('ALTER TABLE approvals ADD COLUMN grant_hint_json TEXT;');
    }
    if (!approvalCols.has('risk_category')) {
      this.db.exec('ALTER TABLE approvals ADD COLUMN risk_category TEXT;');
    }
    if (!approvalCols.has('risk_reason')) {
      this.db.exec('ALTER TABLE approvals ADD COLUMN risk_reason TEXT;');
    }

    const auditCols = new Set(
      (this.db.prepare('PRAGMA table_info(audit_logs)').all() as unknown as Array<{ name: string }>).map((c) => c.name),
    );
    if (!auditCols.has('risk_category')) {
      this.db.exec('ALTER TABLE audit_logs ADD COLUMN risk_category TEXT;');
    }
    if (!auditCols.has('risk_reason')) {
      this.db.exec('ALTER TABLE audit_logs ADD COLUMN risk_reason TEXT;');
    }

    // Embedded Browser & Live Environment columns (idempotent)
    if (!agentCols.has('browser_profile_id')) {
      this.db.exec('ALTER TABLE agents ADD COLUMN browser_profile_id TEXT;');
    }
    if (!agentCols.has('approval_mode')) {
      this.db.exec("ALTER TABLE agents ADD COLUMN approval_mode TEXT NOT NULL DEFAULT 'inherit_global';");
    }

    const vaultCols = new Set(
      (this.db.prepare('PRAGMA table_info(vault_handles)').all() as unknown as Array<{ name: string }>).map((c) => c.name),
    );
    if (!vaultCols.has('meta_json')) {
      this.db.exec("ALTER TABLE vault_handles ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}';");
    }

    const msgCols = new Set(
      (this.db.prepare('PRAGMA table_info(messages)').all() as unknown as Array<{ name: string }>).map((c) => c.name),
    );
    if (!msgCols.has('session_id')) {
      this.db.exec('ALTER TABLE messages ADD COLUMN session_id TEXT;');
    }
    this.db.exec(
      'CREATE INDEX IF NOT EXISTS idx_messages_channel_session ON messages(channel_id, session_id, created_at);',
    );

    const sessionCols = new Set(
      (this.db.prepare('PRAGMA table_info(agent_sessions)').all() as unknown as Array<{ name: string }>).map(
        (c) => c.name,
      ),
    );
    if (!sessionCols.has('last_provider_input_tokens')) {
      this.db.exec('ALTER TABLE agent_sessions ADD COLUMN last_provider_input_tokens INTEGER;');
    }
    if (!sessionCols.has('last_provider_output_tokens')) {
      this.db.exec('ALTER TABLE agent_sessions ADD COLUMN last_provider_output_tokens INTEGER;');
    }
    if (!sessionCols.has('last_provider_cached_tokens')) {
      this.db.exec('ALTER TABLE agent_sessions ADD COLUMN last_provider_cached_tokens INTEGER;');
    }
    if (!sessionCols.has('last_usage_at')) {
      this.db.exec('ALTER TABLE agent_sessions ADD COLUMN last_usage_at TEXT;');
    }
    if (!sessionCols.has('usage_source')) {
      this.db.exec('ALTER TABLE agent_sessions ADD COLUMN usage_source TEXT;');
    }

    // Idempotent Wave 9 migrations for memory_items auto-capture fields
    const memoryCols = new Set(
      (this.db.prepare('PRAGMA table_info(memory_items)').all() as unknown as Array<{ name: string }>).map(
        (c) => c.name,
      ),
    );
    if (!memoryCols.has('source')) {
      this.db.exec("ALTER TABLE memory_items ADD COLUMN source TEXT NOT NULL DEFAULT 'manual';");
    }
    if (!memoryCols.has('auto_captured_at')) {
      this.db.exec('ALTER TABLE memory_items ADD COLUMN auto_captured_at TEXT;');
    }
    if (!memoryCols.has('undone_at')) {
      this.db.exec('ALTER TABLE memory_items ADD COLUMN undone_at TEXT;');
    }

    const tokenCols = new Set(
      (this.db.prepare('PRAGMA table_info(token_usage_ledger)').all() as unknown as Array<{ name: string }>).map(
        (c) => c.name,
      ),
    );
    if (!tokenCols.has('uncached_input_tokens')) {
      this.db.exec('ALTER TABLE token_usage_ledger ADD COLUMN uncached_input_tokens INTEGER NOT NULL DEFAULT 0;');
    }
    if (!tokenCols.has('reasoning_tokens')) {
      this.db.exec('ALTER TABLE token_usage_ledger ADD COLUMN reasoning_tokens INTEGER NOT NULL DEFAULT 0;');
    }

    const feedbackCols = new Set(
      (this.db.prepare('PRAGMA table_info(feedback_reports)').all() as unknown as Array<{ name: string }>).map(
        (c) => c.name,
      ),
    );
    if (!feedbackCols.has('resolved_version')) {
      this.db.exec('ALTER TABLE feedback_reports ADD COLUMN resolved_version TEXT;');
    }
    if (!feedbackCols.has('resolved_at')) {
      this.db.exec('ALTER TABLE feedback_reports ADD COLUMN resolved_at TEXT;');
    }
    if (!feedbackCols.has('resolved_issue_number')) {
      this.db.exec('ALTER TABLE feedback_reports ADD COLUMN resolved_issue_number INTEGER;');
    }
    if (!feedbackCols.has('completion_seen_at')) {
      this.db.exec('ALTER TABLE feedback_reports ADD COLUMN completion_seen_at TEXT;');
    }

    // One-time backfill granting dashboard_* built-in tools to existing agents
    const dashMig = this.db
      .prepare('SELECT value FROM schema_meta WHERE key = ?')
      .get('migration_dashboards_tools_v1') as unknown as { value: string } | undefined;
    if (!dashMig) {
      const dashTools = ['dashboard_list', 'dashboard_create', 'dashboard_upsert_widget', 'dashboard_delete_widget'];
      const agentRows = this.db
        .prepare('SELECT id, tool_policy_json FROM agents')
        .all() as unknown as Array<{ id: string; tool_policy_json: string }>;
      const upd = this.db.prepare('UPDATE agents SET tool_policy_json = ?, updated_at = ? WHERE id = ?');
      const now = nowIso();
      for (const ar of agentRows) {
        const policy = safeJsonParse<Record<string, unknown>>(ar.tool_policy_json, {});
        if (Array.isArray(policy.allowedBuiltInTools)) {
          const list = new Set(policy.allowedBuiltInTools.map((x) => String(x)));
          let changed = false;
          for (const t of dashTools) {
            if (!list.has(t)) {
              list.add(t);
              changed = true;
            }
          }
          if (changed) {
            policy.allowedBuiltInTools = Array.from(list);
            upd.run(JSON.stringify(policy), now, ar.id);
          }
        }
      }
      this.db
        .prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)')
        .run('migration_dashboards_tools_v1', now);
    }

    // One-time migration normalizing any legacy icon IDs on existing databases to neutral IDs
    const neutralIconsMig = this.db
      .prepare('SELECT value FROM schema_meta WHERE key = ?')
      .get('migration_neutral_icons_v1') as unknown as { value: string } | undefined;
    if (!neutralIconsMig) {
      const rows = this.db.prepare('SELECT id, slug, icon FROM agents').all() as unknown as Array<{
        id: string;
        slug: string;
        icon: string;
      }>;
      const updateStmt = this.db.prepare('UPDATE agents SET icon = ? WHERE id = ?');
      for (const r of rows) {
        if (!AgentIconIdSchema.safeParse(r.icon).success) {
          const fallback =
            r.slug === 'coordinator'
              ? 'strategy-map'
              : r.slug === 'engineer'
                ? 'code-editor'
                : r.slug === 'researcher'
                  ? 'doc-writer'
                  : 'terminal-dev';
          updateStmt.run(fallback, r.id);
        }
      }
      this.db
        .prepare('INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?, ?)')
        .run('migration_neutral_icons_v1', nowIso());
    }

    // One-time migration upgrading untouched default ACP/API provider configs and removing empty orphan rooms
    const provUpgradeMig = this.db
      .prepare('SELECT value FROM schema_meta WHERE key = ?')
      .get('migration_default_provider_upgrade_v1') as unknown as { value: string } | undefined;
    if (!provUpgradeMig) {
      const provRows = this.db
        .prepare('SELECT id, name, kind, config_json, enabled FROM providers')
        .all() as unknown as Array<{
          id: string;
          name: string;
          kind: string;
          config_json: string;
          enabled: number;
        }>;
      for (const p of provRows) {
        const cfg = safeJsonParse<Record<string, unknown>>(p.config_json, {});
        let nextName = p.name;
        let nextCfg = cfg;
        let changed = false;

        if (p.id === 'local-openai-default' && p.kind === 'openai_compat' && p.name !== 'Local Server (OpenAI-Compat)') {
          nextName = 'Local Server (OpenAI-Compat)';
          changed = true;
        }
        if (p.id === 'google-acp-default' && p.kind === 'google_acp') {
          const cmd = String(cfg.command ?? '').trim().toLowerCase();
          const args = Array.isArray(cfg.args) ? cfg.args.map(String) : [];
          if (cmd === 'gemini' && args.length === 1 && args[0] === '--acp') {
            nextName = 'Google Antigravity (ACP)';
            nextCfg = { ...cfg, command: 'agy', args: ['acp'] };
            changed = true;
          }
        }
        if (p.id === 'gemini-api-default' && p.kind === 'gemini_api' && !p.enabled && cfg.model === 'gemini-2.5-flash') {
          nextCfg = { ...cfg, model: 'gemini-helium' };
          changed = true;
        }
        if (changed) {
          this.db
            .prepare('UPDATE providers SET name = ?, config_json = ?, updated_at = ? WHERE id = ?')
            .run(nextName, JSON.stringify(nextCfg), nowIso(), p.id);
        }
      }
      this.db
        .prepare(
          `DELETE FROM channels
           WHERE kind = 'room'
             AND coordinator_agent_id IS NULL
             AND NOT EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id = channels.id)`,
        )
        .run();
      this.db
        .prepare('INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?, ?)')
        .run('migration_default_provider_upgrade_v1', nowIso());
    }

    // One-time backfill granting expanded browser, vault autofill & terminal_exec tools
    const envMig = this.db
      .prepare('SELECT value FROM schema_meta WHERE key = ?')
      .get('migration_env_browser_v1') as unknown as { value: string } | undefined;
    if (!envMig) {
      const browserTools = [
        'browser_open',
        'browser_list_tabs',
        'browser_type',
        'browser_fill_fields',
        'browser_scroll',
        'browser_select',
        'browser_wait',
        'browser_screenshot',
        'browser_close_tab',
      ];
      const alwaysTools = [
        'vault_fill_login',
        'vault_fill_totp',
        'vault_fill_card',
        'vault_fill_contact',
        'terminal_exec',
      ];
      const agentRows = this.db
        .prepare('SELECT id, tool_policy_json FROM agents')
        .all() as unknown as Array<{ id: string; tool_policy_json: string }>;
      const upd = this.db.prepare('UPDATE agents SET tool_policy_json = ?, updated_at = ? WHERE id = ?');
      const now = nowIso();
      for (const ar of agentRows) {
        const policy = safeJsonParse<Record<string, unknown>>(ar.tool_policy_json, {});
        if (Array.isArray(policy.allowedBuiltInTools)) {
          const list = new Set(policy.allowedBuiltInTools.map((x) => String(x)));
          let changed = false;
          const allowBrowser = policy.isolatedBrowser !== false;
          for (const t of allowBrowser ? [...browserTools, ...alwaysTools] : alwaysTools) {
            if (!list.has(t)) {
              list.add(t);
              changed = true;
            }
          }
          if (changed) {
            policy.allowedBuiltInTools = Array.from(list);
            upd.run(JSON.stringify(policy), now, ar.id);
          }
        }
      }
      this.db
        .prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)')
        .run('migration_env_browser_v1', now);
    }

    // One-time backfill granting browser_hover and browser_drag mouse tools to existing browser-enabled agents
    const mouseMig = this.db
      .prepare('SELECT value FROM schema_meta WHERE key = ?')
      .get('migration_browser_mouse_v1') as unknown as { value: string } | undefined;
    if (!mouseMig) {
      const mouseTools = ['browser_hover', 'browser_drag'];
      const agentRows = this.db
        .prepare('SELECT id, tool_policy_json FROM agents')
        .all() as unknown as Array<{ id: string; tool_policy_json: string }>;
      const upd = this.db.prepare('UPDATE agents SET tool_policy_json = ?, updated_at = ? WHERE id = ?');
      const now = nowIso();
      for (const ar of agentRows) {
        const policy = safeJsonParse<Record<string, unknown>>(ar.tool_policy_json, {});
        if (policy.isolatedBrowser === false) continue;
        if (Array.isArray(policy.allowedBuiltInTools)) {
          const list = new Set(policy.allowedBuiltInTools.map((x) => String(x)));
          let changed = false;
          for (const t of mouseTools) {
            if (!list.has(t)) {
              list.add(t);
              changed = true;
            }
          }
          if (changed) {
            policy.allowedBuiltInTools = Array.from(list);
            upd.run(JSON.stringify(policy), now, ar.id);
          }
        }
      }
      this.db
        .prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)')
        .run('migration_browser_mouse_v1', now);
    }

    // One-time backfill granting UI appearance tools to existing agents
    const uiAppearanceMig = this.db
      .prepare('SELECT value FROM schema_meta WHERE key = ?')
      .get('migration_ui_appearance_tools_v1') as unknown as { value: string } | undefined;
    if (!uiAppearanceMig) {
      const uiTools = ['ui_get_appearance', 'ui_update_appearance'];
      const agentRows = this.db
        .prepare('SELECT id, tool_policy_json FROM agents')
        .all() as unknown as Array<{ id: string; tool_policy_json: string }>;
      const upd = this.db.prepare('UPDATE agents SET tool_policy_json = ?, updated_at = ? WHERE id = ?');
      const now = nowIso();
      for (const ar of agentRows) {
        const policy = safeJsonParse<Record<string, unknown>>(ar.tool_policy_json, {});
        if (Array.isArray(policy.allowedBuiltInTools)) {
          const list = new Set(policy.allowedBuiltInTools.map((x) => String(x)));
          let changed = false;
          for (const t of uiTools) {
            if (!list.has(t)) {
              list.add(t);
              changed = true;
            }
          }
          if (changed) {
            policy.allowedBuiltInTools = Array.from(list);
            upd.run(JSON.stringify(policy), now, ar.id);
          }
        }
      }
      this.db
        .prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)')
        .run('migration_ui_appearance_tools_v1', now);
    }

    // One-time backfill granting isolated desktop tools to existing agents
    const desktopToolsMig = this.db
      .prepare('SELECT value FROM schema_meta WHERE key = ?')
      .get('migration_isolated_desktop_tools_v1') as unknown as { value: string } | undefined;
    if (!desktopToolsMig) {
      const desktopTools = [
        'desktop_screenshot',
        'desktop_open_file',
        'desktop_exec',
        'desktop_click',
        'desktop_type',
        'desktop_hotkey',
        'desktop_request_takeover',
      ];
      const agentRows = this.db
        .prepare('SELECT id, tool_policy_json FROM agents')
        .all() as unknown as Array<{ id: string; tool_policy_json: string }>;
      const upd = this.db.prepare('UPDATE agents SET tool_policy_json = ?, updated_at = ? WHERE id = ?');
      const now = nowIso();
      for (const ar of agentRows) {
        const policy = safeJsonParse<Record<string, unknown>>(ar.tool_policy_json, {});
        if (Array.isArray(policy.allowedBuiltInTools)) {
          const list = new Set(policy.allowedBuiltInTools.map((x) => String(x)));
          let changed = false;
          for (const t of desktopTools) {
            if (!list.has(t)) {
              list.add(t);
              changed = true;
            }
          }
          if (changed) {
            policy.allowedBuiltInTools = Array.from(list);
            upd.run(JSON.stringify(policy), now, ar.id);
          }
        }
      }
      this.db
        .prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)')
        .run('migration_isolated_desktop_tools_v1', now);
    }

    // One-time backfill granting agent creation & customization tools to existing agents
    const agentCreateMig = this.db
      .prepare('SELECT value FROM schema_meta WHERE key = ?')
      .get('migration_agent_creation_tools_v1') as unknown as { value: string } | undefined;
    if (!agentCreateMig) {
      const creationTools = ['agent_list_creation_options', 'agent_create'];
      const agentRows = this.db
        .prepare('SELECT id, tool_policy_json FROM agents')
        .all() as unknown as Array<{ id: string; tool_policy_json: string }>;
      const upd = this.db.prepare('UPDATE agents SET tool_policy_json = ?, updated_at = ? WHERE id = ?');
      const now = nowIso();
      for (const ar of agentRows) {
        const policy = safeJsonParse<Record<string, unknown>>(ar.tool_policy_json, {});
        if (Array.isArray(policy.allowedBuiltInTools)) {
          const list = new Set(policy.allowedBuiltInTools.map((x) => String(x)));
          let changed = false;
          for (const t of creationTools) {
            if (!list.has(t)) {
              list.add(t);
              changed = true;
            }
          }
          if (changed) {
            policy.allowedBuiltInTools = Array.from(list);
            upd.run(JSON.stringify(policy), now, ar.id);
          }
        }
      }
      this.db
        .prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)')
        .run('migration_agent_creation_tools_v1', now);
    }

    // Idempotent cleanup removing legacy Docker tool/engine entries from existing DBs
    const removeDockerMig = this.db
      .prepare('SELECT value FROM schema_meta WHERE key = ?')
      .get('migration_remove_docker_v1') as unknown as { value: string } | undefined;
    if (!removeDockerMig) {
      const agentRows = this.db
        .prepare('SELECT id, tool_policy_json FROM agents')
        .all() as unknown as Array<{ id: string; tool_policy_json: string }>;
      const upd = this.db.prepare('UPDATE agents SET tool_policy_json = ?, updated_at = ? WHERE id = ?');
      const now = nowIso();
      for (const ar of agentRows) {
        const policy = safeJsonParse<Record<string, unknown>>(ar.tool_policy_json, {});
        if (Array.isArray(policy.allowedBuiltInTools)) {
          const filtered = policy.allowedBuiltInTools
            .map((x) => String(x))
            .filter((x) => x !== 'desktop_start_docker');
          const list = new Set(filtered);
          const hadRemoved = filtered.length !== policy.allowedBuiltInTools.length;
          const needsEngine = !list.has('desktop_start_engine');
          if (needsEngine) list.add('desktop_start_engine');
          if (hadRemoved || needsEngine) {
            policy.allowedBuiltInTools = Array.from(list);
            upd.run(JSON.stringify(policy), now, ar.id);
          }
        }
      }
      const settingsRow = this.db
        .prepare(`SELECT desktop_environments_json FROM global_settings WHERE id = 'default'`)
        .get() as unknown as { desktop_environments_json?: string } | undefined;
      if (settingsRow?.desktop_environments_json) {
        const de = safeJsonParse<Record<string, unknown>>(settingsRow.desktop_environments_json, {});
        const sp =
          de.sandboxPolicy && typeof de.sandboxPolicy === 'object'
            ? (de.sandboxPolicy as Record<string, unknown>)
            : null;
        if (sp) {
          let changed = false;
          if (sp.preferredOciEngine === 'docker') {
            sp.preferredOciEngine = 'auto_podman_first';
            changed = true;
          }
          if (Array.isArray(sp.blockedProviders)) {
            const nextBlocked = sp.blockedProviders.filter((x) => x !== 'oci-docker');
            if (nextBlocked.length !== sp.blockedProviders.length) {
              sp.blockedProviders = nextBlocked;
              changed = true;
            }
          }
          if (changed) {
            de.sandboxPolicy = sp;
            this.db
              .prepare(`UPDATE global_settings SET desktop_environments_json = ?, updated_at = ? WHERE id = 'default'`)
              .run(JSON.stringify(de), now);
          }
        }
      }
      this.db
        .prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)')
        .run('migration_remove_docker_v1', now);
    }

    // Idempotent cleanup removing legacy Personal/Enterprise deploymentProfile and Tier 3 remote runner settings
    const removeEnterpriseMig = this.db
      .prepare('SELECT value FROM schema_meta WHERE key = ?')
      .get('migration_remove_enterprise_profile_v1') as unknown as { value: string } | undefined;
    if (!removeEnterpriseMig) {
      const agentRows = this.db
        .prepare('SELECT id, tool_policy_json FROM agents')
        .all() as unknown as Array<{ id: string; tool_policy_json: string }>;
      const upd = this.db.prepare('UPDATE agents SET tool_policy_json = ?, updated_at = ? WHERE id = ?');
      const now = nowIso();
      for (const ar of agentRows) {
        const policy = safeJsonParse<Record<string, unknown>>(ar.tool_policy_json, {});
        if ('deploymentProfile' in policy) {
          delete policy.deploymentProfile;
          upd.run(JSON.stringify(policy), now, ar.id);
        }
      }
      const settingsRow = this.db
        .prepare(`SELECT desktop_environments_json FROM global_settings WHERE id = 'default'`)
        .get() as unknown as { desktop_environments_json?: string } | undefined;
      if (settingsRow?.desktop_environments_json) {
        const de = safeJsonParse<Record<string, unknown>>(settingsRow.desktop_environments_json, {});
        const sp =
          de.sandboxPolicy && typeof de.sandboxPolicy === 'object'
            ? (de.sandboxPolicy as Record<string, unknown>)
            : null;
        if (sp) {
          let changed = false;
          const legacyKeys = [
            'deploymentProfile',
            'remoteRunnerKind',
            'remoteRunnerUrl',
            'remoteRunnerAuthMode',
            'remoteRunnerVaultHandle',
            'remoteRunnerTlsCaPath',
            'remoteRunnerTlsCertPath',
            'remoteRunnerTlsKeyPath',
            'allowedRemoteEndpoints',
          ];
          for (const key of legacyKeys) {
            if (key in sp) {
              delete sp[key];
              changed = true;
            }
          }
          if (sp.forceTier === 'tier3_remote_microvm') {
            sp.forceTier = null;
            changed = true;
          }
          if (Array.isArray(sp.blockedProviders)) {
            const nextBlocked = sp.blockedProviders.filter(
              (x) => x !== 'oci-docker' && x !== 'remote-firecracker' && x !== 'remote-podman',
            );
            if (nextBlocked.length !== sp.blockedProviders.length) {
              sp.blockedProviders = nextBlocked;
              changed = true;
            }
          }
          if (changed) {
            de.sandboxPolicy = sp;
            this.db
              .prepare(`UPDATE global_settings SET desktop_environments_json = ?, updated_at = ? WHERE id = 'default'`)
              .run(JSON.stringify(de), now);
          }
        }
      }
      this.db
        .prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)')
        .run('migration_remove_enterprise_profile_v1', now);
    }

    // Idempotent addition of Wave 5 built-in tools (#60, #64, #66)
    const wave5ToolsMig = this.db
      .prepare('SELECT value FROM schema_meta WHERE key = ?')
      .get('migration_wave5_tools_v1') as unknown as { value: string } | undefined;
    if (!wave5ToolsMig) {
      const wave5Tools = [
        'dashboard_update',
        'dashboard_delete',
        'memory_list',
        'memory_update',
        'memory_delete',
        'feedback_update_report',
        'routine_list',
        'routine_create',
        'routine_update',
        'routine_delete',
        'routine_run',
        'webhook_list',
        'workspace_search',
        'vault_list_handles',
        'browser_switch_tab',
        'browser_press_key',
        'browser_back',
        'browser_reload',
        'desktop_scroll',
        'desktop_drag',
        'desktop_double_click',
        'desktop_right_click',
        'channel_list',
        'agent_update',
        'workspace_edit_file',
        'workspace_move_file',
        'env_list_shared_files',
        'env_read_shared_file',
        'env_write_shared_file',
        'attachment_list',
        'attachment_read',
        'tool_search',
      ];
      const agentRows = this.db
        .prepare('SELECT id, tool_policy_json FROM agents')
        .all() as unknown as Array<{ id: string; tool_policy_json: string }>;
      const upd = this.db.prepare('UPDATE agents SET tool_policy_json = ?, updated_at = ? WHERE id = ?');
      const now = nowIso();
      for (const ar of agentRows) {
        const policy = safeJsonParse<Record<string, unknown>>(ar.tool_policy_json, {});
        if (!Array.isArray(policy.allowedBuiltInTools)) continue;
        const set = new Set(policy.allowedBuiltInTools.map((x) => String(x)));
        const before = set.size;
        const skipBrowser = policy.isolatedBrowser === false;
        for (const t of wave5Tools) {
          if (skipBrowser && t.startsWith('browser_')) continue;
          set.add(t);
        }
        if (set.size !== before) {
          policy.allowedBuiltInTools = Array.from(set);
          upd.run(JSON.stringify(policy), now, ar.id);
        }
      }
      this.db
        .prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)')
        .run('migration_wave5_tools_v1', now);
    }

    // Idempotent cleanup removing legacy prebuilt themed starter agents from existing DBs
    const removeLegacyAgentsMig = this.db
      .prepare('SELECT value FROM schema_meta WHERE key = ?')
      .get('migration_remove_legacy_40k_agents_v1') as unknown as { value: string } | undefined;
    if (!removeLegacyAgentsMig) {
      const legacyRows = this.db
        .prepare(
          `SELECT id FROM agents
           WHERE LOWER(slug) IN ('strategos-prime', 'magos-dev', 'archivist-vex')
              OR LOWER(name) IN ('strategos prime', 'magos-dev', 'archivist-vex')`,
        )
        .all() as unknown as Array<{ id: string }>;
      const delDm = this.db.prepare(`DELETE FROM channels WHERE kind = 'dm' AND agent_id = ?`);
      const delAgent = this.db.prepare(`DELETE FROM agents WHERE id = ?`);
      for (const lr of legacyRows) {
        delDm.run(lr.id);
        delAgent.run(lr.id);
      }
      if (legacyRows.length > 0) {
        this.deleteEmptyOrphanedRooms();
      }
      this.db
        .prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)')
        .run('migration_remove_legacy_40k_agents_v1', nowIso());
    }

    // One-time backfill adding engine-agnostic desktop_start_engine to existing agents' allowedBuiltInTools
    const engineStartMig = this.db
      .prepare('SELECT value FROM schema_meta WHERE key = ?')
      .get('migration_desktop_start_engine_v1') as unknown as { value: string } | undefined;
    if (!engineStartMig) {
      const agentRows = this.db
        .prepare('SELECT id, tool_policy_json FROM agents')
        .all() as unknown as Array<{ id: string; tool_policy_json: string }>;
      const upd = this.db.prepare('UPDATE agents SET tool_policy_json = ?, updated_at = ? WHERE id = ?');
      const now = nowIso();
      for (const ar of agentRows) {
        const policy = safeJsonParse<Record<string, unknown>>(ar.tool_policy_json, {});
        if (Array.isArray(policy.allowedBuiltInTools)) {
          const list = new Set(policy.allowedBuiltInTools.map((x) => String(x)));
          if (!list.has('desktop_start_engine')) {
            list.add('desktop_start_engine');
            policy.allowedBuiltInTools = Array.from(list);
            upd.run(JSON.stringify(policy), now, ar.id);
          }
        }
      }
      this.db
        .prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)')
        .run('migration_desktop_start_engine_v1', now);
    }

    // One-time backfill adding feedback_submit_report & feedback_list_reports to existing agents
    const feedbackMig = this.db
      .prepare('SELECT value FROM schema_meta WHERE key = ?')
      .get('migration_feedback_tools_v1') as unknown as { value: string } | undefined;
    if (!feedbackMig) {
      const agentRows = this.db
        .prepare('SELECT id, tool_policy_json FROM agents')
        .all() as unknown as Array<{ id: string; tool_policy_json: string }>;
      const upd = this.db.prepare('UPDATE agents SET tool_policy_json = ?, updated_at = ? WHERE id = ?');
      const now = nowIso();
      for (const ar of agentRows) {
        const policy = safeJsonParse<Record<string, unknown>>(ar.tool_policy_json, {});
        if (Array.isArray(policy.allowedBuiltInTools)) {
          const list = new Set(policy.allowedBuiltInTools.map((x) => String(x)));
          let changed = false;
          for (const t of ['feedback_submit_report', 'feedback_list_reports']) {
            if (!list.has(t)) {
              list.add(t);
              changed = true;
            }
          }
          if (changed) {
            policy.allowedBuiltInTools = Array.from(list);
            upd.run(JSON.stringify(policy), now, ar.id);
          }
        }
      }
      this.db
        .prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)')
        .run('migration_feedback_tools_v1', now);
    }

    // One-time backfill adding full shared-table lifecycle tools to existing agents
    const sharedTableToolsMig = this.db
      .prepare('SELECT value FROM schema_meta WHERE key = ?')
      .get('migration_shared_table_tools_v1') as unknown as { value: string } | undefined;
    if (!sharedTableToolsMig) {
      const tableTools = ['table_create', 'table_update_schema', 'table_delete_row', 'table_delete'];
      const agentRows = this.db
        .prepare('SELECT id, tool_policy_json FROM agents')
        .all() as unknown as Array<{ id: string; tool_policy_json: string }>;
      const upd = this.db.prepare('UPDATE agents SET tool_policy_json = ?, updated_at = ? WHERE id = ?');
      const now = nowIso();
      for (const ar of agentRows) {
        const policy = safeJsonParse<Record<string, unknown>>(ar.tool_policy_json, {});
        if (Array.isArray(policy.allowedBuiltInTools)) {
          const list = new Set(policy.allowedBuiltInTools.map((x) => String(x)));
          let changed = false;
          for (const t of tableTools) {
            if (!list.has(t)) {
              list.add(t);
              changed = true;
            }
          }
          if (changed) {
            policy.allowedBuiltInTools = Array.from(list);
            upd.run(JSON.stringify(policy), now, ar.id);
          }
        }
      }
      this.db
        .prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)')
        .run('migration_shared_table_tools_v1', now);
    }

    // One-time backfill adding native Composio tools to existing agents
    const composioToolsMig = this.db
      .prepare('SELECT value FROM schema_meta WHERE key = ?')
      .get('migration_composio_tools_v1') as unknown as { value: string } | undefined;
    if (!composioToolsMig) {
      const composioTools = [
        'composio_list_toolkits',
        'composio_search_tools',
        'composio_get_connect_link',
        'composio_execute_tool',
      ];
      const agentRows = this.db
        .prepare('SELECT id, tool_policy_json FROM agents')
        .all() as unknown as Array<{ id: string; tool_policy_json: string }>;
      const upd = this.db.prepare('UPDATE agents SET tool_policy_json = ?, updated_at = ? WHERE id = ?');
      const now = nowIso();
      for (const ar of agentRows) {
        const policy = safeJsonParse<Record<string, unknown>>(ar.tool_policy_json, {});
        if (Array.isArray(policy.allowedBuiltInTools)) {
          const list = new Set(policy.allowedBuiltInTools.map((x) => String(x)));
          let changed = false;
          for (const t of composioTools) {
            if (!list.has(t)) {
              list.add(t);
              changed = true;
            }
          }
          if (changed) {
            policy.allowedBuiltInTools = Array.from(list);
            upd.run(JSON.stringify(policy), now, ar.id);
          }
        }
      }
      this.db
        .prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)')
        .run('migration_composio_tools_v1', now);
    }

    // One-time backfill adding native inter-agent messaging tools to existing agents
    const inboxToolsMig = this.db
      .prepare('SELECT value FROM schema_meta WHERE key = ?')
      .get('migration_agent_inbox_tools_v1') as unknown as { value: string } | undefined;
    if (!inboxToolsMig) {
      const inboxTools = ['agent_list_peers', 'agent_send_message', 'agent_read_inbox'];
      const agentRows = this.db
        .prepare('SELECT id, tool_policy_json FROM agents')
        .all() as unknown as Array<{ id: string; tool_policy_json: string }>;
      const upd = this.db.prepare('UPDATE agents SET tool_policy_json = ?, updated_at = ? WHERE id = ?');
      const now = nowIso();
      for (const ar of agentRows) {
        const policy = safeJsonParse<Record<string, unknown>>(ar.tool_policy_json, {});
        if (Array.isArray(policy.allowedBuiltInTools)) {
          const list = new Set(policy.allowedBuiltInTools.map((x) => String(x)));
          let changed = false;
          for (const t of inboxTools) {
            if (!list.has(t)) {
              list.add(t);
              changed = true;
            }
          }
          if (changed) {
            policy.allowedBuiltInTools = Array.from(list);
            upd.run(JSON.stringify(policy), now, ar.id);
          }
        }
      }
      this.db
        .prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)')
        .run('migration_agent_inbox_tools_v1', now);
    }

    // One-time upgrade of legacy default maxToolSteps (missing or 8) to 20, leaving custom values untouched
    const maxStepsMig = this.db
      .prepare('SELECT value FROM schema_meta WHERE key = ?')
      .get('migration_max_tool_steps_default_v1') as unknown as { value: string } | undefined;
    if (!maxStepsMig) {
      const agentRows = this.db
        .prepare('SELECT id, tool_policy_json FROM agents')
        .all() as unknown as Array<{ id: string; tool_policy_json: string }>;
      const upd = this.db.prepare('UPDATE agents SET tool_policy_json = ?, updated_at = ? WHERE id = ?');
      const now = nowIso();
      for (const ar of agentRows) {
        const policy = safeJsonParse<Record<string, unknown>>(ar.tool_policy_json, {});
        if (policy.maxToolSteps === undefined || policy.maxToolSteps === null || policy.maxToolSteps === 8) {
          policy.maxToolSteps = 20;
          upd.run(JSON.stringify(policy), now, ar.id);
        }
      }
      this.db
        .prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)')
        .run('migration_max_tool_steps_default_v1', now);
    }

    // Idempotent shared_tables scratch/TTL columns (#92)
    const sharedTableCols = new Set(
      (this.db.prepare('PRAGMA table_info(shared_tables)').all() as unknown as Array<{ name: string }>).map((c) => c.name),
    );
    if (!sharedTableCols.has('is_scratch')) {
      this.db.exec('ALTER TABLE shared_tables ADD COLUMN is_scratch INTEGER NOT NULL DEFAULT 0;');
    }
    if (!sharedTableCols.has('expires_at')) {
      this.db.exec('ALTER TABLE shared_tables ADD COLUMN expires_at TEXT;');
    }

    // Idempotent teach_recordings target column (#100)
    const teachCols = new Set(
      (this.db.prepare('PRAGMA table_info(teach_recordings)').all() as unknown as Array<{ name: string }>).map((c) => c.name),
    );
    if (!teachCols.has('target')) {
      this.db.exec("ALTER TABLE teach_recordings ADD COLUMN target TEXT NOT NULL DEFAULT 'browser';");
    }

    // Ensure agent_inbox_messages allows 'archived' status if any legacy CHECK constraint existed (#82)
    const inboxTblSqlRow = this.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'agent_inbox_messages'")
      .get() as unknown as { sql?: string } | undefined;
    if (inboxTblSqlRow?.sql && inboxTblSqlRow.sql.includes('CHECK') && !inboxTblSqlRow.sql.includes("'archived'")) {
      this.db.exec('PRAGMA foreign_keys = OFF;');
      this.db.exec('BEGIN;');
      try {
        this.db.exec(`
          CREATE TABLE agent_inbox_messages_new (
            id TEXT PRIMARY KEY,
            from_agent_id TEXT NOT NULL,
            from_agent_slug TEXT NOT NULL,
            from_agent_name TEXT NOT NULL,
            to_agent_id TEXT NOT NULL,
            to_agent_slug TEXT NOT NULL,
            to_agent_name TEXT NOT NULL,
            subject TEXT NOT NULL,
            body TEXT NOT NULL,
            payload_json TEXT,
            status TEXT NOT NULL DEFAULT 'unread',
            reply_to_id TEXT,
            created_at TEXT NOT NULL,
            read_at TEXT
          );
          INSERT INTO agent_inbox_messages_new SELECT * FROM agent_inbox_messages;
          DROP TABLE agent_inbox_messages;
          ALTER TABLE agent_inbox_messages_new RENAME TO agent_inbox_messages;
          CREATE INDEX IF NOT EXISTS idx_agent_inbox_to_status_created ON agent_inbox_messages(to_agent_id, status, created_at DESC);
          CREATE INDEX IF NOT EXISTS idx_agent_inbox_from_created ON agent_inbox_messages(from_agent_id, created_at DESC);
        `);
        this.db.exec('COMMIT;');
      } catch (err) {
        this.db.exec('ROLLBACK;');
        this.db.exec('PRAGMA foreign_keys = ON;');
        throw err;
      }
      this.db.exec('PRAGMA foreign_keys = ON;');
    }

    // One-time backfill granting Wave 7 built-in tools (never host_desktop_*)
    const wave7ToolsMig = this.db
      .prepare('SELECT value FROM schema_meta WHERE key = ?')
      .get('migration_wave7_tools_v1') as unknown as { value: string } | undefined;
    if (!wave7ToolsMig) {
      const wave7Tools = [
        'desktop_list_windows',
        'desktop_focus_window',
        'desktop_clipboard_get',
        'desktop_clipboard_set',
        'desktop_launch_app',
        'desktop_get_screen_info',
        'channel_post_message',
        'channel_read_messages',
        'agent_archive_inbox',
        'agent_get_context_status',
        'skill_list',
        'skill_read',
        'skill_propose',
        'skill_update',
        'skill_delete',
        'table_sweep_scratch',
      ];
      const agentRows = this.db
        .prepare('SELECT id, tool_policy_json FROM agents')
        .all() as unknown as Array<{ id: string; tool_policy_json: string }>;
      const upd = this.db.prepare('UPDATE agents SET tool_policy_json = ?, updated_at = ? WHERE id = ?');
      const now = nowIso();
      for (const ar of agentRows) {
        const policy = safeJsonParse<Record<string, unknown>>(ar.tool_policy_json, {});
        if (Array.isArray(policy.allowedBuiltInTools)) {
          const list = new Set(policy.allowedBuiltInTools.map((x) => String(x)));
          let changed = false;
          for (const t of wave7Tools) {
            if (!list.has(t)) {
              list.add(t);
              changed = true;
            }
          }
          if (changed) {
            policy.allowedBuiltInTools = Array.from(list);
            upd.run(JSON.stringify(policy), now, ar.id);
          }
        }
      }
      this.db
        .prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)')
        .run('migration_wave7_tools_v1', now);
    }

    // One-time migration backfilling Wave 8 tools (app_get_changelog, web_search, taught_skill_replay)
    const wave8ToolsMig = this.db
      .prepare('SELECT value FROM schema_meta WHERE key = ?')
      .get('migration_wave8_tools_v1') as unknown as { value: string } | undefined;
    if (!wave8ToolsMig) {
      const wave8Tools = ['app_get_changelog', 'web_search', 'taught_skill_replay'];
      const agentRows = this.db
        .prepare('SELECT id, tool_policy_json FROM agents')
        .all() as unknown as Array<{ id: string; tool_policy_json: string }>;
      const upd = this.db.prepare('UPDATE agents SET tool_policy_json = ?, updated_at = ? WHERE id = ?');
      const now = nowIso();
      for (const ar of agentRows) {
        const policy = safeJsonParse<Record<string, unknown>>(ar.tool_policy_json, {});
        if (Array.isArray(policy.allowedBuiltInTools)) {
          const list = new Set(policy.allowedBuiltInTools.map((x) => String(x)));
          let changed = false;
          for (const t of wave8Tools) {
            if (!list.has(t)) {
              list.add(t);
              changed = true;
            }
          }
          if (changed) {
            policy.allowedBuiltInTools = Array.from(list);
            upd.run(JSON.stringify(policy), now, ar.id);
          }
        }
      }
      this.db
        .prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)')
        .run('migration_wave8_tools_v1', now);
    }

    // One-time migration backfilling Wave 9 tools (non-destructive) on existing agents
    const wave9ToolsMig = this.db
      .prepare('SELECT value FROM schema_meta WHERE key = ?')
      .get('migration_wave9_tools_v1') as unknown as { value: string } | undefined;
    if (!wave9ToolsMig) {
      const wave9Tools = [
        'web_fetch',
        'feedback_get_report',
        'webhook_create',
        'webhook_update',
        'webhook_delete',
        'webhook_get_logs',
        'desktop_copy_to_workspace',
        'desktop_copy_from_workspace',
        'routine_get_runs',
        'channel_create_room',
        'channel_update_members',
        'channel_delete',
        'agent_compact_context',
        'browser_upload_file',
        'browser_get_downloads',
        'browser_evaluate',
        'env_delete_shared_file',
        'agent_delete',
        'agent_import',
        'agent_export',
      ];
      const agentRows = this.db
        .prepare('SELECT id, tool_policy_json FROM agents')
        .all() as unknown as Array<{ id: string; tool_policy_json: string }>;
      const upd = this.db.prepare('UPDATE agents SET tool_policy_json = ?, updated_at = ? WHERE id = ?');
      const now = nowIso();
      for (const ar of agentRows) {
        const policy = safeJsonParse<Record<string, unknown>>(ar.tool_policy_json, {});
        if (Array.isArray(policy.allowedBuiltInTools)) {
          const list = new Set(policy.allowedBuiltInTools.map((x) => String(x)));
          let changed = false;
          for (const t of wave9Tools) {
            if (!list.has(t)) {
              list.add(t);
              changed = true;
            }
          }
          if (changed) {
            policy.allowedBuiltInTools = Array.from(list);
            upd.run(JSON.stringify(policy), now, ar.id);
          }
        }
      }
      this.db
        .prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)')
        .run('migration_wave9_tools_v1', now);
    }

    // Idempotent Wave 10 tools backfill on existing agents
    const wave10ToolsMig = this.db
      .prepare('SELECT value FROM schema_meta WHERE key = ?')
      .get('migration_wave10_tools_v1') as unknown as { value: string } | undefined;
    if (!wave10ToolsMig) {
      const wave10Tools = [
        'routine_no_update',
        'html_render',
        'site_publish',
        'site_list',
        'site_get',
        'site_delete',
        'await_event',
        'event_subscriptions_list',
        'event_subscription_cancel',
        'agent_usage_report',
      ];
      const agentRows = this.db
        .prepare('SELECT id, tool_policy_json FROM agents')
        .all() as unknown as Array<{ id: string; tool_policy_json: string }>;
      const upd = this.db.prepare('UPDATE agents SET tool_policy_json = ?, updated_at = ? WHERE id = ?');
      const now = nowIso();
      for (const ar of agentRows) {
        const policy = safeJsonParse<Record<string, unknown>>(ar.tool_policy_json, {});
        if (Array.isArray(policy.allowedBuiltInTools)) {
          const list = new Set(policy.allowedBuiltInTools.map((x) => String(x)));
          let changed = false;
          for (const t of wave10Tools) {
            if (!list.has(t)) {
              list.add(t);
              changed = true;
            }
          }
          if (changed) {
            policy.allowedBuiltInTools = Array.from(list);
            upd.run(JSON.stringify(policy), now, ar.id);
          }
        }
      }
      this.db
        .prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)')
        .run('migration_wave10_tools_v1', now);
    }
  }

  private recoverStaleRuns(): void {
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE approvals
         SET status = 'expired', decision_note = 'Daemon restarted while awaiting authorization', decided_at = ?
         WHERE status = 'pending'`,
      )
      .run(now);
    this.db
      .prepare(
        `UPDATE jobs SET status = 'failed', error_text = 'Daemon restarted mid-run', finished_at = ?
         WHERE status IN ('running', 'queued', 'awaiting_approval')`,
      )
      .run(now);
    this.db
      .prepare(`UPDATE agents SET status = 'idle', updated_at = ? WHERE status IN ('executing', 'awaiting_auth')`)
      .run(now);
  }

  // -------------------------------------------------------------------------
  // Providers
  // -------------------------------------------------------------------------

  private mapProvider(row: RawProviderRow): ProviderRecord {
    return {
      id: row.id,
      name: row.name,
      kind: row.kind as ProviderKind,
      config: safeJsonParse<Record<string, unknown>>(row.config_json, {}),
      maxSlots: row.max_slots,
      enabled: Boolean(row.enabled),
      healthStatus: row.health_status as HealthStatus,
      healthDetail: row.health_detail,
      lastLatencyMs: row.last_latency_ms,
      lastHealthAt: row.last_health_at,
      availableModels: [],
      activeSlots: 0,
      queuedRequests: 0,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listProviders(): ProviderRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM providers ORDER BY created_at ASC')
      .all() as unknown as RawProviderRow[];
    return rows.map((r) => this.mapProvider(r));
  }

  getProvider(id: string): ProviderRecord | null {
    const row = this.db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as unknown as RawProviderRow | undefined;
    return row ? this.mapProvider(row) : null;
  }

  createProvider(input: {
    id?: string;
    name: string;
    kind: ProviderKind;
    config: Record<string, unknown>;
    maxSlots: number;
    enabled: boolean;
  }): ProviderRecord {
    const id = input.id ?? genId('prov');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO providers (id, name, kind, config_json, max_slots, enabled, health_status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'unknown', ?, ?)`,
      )
      .run(id, input.name, input.kind, JSON.stringify(input.config), input.maxSlots, input.enabled ? 1 : 0, now, now);
    return this.getProvider(id)!;
  }

  updateProvider(
    id: string,
    patch: Partial<{ name: string; kind: ProviderKind; config: Record<string, unknown>; maxSlots: number; enabled: boolean }>,
  ): ProviderRecord | null {
    const existing = this.getProvider(id);
    if (!existing) return null;
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE providers
         SET name = ?, kind = ?, config_json = ?, max_slots = ?, enabled = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name ?? existing.name,
        patch.kind ?? existing.kind,
        JSON.stringify(patch.config ?? existing.config),
        patch.maxSlots ?? existing.maxSlots,
        patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        now,
        id,
      );
    return this.getProvider(id);
  }

  updateProviderHealth(
    id: string,
    status: HealthStatus,
    latencyMs: number | null,
    detail: string | null,
  ): void {
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE providers
         SET health_status = ?, last_latency_ms = ?, health_detail = ?, last_health_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(status, latencyMs, detail, now, now, id);
  }

  deleteProvider(id: string): boolean {
    const info = this.db.prepare('DELETE FROM providers WHERE id = ?').run(id);
    return info.changes > 0;
  }

  // -------------------------------------------------------------------------
  // Agents & Channels
  // -------------------------------------------------------------------------

  private mapAgent(row: RawAgentRow): AgentRecord {
    const toolPolicy = safeJsonParse<Record<string, unknown>>(row.tool_policy_json, {});
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      division: row.division,
      role: row.role,
      icon: (AgentIconIdSchema.safeParse(row.icon).success ? row.icon : 'terminal-dev') as AgentIconId,
      workspacePath: row.workspace_path,
      primaryProviderId: row.primary_provider_id,
      fallbackProviderId: row.fallback_provider_id,
      modelOverride: row.model_override,
      reasoningEffort: (row.reasoning_effort as ReasoningEffort | null | undefined) ?? null,
      browserProfileId: row.browser_profile_id ?? null,
      privacyStrict: Boolean(row.privacy_strict),
      approvalMode: (AgentApprovalModeSchema.safeParse(row.approval_mode).success
        ? row.approval_mode
        : 'inherit_global') as AgentApprovalMode,
      notifyOnCompletion:
        typeof toolPolicy.notifyOnCompletion === 'boolean'
          ? toolPolicy.notifyOnCompletion
          : undefined,
      status: row.status as AgentStatus,
      toolPolicy,
      environment: normalizeAgentEnvironmentConfig(toolPolicy.environment),
      dmChannelId: row.dm_channel_id ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listAgents(): AgentRecord[] {
    const rows = this.db
      .prepare(
        `SELECT a.*, c.id AS dm_channel_id
         FROM agents a
         LEFT JOIN channels c ON c.kind = 'dm' AND c.agent_id = a.id
         ORDER BY a.division ASC, a.name ASC`,
      )
      .all() as unknown as RawAgentRow[];
    return rows.map((r) => this.mapAgent(r));
  }

  getAgent(id: string): AgentRecord | null {
    const row = this.db
      .prepare(
        `SELECT a.*, c.id AS dm_channel_id
         FROM agents a
         LEFT JOIN channels c ON c.kind = 'dm' AND c.agent_id = a.id
         WHERE a.id = ?`,
      )
      .get(id) as unknown as RawAgentRow | undefined;
    return row ? this.mapAgent(row) : null;
  }

  getAgentBySlug(slug: string): AgentRecord | null {
    const row = this.db
      .prepare(
        `SELECT a.*, c.id AS dm_channel_id
         FROM agents a
         LEFT JOIN channels c ON c.kind = 'dm' AND c.agent_id = a.id
         WHERE a.slug = ?`,
      )
      .get(slug) as unknown as RawAgentRow | undefined;
    return row ? this.mapAgent(row) : null;
  }

  createAgent(input: {
    id?: string;
    slug: string;
    name: string;
    division: string;
    role: string;
    icon?: AgentIconId;
    workspacePath: string;
    primaryProviderId: string | null;
    fallbackProviderId: string | null;
    modelOverride: string | null;
    reasoningEffort?: ReasoningEffort | null;
    browserProfileId?: string | null;
    privacyStrict: boolean;
    approvalMode?: AgentApprovalMode;
    toolPolicy?: Record<string, unknown>;
  }): AgentRecord {
    const id = input.id ?? genId('agent');
    const channelId = genId('chan');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO agents (
           id, slug, name, division, role, icon, workspace_path,
           primary_provider_id, fallback_provider_id, model_override, reasoning_effort,
           browser_profile_id, privacy_strict, approval_mode, status, tool_policy_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'idle', ?, ?, ?)`,
      )
      .run(
        id,
        input.slug,
        input.name,
        input.division,
        input.role,
        input.icon ?? 'terminal-dev',
        input.workspacePath,
        input.primaryProviderId,
        input.fallbackProviderId,
        input.modelOverride,
        input.reasoningEffort ?? null,
        input.browserProfileId ?? null,
        input.privacyStrict ? 1 : 0,
        input.approvalMode ?? 'inherit_global',
        JSON.stringify(input.toolPolicy ?? {}),
        now,
        now,
      );

    this.db
      .prepare(
        `INSERT INTO channels (id, slug, name, kind, agent_id, created_at, updated_at)
         VALUES (?, ?, ?, 'dm', ?, ?, ?)`,
      )
      .run(channelId, `dm-${input.slug}`, input.name, id, now, now);

    this.db
      .prepare(`INSERT OR IGNORE INTO channel_members (channel_id, agent_id) VALUES (?, ?)`)
      .run(channelId, id);

    return this.getAgent(id)!;
  }

  updateAgent(
    id: string,
    patch: Partial<{
      name: string;
      division: string;
      role: string;
      icon: AgentIconId;
      primaryProviderId: string | null;
      fallbackProviderId: string | null;
      modelOverride: string | null;
      reasoningEffort: ReasoningEffort | null;
      browserProfileId: string | null;
      privacyStrict: boolean;
      approvalMode: AgentApprovalMode;
      status: AgentStatus;
      toolPolicy: Record<string, unknown>;
    }>,
  ): AgentRecord | null {
    const existing = this.getAgent(id);
    if (!existing) return null;
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE agents
         SET name = ?, division = ?, role = ?, icon = ?, primary_provider_id = ?,
             fallback_provider_id = ?, model_override = ?, reasoning_effort = ?,
             browser_profile_id = ?, privacy_strict = ?, approval_mode = ?,
             status = ?, tool_policy_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name ?? existing.name,
        patch.division ?? existing.division,
        patch.role ?? existing.role,
        patch.icon ?? existing.icon,
        patch.primaryProviderId !== undefined ? patch.primaryProviderId : existing.primaryProviderId,
        patch.fallbackProviderId !== undefined ? patch.fallbackProviderId : existing.fallbackProviderId,
        patch.modelOverride !== undefined ? patch.modelOverride : existing.modelOverride,
        patch.reasoningEffort !== undefined ? patch.reasoningEffort : existing.reasoningEffort,
        patch.browserProfileId !== undefined ? patch.browserProfileId : (existing.browserProfileId ?? null),
        patch.privacyStrict !== undefined ? (patch.privacyStrict ? 1 : 0) : existing.privacyStrict ? 1 : 0,
        patch.approvalMode ?? existing.approvalMode ?? 'inherit_global',
        patch.status ?? existing.status,
        JSON.stringify(patch.toolPolicy ?? existing.toolPolicy),
        now,
        id,
      );

    if (patch.name && existing.dmChannelId) {
      this.db
        .prepare(`UPDATE channels SET name = ?, updated_at = ? WHERE id = ?`)
        .run(patch.name, now, existing.dmChannelId);
    }
    return this.getAgent(id);
  }

  setAgentStatus(id: string, status: AgentStatus): void {
    this.db.prepare(`UPDATE agents SET status = ?, updated_at = ? WHERE id = ?`).run(status, nowIso(), id);
  }

  deleteAgent(id: string): boolean {
    const info = this.db.prepare('DELETE FROM agents WHERE id = ?').run(id);
    return info.changes > 0;
  }

  private mapChannel(row: RawChannelRow): ChannelRecord {
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      kind: row.kind as 'dm' | 'room',
      agentId: row.agent_id,
      coordinatorAgentId: row.coordinator_agent_id,
      maxHandoffHops: row.max_handoff_hops,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listChannels(): ChannelRecord[] {
    const rows = this.db.prepare('SELECT * FROM channels ORDER BY kind ASC, name ASC').all() as unknown as RawChannelRow[];
    return rows.map((r) => this.mapChannel(r));
  }

  getChannel(id: string): ChannelRecord | null {
    const row = this.db.prepare('SELECT * FROM channels WHERE id = ?').get(id) as unknown as RawChannelRow | undefined;
    return row ? this.mapChannel(row) : null;
  }

  // -------------------------------------------------------------------------
  // Messages
  // -------------------------------------------------------------------------

  private mapMessage(row: RawMessageRow): MessageRecord {
    return {
      id: row.id,
      channelId: row.channel_id,
      jobId: row.job_id,
      senderType: row.sender_type as MessageSenderType,
      senderAgentId: row.sender_agent_id,
      providerId: row.provider_id,
      modelUsed: row.model_used,
      contentMd: row.content_md,
      metadata: safeJsonParse<Record<string, unknown>>(row.metadata_json, {}),
      createdAt: row.created_at,
    };
  }

  private mapMessageStep(row: Record<string, unknown>): MessageActivityStep {
    return {
      id: String(row.id),
      seq: Number(row.seq),
      kind: String(row.kind) as ActivityStepKind,
      status: String(row.status) as ActivityStepStatus,
      label: String(row.label),
      toolName: row.tool_name != null ? String(row.tool_name) : null,
      source: row.source != null ? (String(row.source) as 'builtin' | 'mcp' | 'acp') : null,
      targetSummary: row.target_summary != null ? String(row.target_summary) : null,
      summary: row.summary != null ? String(row.summary) : null,
      reasoningText: row.reasoning_text != null ? String(row.reasoning_text) : null,
      inputArgs: row.input_args_json ? safeJsonParse<Record<string, unknown>>(String(row.input_args_json), {}) : null,
      outputText: row.output_text != null ? String(row.output_text) : null,
      decision: row.decision != null ? String(row.decision) : null,
      riskCategory: row.risk_category != null ? (String(row.risk_category) as RiskCategory) : null,
      riskReason: row.risk_reason != null ? String(row.risk_reason) : null,
      modelUsed: row.model_used != null ? String(row.model_used) : null,
      inputTokens: row.input_tokens != null ? Number(row.input_tokens) : null,
      outputTokens: row.output_tokens != null ? Number(row.output_tokens) : null,
      startedAt: String(row.started_at),
      finishedAt: row.finished_at != null ? String(row.finished_at) : null,
      durationMs: row.duration_ms != null ? Number(row.duration_ms) : null,
    };
  }

  saveMessageSteps(
    messageId: string,
    channelId: string,
    jobId: string | null,
    steps: MessageActivityStep[],
  ): void {
    if (steps.length === 0) return;
    const stmt = this.db.prepare(
      `INSERT OR REPLACE INTO message_steps (
         id, message_id, channel_id, job_id, seq, kind, status, label,
         tool_name, source, target_summary, summary, reasoning_text,
         input_args_json, output_text, decision, risk_category, risk_reason,
         model_used, input_tokens, output_tokens, started_at, finished_at, duration_ms
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    steps.forEach((step, idx) => {
      stmt.run(
        step.id,
        messageId,
        channelId,
        jobId,
        step.seq || idx + 1,
        step.kind,
        step.status,
        step.label,
        step.toolName ?? null,
        step.source ?? null,
        step.targetSummary ?? null,
        step.summary ?? null,
        step.reasoningText ?? null,
        step.inputArgs ? JSON.stringify(step.inputArgs) : null,
        step.outputText ?? null,
        step.decision ?? null,
        step.riskCategory ?? null,
        step.riskReason ?? null,
        step.modelUsed ?? null,
        step.inputTokens ?? null,
        step.outputTokens ?? null,
        step.startedAt,
        step.finishedAt ?? null,
        step.durationMs ?? null,
      );
    });
  }

  listMessageSteps(messageId: string): MessageActivityStep[] {
    const rows = this.db
      .prepare('SELECT * FROM message_steps WHERE message_id = ? ORDER BY seq ASC, started_at ASC')
      .all(messageId) as unknown as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapMessageStep(r));
  }

  listMessageStepsByMessageIds(messageIds: string[]): Map<string, MessageActivityStep[]> {
    const out = new Map<string, MessageActivityStep[]>();
    if (messageIds.length === 0) return out;
    const placeholders = messageIds.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `SELECT * FROM message_steps WHERE message_id IN (${placeholders}) ORDER BY seq ASC, started_at ASC`,
      )
      .all(...messageIds) as unknown as Array<Record<string, unknown>>;
    for (const r of rows) {
      const msgId = String(r.message_id);
      const list = out.get(msgId) ?? [];
      list.push(this.mapMessageStep(r));
      out.set(msgId, list);
    }
    return out;
  }

  private mapAgentSession(row: Record<string, unknown>): AgentSessionRecord {
    return {
      id: String(row.id),
      agentId: String(row.agent_id),
      channelId: String(row.channel_id),
      title: String(row.title ?? 'New Chat'),
      status: String(row.status) as AgentSessionStatus,
      compactedSummary: row.compacted_summary ? String(row.compacted_summary) : null,
      compactedUpToMsgId: row.compacted_up_to_msg_id ? String(row.compacted_up_to_msg_id) : null,
      compactedAt: row.compacted_at ? String(row.compacted_at) : null,
      compactedTurnCount: Number(row.compacted_turn_count ?? 0),
      lastProviderInputTokens:
        row.last_provider_input_tokens !== null && row.last_provider_input_tokens !== undefined
          ? Number(row.last_provider_input_tokens)
          : null,
      lastProviderOutputTokens:
        row.last_provider_output_tokens !== null && row.last_provider_output_tokens !== undefined
          ? Number(row.last_provider_output_tokens)
          : null,
      lastProviderCachedTokens:
        row.last_provider_cached_tokens !== null && row.last_provider_cached_tokens !== undefined
          ? Number(row.last_provider_cached_tokens)
          : null,
      lastUsageAt: row.last_usage_at ? String(row.last_usage_at) : null,
      usageSource:
        row.usage_source === 'provider' || row.usage_source === 'estimated'
          ? row.usage_source
          : null,
      messageCount: Number(row.message_count ?? 0),
      preview: sanitizeSessionPreview(row.preview),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      archivedAt: row.archived_at ? String(row.archived_at) : null,
    };
  }

  private deriveSessionTitle(text: string): string {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return 'New Chat';
    return clean.length > 64 ? `${clean.slice(0, 61)}...` : clean;
  }

  private loadSessionWithStats(sessionId: string): AgentSessionRecord | null {
    const row = this.db
      .prepare(
        `${SESSION_STATS_SELECT}
         FROM agent_sessions s
         WHERE s.id = ?`,
      )
      .get(sessionId) as unknown as Record<string, unknown> | undefined;
    return row ? this.mapAgentSession(row) : null;
  }

  getActiveSessionByChannel(channelId: string): AgentSessionRecord | null {
    const row = this.db
      .prepare(
        `${SESSION_STATS_SELECT}
         FROM agent_sessions s
         WHERE s.channel_id = ? AND s.status = 'active'
         ORDER BY s.updated_at DESC
         LIMIT 1`,
      )
      .get(channelId) as unknown as Record<string, unknown> | undefined;
    return row ? this.mapAgentSession(row) : null;
  }

  private ensureActiveSessionForDmChannel(channelId: string, agentId: string): AgentSessionRecord {
    const existing = this.getActiveSessionByChannel(channelId);
    if (existing) {
      // Attach any unlinked legacy messages on this DM channel to the active session
      const legacy = this.db
        .prepare('SELECT COUNT(*) AS cnt FROM messages WHERE channel_id = ? AND session_id IS NULL')
        .get(channelId) as unknown as { cnt: number };
      if ((legacy?.cnt ?? 0) > 0) {
        this.db
          .prepare('UPDATE messages SET session_id = ? WHERE channel_id = ? AND session_id IS NULL')
          .run(existing.id, channelId);
        return this.loadSessionWithStats(existing.id) ?? existing;
      }
      return existing;
    }

    const id = genId('ses');
    const now = nowIso();
    const firstUser = this.db
      .prepare(
        `SELECT content_md FROM messages WHERE channel_id = ? AND session_id IS NULL AND sender_type = 'user' ORDER BY created_at ASC LIMIT 1`,
      )
      .get(channelId) as unknown as { content_md: string } | undefined;
    const title = firstUser?.content_md ? this.deriveSessionTitle(firstUser.content_md) : 'New Chat';

    this.db
      .prepare(
        `INSERT INTO agent_sessions (id, agent_id, channel_id, title, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'active', ?, ?)`,
      )
      .run(id, agentId, channelId, title, now, now);

    // Backfill legacy messages on this DM channel into the newly created active session
    this.db
      .prepare('UPDATE messages SET session_id = ? WHERE channel_id = ? AND session_id IS NULL')
      .run(id, channelId);

    return this.loadSessionWithStats(id)!;
  }

  ensureActiveSessionForAgent(agentId: string): AgentSessionRecord {
    const agent = this.getAgent(agentId);
    if (!agent) throw new Error(`Agent not found: ${agentId}`);
    if (!agent.dmChannelId) throw new Error(`Agent "${agent.name}" has no DM channel.`);
    return this.ensureActiveSessionForDmChannel(agent.dmChannelId, agent.id);
  }

  getSession(agentId: string, sessionId: string): AgentSessionRecord | null {
    const sess = this.loadSessionWithStats(sessionId);
    if (!sess || sess.agentId !== agentId) return null;
    return sess;
  }

  listAgentSessions(
    agentId: string,
    search?: string,
  ): { activeSession: AgentSessionRecord; archivedSessions: AgentSessionRecord[] } {
    const activeSession = this.ensureActiveSessionForAgent(agentId);
    const trimmed = search?.trim();
    const rows = trimmed
      ? (this.db
          .prepare(
            `${SESSION_STATS_SELECT}
             FROM agent_sessions s
             WHERE s.agent_id = ? AND s.status = 'archived'
               AND (
                 s.title LIKE ?
                 OR COALESCE(s.compacted_summary, '') LIKE ?
                 OR EXISTS (
                   SELECT 1 FROM messages m
                   WHERE m.channel_id = s.channel_id AND m.session_id = s.id AND m.content_md LIKE ?
                 )
               )
             ORDER BY COALESCE(s.archived_at, s.updated_at) DESC`,
          )
          .all(agentId, `%${trimmed}%`, `%${trimmed}%`, `%${trimmed}%`) as unknown as Array<Record<string, unknown>>)
      : (this.db
          .prepare(
            `${SESSION_STATS_SELECT}
             FROM agent_sessions s
             WHERE s.agent_id = ? AND s.status = 'archived'
             ORDER BY COALESCE(s.archived_at, s.updated_at) DESC`,
          )
          .all(agentId) as unknown as Array<Record<string, unknown>>);

    return {
      activeSession,
      archivedSessions: rows.map((r) => this.mapAgentSession(r)),
    };
  }

  saveSessionCompaction(
    sessionId: string,
    data: { summary: string; upToMsgId: string | null; compactedTurnCount: number },
  ): AgentSessionRecord {
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE agent_sessions
         SET compacted_summary = ?, compacted_up_to_msg_id = ?, compacted_at = ?, compacted_turn_count = ?,
             last_provider_input_tokens = NULL, last_provider_output_tokens = NULL, last_provider_cached_tokens = NULL,
             last_usage_at = NULL, usage_source = NULL, updated_at = ?
         WHERE id = ?`,
      )
      .run(data.summary, data.upToMsgId, now, data.compactedTurnCount, now, sessionId);
    const updated = this.loadSessionWithStats(sessionId);
    if (!updated) throw new Error(`Session not found: ${sessionId}`);
    return updated;
  }

  recordSessionUsage(
    sessionId: string,
    usage: { inputTokens: number; outputTokens?: number; cachedTokens?: number; source: 'provider' | 'estimated' },
  ): void {
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE agent_sessions
         SET last_provider_input_tokens = ?, last_provider_output_tokens = ?, last_provider_cached_tokens = ?,
             last_usage_at = ?, usage_source = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        Math.max(0, Math.round(usage.inputTokens)),
        usage.outputTokens !== undefined ? Math.max(0, Math.round(usage.outputTokens)) : null,
        usage.cachedTokens !== undefined ? Math.max(0, Math.round(usage.cachedTokens)) : null,
        now,
        usage.source,
        now,
        sessionId,
      );
  }

  startFreshSession(
    agentId: string,
    opts?: { carryOverSummary?: string | null; title?: string },
  ): { archivedSession: AgentSessionRecord | null; activeSession: AgentSessionRecord } {
    const current = this.ensureActiveSessionForAgent(agentId);
    const now = nowIso();
    const carrySummary = opts?.carryOverSummary?.trim() || null;

    // If current session is completely empty and has no summary, keep it clean in place
    if (current.messageCount === 0 && !current.compactedSummary && !carrySummary) {
      return { archivedSession: null, activeSession: current };
    }

    let archivedSession: AgentSessionRecord | null = null;
    if (current.messageCount > 0 || current.compactedSummary) {
      this.db
        .prepare(`UPDATE agent_sessions SET status = 'archived', archived_at = ?, updated_at = ? WHERE id = ?`)
        .run(now, now, current.id);
      archivedSession = this.loadSessionWithStats(current.id);
    } else {
      this.db.prepare(`DELETE FROM agent_sessions WHERE id = ?`).run(current.id);
    }

    const newId = genId('ses');
    const title = opts?.title?.trim() || 'New Chat';
    this.db
      .prepare(
        `INSERT INTO agent_sessions (
           id, agent_id, channel_id, title, status, compacted_summary, compacted_at, compacted_turn_count, created_at, updated_at
         ) VALUES (?, ?, ?, ?, 'active', ?, ?, 0, ?, ?)`,
      )
      .run(
        newId,
        agentId,
        current.channelId,
        title,
        carrySummary,
        carrySummary ? now : null,
        now,
        now,
      );

    return {
      archivedSession,
      activeSession: this.loadSessionWithStats(newId)!,
    };
  }

  activateSession(agentId: string, sessionId: string): AgentSessionRecord {
    const target = this.getSession(agentId, sessionId);
    if (!target) throw new Error(`Session not found for agent: ${sessionId}`);
    if (target.status === 'active') return target;

    const current = this.ensureActiveSessionForAgent(agentId);
    const now = nowIso();
    if (current.id !== target.id) {
      if (current.messageCount > 0 || current.compactedSummary) {
        this.db
          .prepare(`UPDATE agent_sessions SET status = 'archived', archived_at = ?, updated_at = ? WHERE id = ?`)
          .run(now, now, current.id);
      } else {
        this.db.prepare(`DELETE FROM agent_sessions WHERE id = ?`).run(current.id);
      }
    }

    this.db
      .prepare(`UPDATE agent_sessions SET status = 'active', archived_at = NULL, updated_at = ? WHERE id = ? AND agent_id = ?`)
      .run(now, sessionId, agentId);
    return this.loadSessionWithStats(sessionId)!;
  }

  deleteSession(
    agentId: string,
    sessionId: string,
  ): { deleted: boolean; wasActive: boolean; newActiveSession: AgentSessionRecord | null } {
    const target = this.getSession(agentId, sessionId);
    if (!target) return { deleted: false, wasActive: false, newActiveSession: null };

    const wasActive = target.status === 'active';
    // Strictly scoped to this single agent's DM channel + session_id.
    // Never touches workspace files, AGENTS.md, SOUL.md, MEMORY.md, skills, memories, Vault, or other agents.
    this.db
      .prepare('DELETE FROM messages WHERE channel_id = ? AND session_id = ?')
      .run(target.channelId, target.id);
    this.db
      .prepare('DELETE FROM agent_sessions WHERE id = ? AND agent_id = ?')
      .run(target.id, agentId);

    let newActiveSession: AgentSessionRecord | null = null;
    if (wasActive) {
      const id = genId('ses');
      const now = nowIso();
      this.db
        .prepare(
          `INSERT INTO agent_sessions (id, agent_id, channel_id, title, status, created_at, updated_at)
           VALUES (?, ?, ?, 'New Chat', 'active', ?, ?)`,
        )
        .run(id, agentId, target.channelId, now, now);
      newActiveSession = this.loadSessionWithStats(id);
    }
    return { deleted: true, wasActive, newActiveSession };
  }

  listMessagesForSession(
    channelId: string,
    sessionId: string,
    limit = 200,
    opts?: { includeSteps?: boolean },
  ): MessageRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM (
           SELECT * FROM messages WHERE channel_id = ? AND session_id = ? ORDER BY created_at DESC LIMIT ?
         ) ORDER BY created_at ASC`,
      )
      .all(channelId, sessionId, limit) as unknown as RawMessageRow[];
    const messages = rows.map((r) => this.mapMessage(r));
    if (opts?.includeSteps !== false) {
      const stepMap = this.listMessageStepsByMessageIds(messages.map((m) => m.id));
      for (const msg of messages) {
        const steps = stepMap.get(msg.id);
        if (steps && steps.length > 0) {
          msg.metadata = { ...msg.metadata, activitySteps: steps };
        }
      }
    }
    return messages;
  }

  listMessages(channelId: string, limit = 100, opts?: { includeSteps?: boolean }): MessageRecord[] {
    const ch = this.db
      .prepare('SELECT kind, agent_id FROM channels WHERE id = ?')
      .get(channelId) as unknown as { kind: string; agent_id: string | null } | undefined;
    if (ch?.kind === 'dm' && ch.agent_id) {
      const active = this.ensureActiveSessionForDmChannel(channelId, ch.agent_id);
      return this.listMessagesForSession(channelId, active.id, limit, opts);
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM (
           SELECT * FROM messages WHERE channel_id = ? ORDER BY created_at DESC LIMIT ?
         ) ORDER BY created_at ASC`,
      )
      .all(channelId, limit) as unknown as RawMessageRow[];
    const messages = rows.map((r) => this.mapMessage(r));
    if (opts?.includeSteps !== false) {
      const stepMap = this.listMessageStepsByMessageIds(messages.map((m) => m.id));
      for (const msg of messages) {
        const steps = stepMap.get(msg.id);
        if (steps && steps.length > 0) {
          msg.metadata = { ...msg.metadata, activitySteps: steps };
        }
      }
    }
    return messages;
  }

  createMessage(input: {
    id?: string;
    channelId: string;
    sessionId?: string | null;
    jobId?: string | null;
    senderType: MessageSenderType;
    senderAgentId?: string | null;
    providerId?: string | null;
    modelUsed?: string | null;
    contentMd: string;
    metadata?: Record<string, unknown>;
  }): MessageRecord {
    const id = input.id ?? genId('msg');
    const now = nowIso();

    let resolvedSessionId: string | null = input.sessionId ?? null;
    const ch = this.db
      .prepare('SELECT kind, agent_id FROM channels WHERE id = ?')
      .get(input.channelId) as unknown as { kind: string; agent_id: string | null } | undefined;
    if (!resolvedSessionId && ch?.kind === 'dm' && ch.agent_id) {
      resolvedSessionId = this.ensureActiveSessionForDmChannel(input.channelId, ch.agent_id).id;
    }

    this.db
      .prepare(
        `INSERT INTO messages (
           id, channel_id, session_id, job_id, sender_type, sender_agent_id,
           provider_id, model_used, content_md, metadata_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.channelId,
        resolvedSessionId,
        input.jobId ?? null,
        input.senderType,
        input.senderAgentId ?? null,
        input.providerId ?? null,
        input.modelUsed ?? null,
        input.contentMd,
        JSON.stringify(input.metadata ?? {}),
        now,
      );

    if (resolvedSessionId) {
      if (input.senderType === 'user') {
        const sRow = this.db
          .prepare('SELECT title FROM agent_sessions WHERE id = ?')
          .get(resolvedSessionId) as unknown as { title: string } | undefined;
        if (sRow && sRow.title === 'New Chat') {
          this.db
            .prepare('UPDATE agent_sessions SET title = ?, updated_at = ? WHERE id = ?')
            .run(this.deriveSessionTitle(input.contentMd), now, resolvedSessionId);
        } else {
          this.db.prepare('UPDATE agent_sessions SET updated_at = ? WHERE id = ?').run(now, resolvedSessionId);
        }
      } else {
        this.db.prepare('UPDATE agent_sessions SET updated_at = ? WHERE id = ?').run(now, resolvedSessionId);
      }
    }

    const row = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as unknown as RawMessageRow;
    return this.mapMessage(row);
  }

  getMessage(id: string, opts?: { includeSteps?: boolean }): MessageRecord | null {
    const row = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as unknown as RawMessageRow | undefined;
    if (!row) return null;
    const msg = this.mapMessage(row);
    if (opts?.includeSteps !== false) {
      const steps = this.listMessageSteps(id);
      if (steps.length > 0) {
        msg.metadata = { ...msg.metadata, activitySteps: steps };
      }
    }
    return msg;
  }

  updateMessageMetadata(id: string, metadata: Record<string, unknown>): MessageRecord | null {
    const existing = this.getMessage(id);
    if (!existing) return null;
    this.db
      .prepare('UPDATE messages SET metadata_json = ? WHERE id = ?')
      .run(JSON.stringify(metadata), id);
    return this.getMessage(id);
  }

  // -------------------------------------------------------------------------
  // Message Attachments
  // -------------------------------------------------------------------------

  private mapAttachment(row: Record<string, unknown>): MessageAttachmentRecord {
    return {
      id: String(row.id),
      agentId: String(row.agent_id),
      channelId: String(row.channel_id),
      messageId: row.message_id ? String(row.message_id) : null,
      kind: String(row.kind) as MessageAttachmentKind,
      filename: String(row.filename),
      storedName: String(row.stored_name),
      workspaceRelPath: String(row.workspace_rel_path),
      mimeType: String(row.mime_type),
      sizeBytes: Number(row.size_bytes),
      textPreview: row.text_preview !== null && row.text_preview !== undefined ? String(row.text_preview) : null,
      createdAt: String(row.created_at),
    };
  }

  createAttachment(input: {
    id?: string;
    agentId: string;
    channelId: string;
    messageId?: string | null;
    kind: MessageAttachmentKind;
    filename: string;
    storedName: string;
    workspaceRelPath: string;
    mimeType: string;
    sizeBytes: number;
    textPreview?: string | null;
  }): MessageAttachmentRecord {
    const id = input.id ?? genId('att');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO message_attachments (
           id, agent_id, channel_id, message_id, kind, filename,
           stored_name, workspace_rel_path, mime_type, size_bytes, text_preview, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.agentId,
        input.channelId,
        input.messageId ?? null,
        input.kind,
        input.filename,
        input.storedName,
        input.workspaceRelPath,
        input.mimeType,
        input.sizeBytes,
        input.textPreview ?? null,
        now,
      );
    return this.getAttachment(id)!;
  }

  getAttachment(id: string): MessageAttachmentRecord | null {
    const row = this.db
      .prepare('SELECT * FROM message_attachments WHERE id = ?')
      .get(id) as unknown as Record<string, unknown> | undefined;
    return row ? this.mapAttachment(row) : null;
  }

  listAttachments(filter?: {
    channelId?: string;
    agentId?: string;
    limit?: number;
  }): MessageAttachmentRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (filter?.channelId) {
      clauses.push('channel_id = ?');
      params.push(filter.channelId);
    }
    if (filter?.agentId) {
      clauses.push('agent_id = ?');
      params.push(filter.agentId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(200, Math.round(filter?.limit ?? 50)));
    const rows = this.db
      .prepare(`SELECT * FROM message_attachments ${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, limit) as unknown as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAttachment(r));
  }

  listAttachmentsByIds(ids: string[]): MessageAttachmentRecord[] {
    if (ids.length === 0) return [];
    const placeholders = ids.map(() => '?').join(',');
    const rows = this.db
      .prepare(`SELECT * FROM message_attachments WHERE id IN (${placeholders})`)
      .all(...ids) as unknown as Array<Record<string, unknown>>;
    const byId = new Map(rows.map((r) => [String(r.id), this.mapAttachment(r)]));
    return ids.map((id) => byId.get(id)).filter((a): a is MessageAttachmentRecord => Boolean(a));
  }

  linkAttachmentsToMessage(ids: string[], messageId: string, agentId: string, channelId: string): void {
    if (ids.length === 0) return;
    const stmt = this.db.prepare(
      `UPDATE message_attachments
       SET message_id = ?
       WHERE id = ? AND agent_id = ? AND channel_id = ? AND message_id IS NULL`,
    );
    for (const id of ids) {
      stmt.run(messageId, id, agentId, channelId);
    }
  }

  deleteAttachment(id: string): boolean {
    const info = this.db.prepare('DELETE FROM message_attachments WHERE id = ?').run(id);
    return info.changes > 0;
  }

  // -------------------------------------------------------------------------
  // Jobs
  // -------------------------------------------------------------------------

  private mapJob(row: RawJobRow): JobRecord {
    return {
      id: row.id,
      channelId: row.channel_id,
      agentId: row.agent_id,
      triggerType: row.trigger_type as JobTriggerType,
      status: row.status as JobStatus,
      providerId: row.provider_id,
      modelUsed: row.model_used,
      stepCount: row.step_count,
      errorText: row.error_text,
      createdAt: row.created_at,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
    };
  }

  createJob(input: {
    id?: string;
    channelId: string;
    agentId: string;
    triggerType?: JobTriggerType;
    status?: JobStatus;
    providerId?: string | null;
    modelUsed?: string | null;
  }): JobRecord {
    const id = input.id ?? genId('job');
    const now = nowIso();
    const status = input.status ?? 'running';
    this.db
      .prepare(
        `INSERT INTO jobs (id, channel_id, agent_id, trigger_type, status, provider_id, model_used, step_count, created_at, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      )
      .run(
        id,
        input.channelId,
        input.agentId,
        input.triggerType ?? 'chat',
        status,
        input.providerId ?? null,
        input.modelUsed ?? null,
        now,
        status === 'running' ? now : null,
      );
    return this.getJob(id)!;
  }

  getJob(id: string): JobRecord | null {
    const row = this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as unknown as RawJobRow | undefined;
    return row ? this.mapJob(row) : null;
  }

  listJobs(limit = 50): JobRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?')
      .all(limit) as unknown as RawJobRow[];
    return rows.map((r) => this.mapJob(r));
  }

  updateJob(
    id: string,
    patch: Partial<{
      status: JobStatus;
      providerId: string | null;
      modelUsed: string | null;
      stepCount: number;
      errorText: string | null;
      finishedAt: string | null;
    }>,
  ): JobRecord | null {
    const existing = this.getJob(id);
    if (!existing) return null;
    const isTerminal =
      patch.status === 'completed' ||
      patch.status === 'quiet_exit' ||
      patch.status === 'failed' ||
      patch.status === 'cancelled';
    this.db
      .prepare(
        `UPDATE jobs
         SET status = ?, provider_id = ?, model_used = ?, step_count = ?, error_text = ?, finished_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.status ?? existing.status,
        patch.providerId !== undefined ? patch.providerId : existing.providerId,
        patch.modelUsed !== undefined ? patch.modelUsed : existing.modelUsed,
        patch.stepCount ?? existing.stepCount,
        patch.errorText !== undefined ? patch.errorText : existing.errorText,
        patch.finishedAt !== undefined ? patch.finishedAt : isTerminal ? nowIso() : existing.finishedAt,
        id,
      );
    return this.getJob(id);
  }

  countRunningJobs(): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM jobs WHERE status IN ('running', 'queued')`)
      .get() as unknown as { cnt: number };
    return Number(row.cnt);
  }

  countPendingApprovals(): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM approvals WHERE status = 'pending'`)
      .get() as unknown as { cnt: number };
    return Number(row.cnt);
  }

  // -------------------------------------------------------------------------
  // Memory Items + FTS5
  // -------------------------------------------------------------------------

  private mapMemory(row: RawMemoryRow): MemoryItem {
    const source: MemoryEntrySource =
      row.source === 'auto' ? 'auto' : 'manual';
    return {
      id: row.id,
      agentId: row.agent_id,
      tier: row.tier as MemoryTier,
      category: row.category,
      content: row.content,
      pinned: Boolean(row.pinned),
      source,
      autoCapturedAt: row.auto_captured_at ? String(row.auto_captured_at) : null,
      undoneAt: row.undone_at ? String(row.undone_at) : null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listMemoryItems(agentId: string, opts?: { includeUndone?: boolean }): MemoryItem[] {
    const includeUndone = opts?.includeUndone === true;
    const rows = this.db
      .prepare(
        `SELECT * FROM memory_items
         WHERE agent_id = ?${includeUndone ? '' : ' AND undone_at IS NULL'}
         ORDER BY pinned DESC, CASE WHEN tier = 'core' THEN 0 ELSE 1 END ASC, updated_at DESC`,
      )
      .all(agentId) as unknown as RawMemoryRow[];
    return rows.map((r) => this.mapMemory(r));
  }

  getMemoryItem(itemId: string): MemoryItem | null {
    const row = this.db
      .prepare('SELECT * FROM memory_items WHERE id = ?')
      .get(itemId) as unknown as RawMemoryRow | undefined;
    return row ? this.mapMemory(row) : null;
  }

  createMemoryItem(input: {
    agentId: string;
    tier: MemoryTier;
    category: string;
    content: string;
    pinned: boolean;
    source?: MemoryEntrySource;
    autoCapturedAt?: string | null;
  }): MemoryItem {
    const id = genId('mem');
    const now = nowIso();
    const source: MemoryEntrySource = input.source === 'auto' ? 'auto' : 'manual';
    const autoCapturedAt = input.autoCapturedAt !== undefined ? input.autoCapturedAt : source === 'auto' ? now : null;
    this.db
      .prepare(
        `INSERT INTO memory_items (id, agent_id, tier, category, content, pinned, source, auto_captured_at, undone_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      )
      .run(
        id,
        input.agentId,
        input.tier,
        input.category,
        input.content,
        input.pinned ? 1 : 0,
        source,
        autoCapturedAt,
        now,
        now,
      );
    return this.getMemoryItem(id)!;
  }

  countMemoryItems(agentId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM memory_items WHERE agent_id = ?')
      .get(agentId) as unknown as { cnt: number };
    return Number(row.cnt);
  }

  enforceMemoryCapForAgent(
    agentId: string,
    maxMemories: number,
    behavior: 'prune_oldest' | 'notify_stop',
    reserveSlots = 0,
  ): { allowed: boolean; prunedCount: number; currentCount: number; limit: number } {
    const limit = Math.max(1, Math.round(maxMemories));
    const currentCount = this.countMemoryItems(agentId);
    const excess = currentCount + reserveSlots - limit;
    if (excess <= 0) {
      return { allowed: true, prunedCount: 0, currentCount, limit };
    }
    if (behavior === 'notify_stop') {
      return { allowed: false, prunedCount: 0, currentCount, limit };
    }

    const candidates = this.db
      .prepare(
        `SELECT id FROM memory_items
         WHERE agent_id = ? AND pinned = 0
         ORDER BY CASE WHEN tier = 'archive' THEN 0 ELSE 1 END ASC, updated_at ASC, created_at ASC
         LIMIT ?`,
      )
      .all(agentId, excess) as unknown as Array<{ id: string }>;

    const delStmt = this.db.prepare('DELETE FROM memory_items WHERE id = ? AND agent_id = ?');
    for (const c of candidates) {
      delStmt.run(c.id, agentId);
    }

    const afterCount = this.countMemoryItems(agentId);
    return {
      allowed: afterCount + reserveSlots <= limit,
      prunedCount: candidates.length,
      currentCount: afterCount,
      limit,
    };
  }

  createMemoryItemWithCap(input: {
    agentId: string;
    tier: MemoryTier;
    category: string;
    content: string;
    pinned: boolean;
    source?: MemoryEntrySource;
    autoCapturedAt?: string | null;
  }): {
    saved: boolean;
    item?: MemoryItem;
    prunedCount: number;
    capReached: boolean;
    currentCount: number;
    limit: number;
    error?: string;
  } {
    const cm = this.getGlobalSettings().contextMemory;
    const capRes = this.enforceMemoryCapForAgent(
      input.agentId,
      cm.maxMemoriesPerAgent,
      cm.memoryCapBehavior,
      1,
    );
    if (!capRes.allowed) {
      return {
        saved: false,
        prunedCount: capRes.prunedCount,
        capReached: true,
        currentCount: capRes.currentCount,
        limit: capRes.limit,
        error: `Memory limit reached (${capRes.currentCount}/${capRes.limit}). ${
          cm.memoryCapBehavior === 'notify_stop'
            ? 'New memory was not saved.'
            : 'Remaining memories are pinned and cannot be auto-pruned.'
        }`,
      };
    }
    const item = this.createMemoryItem(input);
    return {
      saved: true,
      item,
      prunedCount: capRes.prunedCount,
      capReached: false,
      currentCount: capRes.currentCount + 1,
      limit: capRes.limit,
    };
  }

  updateMemoryItem(
    agentId: string,
    itemId: string,
    patch: Partial<{ tier: MemoryTier; category: string; content: string; pinned: boolean; source: MemoryEntrySource; autoCapturedAt?: string | null; undoneAt?: string | null }>,
  ): MemoryItem | null {
    const existing = this.getMemoryItem(itemId);
    if (!existing || existing.agentId !== agentId) return null;
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE memory_items
         SET tier = ?, category = ?, content = ?, pinned = ?, source = ?, auto_captured_at = ?, undone_at = ?, updated_at = ?
         WHERE id = ? AND agent_id = ?`,
      )
      .run(
        patch.tier ?? existing.tier,
        patch.category ?? existing.category,
        patch.content ?? existing.content,
        patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : existing.pinned ? 1 : 0,
        patch.source ?? existing.source ?? 'manual',
        patch.autoCapturedAt !== undefined ? patch.autoCapturedAt : (existing.autoCapturedAt ?? null),
        patch.undoneAt !== undefined ? patch.undoneAt : (existing.undoneAt ?? null),
        now,
        itemId,
        agentId,
      );
    return this.getMemoryItem(itemId);
  }

  deleteMemoryItem(agentId: string, itemId: string): boolean {
    const info = this.db
      .prepare('DELETE FROM memory_items WHERE id = ? AND agent_id = ?')
      .run(itemId, agentId);
    return info.changes > 0;
  }

  undoMemoryItem(agentId: string, itemId: string): MemoryItem | null {
    const existing = this.getMemoryItem(itemId);
    if (!existing || existing.agentId !== agentId) return null;
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE memory_items
         SET undone_at = ?, updated_at = ?
         WHERE id = ? AND agent_id = ?`,
      )
      .run(now, now, itemId, agentId);
    return this.getMemoryItem(itemId);
  }

  promoteMemoryItem(agentId: string, itemId: string): MemoryItem | null {
    const existing = this.getMemoryItem(itemId);
    if (!existing || existing.agentId !== agentId) return null;
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE memory_items
         SET tier = 'core', pinned = 1, undone_at = NULL, source = 'manual', updated_at = ?
         WHERE id = ? AND agent_id = ?`,
      )
      .run(now, itemId, agentId);
    return this.getMemoryItem(itemId);
  }

  searchMemory(agentId: string, rawQuery: string, limit = 30): MemoryItem[] {
    const trimmed = rawQuery.trim();
    if (!trimmed) return this.listMemoryItems(agentId).slice(0, limit);

    // Tokenize safely for FTS5 MATCH so punctuation/hyphens never throw syntax errors.
    const tokens = trimmed
      .split(/\s+/)
      .map((t) => t.replace(/[^a-zA-Z0-9_-]/g, ''))
      .filter(Boolean);
    if (tokens.length === 0) return [];

    const ftsQuery = tokens.map((t) => `"${t}"*`).join(' OR ');
    try {
      const rows = this.db
        .prepare(
          `SELECT m.*
           FROM memory_fts f
           JOIN memory_items m ON m.id = f.item_id
           WHERE memory_fts MATCH ? AND f.agent_id = ?
           ORDER BY bm25(memory_fts) ASC, m.pinned DESC
           LIMIT ?`,
        )
        .all(ftsQuery, agentId, limit) as unknown as RawMemoryRow[];
      return rows.map((r) => this.mapMemory(r));
    } catch {
      const like = `%${trimmed}%`;
      const rows = this.db
        .prepare(
          `SELECT * FROM memory_items
           WHERE agent_id = ? AND (content LIKE ? OR category LIKE ?)
           ORDER BY pinned DESC, updated_at DESC
           LIMIT ?`,
        )
        .all(agentId, like, like, limit) as unknown as RawMemoryRow[];
      return rows.map((r) => this.mapMemory(r));
    }
  }

  // -------------------------------------------------------------------------
  // Audit Logs
  // -------------------------------------------------------------------------

  private mapAudit(row: RawAuditRow): AuditLogRecord {
    return {
      id: row.id,
      jobId: row.job_id,
      agentId: row.agent_id,
      actionType: row.action_type,
      toolName: row.tool_name,
      accountScope: row.account_scope,
      inputSummary: row.input_summary,
      outputSummary: row.output_summary,
      decision: row.decision,
      riskCategory: (row.risk_category as RiskCategory | null | undefined) ?? null,
      riskReason: row.risk_reason ?? null,
      durationMs: row.duration_ms,
      createdAt: row.created_at,
    };
  }

  logAudit(input: {
    jobId?: string | null;
    agentId?: string | null;
    actionType: string;
    toolName?: string | null;
    accountScope?: string | null;
    inputSummary?: string | null;
    outputSummary?: string | null;
    decision: string;
    riskCategory?: RiskCategory | null;
    riskReason?: string | null;
    durationMs?: number | null;
  }): AuditLogRecord {
    const id = genId('aud');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO audit_logs (
           id, job_id, agent_id, action_type, tool_name, account_scope,
           input_summary, output_summary, decision, risk_category, risk_reason, duration_ms, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.jobId ?? null,
        input.agentId ?? null,
        input.actionType,
        input.toolName ?? null,
        input.accountScope ?? null,
        input.inputSummary ?? null,
        input.outputSummary ?? null,
        input.decision,
        input.riskCategory ?? null,
        input.riskReason ?? null,
        input.durationMs ?? null,
        now,
      );
    const row = this.db.prepare('SELECT * FROM audit_logs WHERE id = ?').get(id) as unknown as RawAuditRow;
    return this.mapAudit(row);
  }

  listAuditLogs(options?: { agentId?: string; limit?: number }): AuditLogRecord[] {
    const limit = Math.min(Math.max(options?.limit ?? 60, 1), 300);
    if (options?.agentId) {
      const rows = this.db
        .prepare('SELECT * FROM audit_logs WHERE agent_id = ? ORDER BY created_at DESC LIMIT ?')
        .all(options.agentId, limit) as unknown as RawAuditRow[];
      return rows.map((r) => this.mapAudit(r));
    }
    const rows = this.db
      .prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?')
      .all(limit) as unknown as RawAuditRow[];
    return rows.map((r) => this.mapAudit(r));
  }

  // -------------------------------------------------------------------------
  // Schema Meta & Cleanup Helpers
  // -------------------------------------------------------------------------

  hasSchemaMeta(key: string): boolean {
    const row = this.db
      .prepare('SELECT value FROM schema_meta WHERE key = ?')
      .get(key) as unknown as { value: string } | undefined;
    return Boolean(row);
  }

  setSchemaMeta(key: string, value: string): void {
    this.db
      .prepare('INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?, ?)')
      .run(key, value);
  }

  clearBrowserProfileAssignment(profileId: string): void {
    this.db
      .prepare('UPDATE agents SET browser_profile_id = NULL, updated_at = ? WHERE browser_profile_id = ?')
      .run(nowIso(), profileId);
  }

  deleteEmptyOrphanedRooms(): number {
    const info = this.db
      .prepare(
        `DELETE FROM channels
         WHERE kind = 'room'
           AND coordinator_agent_id IS NULL
           AND NOT EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id = channels.id)`,
      )
      .run();
    return Number(info.changes);
  }

  // -------------------------------------------------------------------------
  // Unified Global Settings, Background Assets & Online Backup
  // -------------------------------------------------------------------------

  getGlobalSettings(): GlobalSettings {
    const row = this.db
      .prepare(`SELECT * FROM global_settings WHERE id = 'default'`)
      .get() as unknown as
      | {
          appearance_json: string;
          context_memory_json: string;
          providers_json: string;
          composio_json?: string;
          skills_json: string;
          security_json: string;
          notifications_backup_json: string;
          desktop_environments_json?: string;
          advanced_json: string;
          updated_at: string;
        }
      | undefined;

    if (!row) {
      return GlobalSettingsSchema.parse({ updatedAt: nowIso() });
    }

    const rawAppearance = safeJsonParse<Record<string, unknown>>(row.appearance_json, {});
    if (
      typeof rawAppearance.accentPreset === 'string' &&
      rawAppearance.accentPreset !== 'custom' &&
      !(ACCENT_PRESET_IDS as readonly string[]).includes(rawAppearance.accentPreset)
    ) {
      rawAppearance.accentPreset = 'slate-blue';
    }
    if (
      typeof rawAppearance.backgroundPresetId === 'string' &&
      !(BACKGROUND_PRESET_IDS as readonly string[]).includes(rawAppearance.backgroundPresetId)
    ) {
      rawAppearance.backgroundPresetId = 'subtle-grid';
    }

    return GlobalSettingsSchema.parse({
      appearance: rawAppearance,
      contextMemory: safeJsonParse<Record<string, unknown>>(row.context_memory_json, {}),
      providers: safeJsonParse<Record<string, unknown>>(row.providers_json, {}),
      composio: safeJsonParse<Record<string, unknown>>(row.composio_json, {}),
      skills: safeJsonParse<Record<string, unknown>>(row.skills_json, {}),
      security: safeJsonParse<Record<string, unknown>>(row.security_json, {}),
      notificationsBackup: safeJsonParse<Record<string, unknown>>(row.notifications_backup_json, {}),
      desktopEnvironments: safeJsonParse<Record<string, unknown>>(row.desktop_environments_json, {}),
      advanced: safeJsonParse<Record<string, unknown>>(row.advanced_json, {}),
      updatedAt: row.updated_at,
    });
  }

  patchGlobalSettings(patch: GlobalSettingsPatch): GlobalSettings {
    const current = this.getGlobalSettings();
    const merged = GlobalSettingsSchema.parse({
      appearance: { ...current.appearance, ...(patch.appearance ?? {}) },
      contextMemory: {
        ...current.contextMemory,
        ...(patch.contextMemory ?? {}),
        providerDefaults: {
          cloud: {
            ...current.contextMemory.providerDefaults.cloud,
            ...(patch.contextMemory?.providerDefaults?.cloud ?? {}),
          },
          local: {
            ...current.contextMemory.providerDefaults.local,
            ...(patch.contextMemory?.providerDefaults?.local ?? {}),
          },
        },
      },
      providers: { ...current.providers, ...(patch.providers ?? {}) },
      composio: { ...current.composio, ...(patch.composio ?? {}) },
      skills: { ...current.skills, ...(patch.skills ?? {}) },
      security: { ...current.security, ...(patch.security ?? {}) },
      notificationsBackup: { ...current.notificationsBackup, ...(patch.notificationsBackup ?? {}) },
      desktopEnvironments: {
        ...current.desktopEnvironments,
        ...(patch.desktopEnvironments ?? {}),
        sandboxPolicy: {
          ...current.desktopEnvironments.sandboxPolicy,
          ...(patch.desktopEnvironments?.sandboxPolicy ?? {}),
        },
      },
      advanced: { ...current.advanced, ...(patch.advanced ?? {}) },
      updatedAt: nowIso(),
    });
    this.saveGlobalSettingsRow(merged);
    return merged;
  }

  resetGlobalSettings(section?: GlobalSettingsSection): GlobalSettings {
    const defaults = GlobalSettingsSchema.parse({ updatedAt: nowIso() });
    if (!section) {
      this.saveGlobalSettingsRow(defaults);
      return defaults;
    }
    const current = this.getGlobalSettings();
    const next = GlobalSettingsSchema.parse({
      ...current,
      [section]: defaults[section],
      updatedAt: nowIso(),
    });
    this.saveGlobalSettingsRow(next);
    return next;
  }

  private saveGlobalSettingsRow(settings: GlobalSettings): void {
    const updatedAt = settings.updatedAt ?? nowIso();
    this.db
      .prepare(
        `INSERT INTO global_settings (
           id, appearance_json, context_memory_json, providers_json, composio_json,
           skills_json, security_json, notifications_backup_json, desktop_environments_json, advanced_json, updated_at
         ) VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           appearance_json = excluded.appearance_json,
           context_memory_json = excluded.context_memory_json,
           providers_json = excluded.providers_json,
           composio_json = excluded.composio_json,
           skills_json = excluded.skills_json,
           security_json = excluded.security_json,
           notifications_backup_json = excluded.notifications_backup_json,
           desktop_environments_json = excluded.desktop_environments_json,
           advanced_json = excluded.advanced_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        JSON.stringify(settings.appearance),
        JSON.stringify(settings.contextMemory),
        JSON.stringify(settings.providers),
        JSON.stringify(settings.composio),
        JSON.stringify(settings.skills),
        JSON.stringify(settings.security),
        JSON.stringify(settings.notificationsBackup),
        JSON.stringify(settings.desktopEnvironments),
        JSON.stringify(settings.advanced),
        updatedAt,
      );
  }

  private mapBackgroundAsset(row: Record<string, unknown>): BackgroundAssetRecord {
    return {
      id: String(row.id),
      filename: String(row.filename),
      storedName: String(row.stored_name),
      mimeType: String(row.mime_type),
      sizeBytes: Number(row.size_bytes),
      createdAt: String(row.created_at),
    };
  }

  listBackgroundAssets(): BackgroundAssetRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM background_assets ORDER BY created_at DESC')
      .all() as unknown as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapBackgroundAsset(r));
  }

  getBackgroundAsset(id: string): BackgroundAssetRecord | null {
    const row = this.db
      .prepare('SELECT * FROM background_assets WHERE id = ?')
      .get(id) as unknown as Record<string, unknown> | undefined;
    return row ? this.mapBackgroundAsset(row) : null;
  }

  createBackgroundAsset(input: {
    id?: string;
    filename: string;
    storedName: string;
    mimeType: string;
    sizeBytes: number;
  }): BackgroundAssetRecord {
    const id = input.id ?? genId('bg');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO background_assets (id, filename, stored_name, mime_type, size_bytes, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.filename, input.storedName, input.mimeType, input.sizeBytes, now);
    return this.getBackgroundAsset(id)!;
  }

  deleteBackgroundAsset(id: string): boolean {
    const info = this.db.prepare('DELETE FROM background_assets WHERE id = ?').run(id);
    return info.changes > 0;
  }

  // -------------------------------------------------------------------------
  // Feedback Hub (Bug Reports & Feature Requests)
  // -------------------------------------------------------------------------

  private mapFeedbackReport(row: Record<string, unknown>): FeedbackReportRecord {
    return {
      id: String(row.id),
      kind: (row.kind === 'feature' ? 'feature' : 'bug') as FeedbackKind,
      title: String(row.title),
      summary: String(row.summary),
      stepsToReproduce: row.steps_to_reproduce ? String(row.steps_to_reproduce) : null,
      expectedBehavior: row.expected_behavior ? String(row.expected_behavior) : null,
      actualBehavior: row.actual_behavior ? String(row.actual_behavior) : null,
      proposedSolution: row.proposed_solution ? String(row.proposed_solution) : null,
      severity: String(row.severity || 'medium') as FeedbackSeverity,
      component: row.component ? String(row.component) : null,
      status: String(row.status || 'open') as FeedbackStatus,
      agentId: row.agent_id ? String(row.agent_id) : null,
      agentName: row.agent_name ? String(row.agent_name) : null,
      channelId: row.channel_id ? String(row.channel_id) : null,
      source: row.source === 'user' ? 'user' : 'agent',
      diagnostics: row.diagnostics_json
        ? safeJsonParse<FeedbackDiagnostics | null>(String(row.diagnostics_json), null)
        : null,
      githubIssueUrl: row.github_issue_url ? String(row.github_issue_url) : null,
      githubIssueNumber:
        typeof row.github_issue_number === 'number' ? row.github_issue_number : null,
      resolvedVersion: row.resolved_version ? String(row.resolved_version) : null,
      resolvedAt: row.resolved_at ? String(row.resolved_at) : null,
      resolvedIssueNumber:
        typeof row.resolved_issue_number === 'number' ? row.resolved_issue_number : null,
      completionSeenAt: row.completion_seen_at ? String(row.completion_seen_at) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  createFeedbackReport(input: {
    id?: string;
    kind: FeedbackKind;
    title: string;
    summary: string;
    stepsToReproduce?: string | null;
    expectedBehavior?: string | null;
    actualBehavior?: string | null;
    proposedSolution?: string | null;
    severity?: FeedbackSeverity;
    component?: string | null;
    status?: FeedbackStatus;
    agentId?: string | null;
    agentName?: string | null;
    channelId?: string | null;
    source: 'agent' | 'user';
    diagnostics?: FeedbackDiagnostics | null;
  }): FeedbackReportRecord {
    const id = input.id ?? genId('fb');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO feedback_reports (
          id, kind, title, summary, steps_to_reproduce, expected_behavior, actual_behavior,
          proposed_solution, severity, component, status, agent_id, agent_name, channel_id,
          source, diagnostics_json, github_issue_url, github_issue_number, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
      )
      .run(
        id,
        input.kind,
        input.title,
        input.summary,
        input.stepsToReproduce ?? null,
        input.expectedBehavior ?? null,
        input.actualBehavior ?? null,
        input.proposedSolution ?? null,
        input.severity ?? 'medium',
        input.component ?? null,
        input.status ?? 'open',
        input.agentId ?? null,
        input.agentName ?? null,
        input.channelId ?? null,
        input.source,
        input.diagnostics ? JSON.stringify(input.diagnostics) : null,
        now,
        now,
      );
    return this.getFeedbackReport(id)!;
  }

  getFeedbackReport(id: string): FeedbackReportRecord | null {
    const row = this.db
      .prepare('SELECT * FROM feedback_reports WHERE id = ?')
      .get(id) as unknown as Record<string, unknown> | undefined;
    return row ? this.mapFeedbackReport(row) : null;
  }

  listFeedbackReports(opts?: {
    kind?: FeedbackKind;
    status?: FeedbackStatus;
    agentId?: string;
    query?: string;
    limit?: number;
  }): FeedbackReportRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (opts?.kind) {
      clauses.push('kind = ?');
      params.push(opts.kind);
    }
    if (opts?.status) {
      clauses.push('status = ?');
      params.push(opts.status);
    }
    if (opts?.agentId) {
      clauses.push('agent_id = ?');
      params.push(opts.agentId);
    }
    if (opts?.query && opts.query.trim()) {
      const like = `%${opts.query.trim()}%`;
      clauses.push('(title LIKE ? OR summary LIKE ? OR COALESCE(component, \'\') LIKE ?)');
      params.push(like, like, like);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(200, Math.max(1, opts?.limit ?? 100));
    params.push(limit);
    const rows = this.db
      .prepare(`SELECT * FROM feedback_reports ${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params) as unknown as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapFeedbackReport(r));
  }

  countOpenFeedbackReports(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM feedback_reports WHERE status = 'open'")
      .get() as unknown as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  countUnseenCompletedFeedbackReports(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM feedback_reports WHERE status = 'resolved' AND completion_seen_at IS NULL")
      .get() as unknown as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  updateFeedbackReport(
    id: string,
    patch: {
      status?: FeedbackStatus;
      severity?: FeedbackSeverity;
      title?: string;
      summary?: string;
      component?: string | null;
      githubIssueUrl?: string | null;
      githubIssueNumber?: number | null;
      resolvedVersion?: string | null;
      resolvedAt?: string | null;
      resolvedIssueNumber?: number | null;
      completionSeenAt?: string | null;
    },
  ): FeedbackReportRecord | null {
    const existing = this.getFeedbackReport(id);
    if (!existing) return null;
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE feedback_reports
         SET status = ?, severity = ?, title = ?, summary = ?, component = ?,
             github_issue_url = ?, github_issue_number = ?,
             resolved_version = ?, resolved_at = ?, resolved_issue_number = ?, completion_seen_at = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.status ?? existing.status,
        patch.severity ?? existing.severity,
        patch.title ?? existing.title,
        patch.summary ?? existing.summary,
        patch.component !== undefined ? patch.component : existing.component,
        patch.githubIssueUrl !== undefined ? patch.githubIssueUrl : existing.githubIssueUrl,
        patch.githubIssueNumber !== undefined ? patch.githubIssueNumber : existing.githubIssueNumber,
        patch.resolvedVersion !== undefined ? patch.resolvedVersion : (existing.resolvedVersion ?? null),
        patch.resolvedAt !== undefined ? patch.resolvedAt : (existing.resolvedAt ?? null),
        patch.resolvedIssueNumber !== undefined ? patch.resolvedIssueNumber : (existing.resolvedIssueNumber ?? null),
        patch.completionSeenAt !== undefined ? patch.completionSeenAt : (existing.completionSeenAt ?? null),
        now,
        id,
      );
    return this.getFeedbackReport(id);
  }

  markFeedbackCompletionSeen(id: string): FeedbackReportRecord | null {
    const existing = this.getFeedbackReport(id);
    if (!existing) return null;
    const now = nowIso();
    const seenAt = existing.completionSeenAt ?? now;
    this.db
      .prepare(
        `UPDATE feedback_reports
         SET completion_seen_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(seenAt, now, id);
    return this.getFeedbackReport(id);
  }

  markAllFeedbackCompletionsSeen(reportIds?: string[]): { markedCount: number; reports: FeedbackReportRecord[] } {
    const now = nowIso();
    const updated: FeedbackReportRecord[] = [];
    if (Array.isArray(reportIds) && reportIds.length > 0) {
      const uniqueIds = Array.from(new Set(reportIds.map((r) => r.trim()).filter(Boolean)));
      for (const id of uniqueIds) {
        const existing = this.getFeedbackReport(id);
        if (!existing || existing.status !== 'resolved' || existing.completionSeenAt) continue;
        const marked = this.markFeedbackCompletionSeen(id);
        if (marked) updated.push(marked);
      }
      return { markedCount: updated.length, reports: updated };
    }

    const unseenRows = this.db
      .prepare("SELECT id FROM feedback_reports WHERE status = 'resolved' AND completion_seen_at IS NULL")
      .all() as unknown as Array<{ id: string }>;
    if (unseenRows.length === 0) return { markedCount: 0, reports: [] };
    this.db
      .prepare(
        `UPDATE feedback_reports
         SET completion_seen_at = ?, updated_at = ?
         WHERE status = 'resolved' AND completion_seen_at IS NULL`,
      )
      .run(now, now);
    for (const row of unseenRows) {
      const rec = this.getFeedbackReport(row.id);
      if (rec) updated.push(rec);
    }
    return { markedCount: updated.length, reports: updated };
  }

  deleteFeedbackReport(id: string): boolean {
    const info = this.db.prepare('DELETE FROM feedback_reports WHERE id = ?').run(id);
    return info.changes > 0;
  }

  createOnlineBackup(targetPath: string): void {
    const escaped = targetPath.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${escaped}';`);
  }

  // -------------------------------------------------------------------------
  // Approvals Queue
  // -------------------------------------------------------------------------

  private mapApproval(row: RawApprovalRow): ApprovalRecord {
    return {
      id: row.id,
      jobId: row.job_id,
      channelId: row.channel_id ?? null,
      agentId: row.agent_id,
      toolName: row.tool_name,
      riskTier: row.risk_tier as RiskTier,
      accountScope: row.account_scope ?? null,
      scopeSummary: row.scope_summary,
      payload: safeJsonParse<Record<string, unknown>>(row.payload_json, {}),
      editedPayload: row.edited_payload_json
        ? safeJsonParse<Record<string, unknown>>(row.edited_payload_json, {})
        : null,
      grantHint: row.grant_hint_json
        ? safeJsonParse<ApprovalGrantHint | null>(row.grant_hint_json, null)
        : null,
      riskCategory: (row.risk_category as RiskCategory | null | undefined) ?? null,
      riskReason: row.risk_reason ?? null,
      status: row.status as ApprovalStatus,
      decisionNote: row.decision_note ?? null,
      createdAt: row.created_at,
      decidedAt: row.decided_at,
    };
  }

  createApproval(input: {
    jobId: string;
    channelId: string | null;
    agentId: string;
    toolName: string;
    riskTier: RiskTier;
    accountScope: string | null;
    scopeSummary: string;
    payload: Record<string, unknown>;
    grantHint?: ApprovalGrantHint | null;
    riskCategory?: RiskCategory | null;
    riskReason?: string | null;
  }): ApprovalRecord {
    const id = genId('appr');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO approvals (
           id, job_id, channel_id, agent_id, tool_name, risk_tier,
           account_scope, scope_summary, payload_json, grant_hint_json,
           risk_category, risk_reason, status, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      )
      .run(
        id,
        input.jobId,
        input.channelId,
        input.agentId,
        input.toolName,
        input.riskTier,
        input.accountScope,
        input.scopeSummary,
        JSON.stringify(input.payload),
        input.grantHint ? JSON.stringify(input.grantHint) : null,
        input.riskCategory ?? null,
        input.riskReason ?? null,
        now,
      );
    return this.getApproval(id)!;
  }

  getApproval(id: string): ApprovalRecord | null {
    const row = this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(id) as unknown as RawApprovalRow | undefined;
    return row ? this.mapApproval(row) : null;
  }

  listApprovals(options?: { status?: ApprovalStatus; channelId?: string; agentId?: string; limit?: number }): ApprovalRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (options?.status) {
      clauses.push('status = ?');
      params.push(options.status);
    }
    if (options?.channelId) {
      clauses.push('channel_id = ?');
      params.push(options.channelId);
    }
    if (options?.agentId) {
      clauses.push('agent_id = ?');
      params.push(options.agentId);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(Math.max(options?.limit ?? 100, 1), 300);
    params.push(limit);
    const rows = this.db
      .prepare(`SELECT * FROM approvals ${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params) as unknown as RawApprovalRow[];
    return rows.map((r) => this.mapApproval(r));
  }

  resolveApprovalRecord(
    id: string,
    patch: {
      status: Exclude<ApprovalStatus, 'pending'>;
      editedPayload?: Record<string, unknown> | null;
      decisionNote?: string | null;
    },
  ): ApprovalRecord | null {
    const now = nowIso();
    const info = this.db
      .prepare(
        `UPDATE approvals
         SET status = ?, edited_payload_json = ?, decision_note = ?, decided_at = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .run(
        patch.status,
        patch.editedPayload ? JSON.stringify(patch.editedPayload) : null,
        patch.decisionNote ?? null,
        now,
        id,
      );
    if (info.changes === 0) return this.getApproval(id);
    return this.getApproval(id);
  }

  // -------------------------------------------------------------------------
  // Standing Approval Grants (Scoped, Revocable Long-Term Approvals)
  // -------------------------------------------------------------------------

  private mapApprovalGrant(row: RawApprovalGrantRow): ApprovalGrantRecord {
    return {
      id: row.id,
      agentId: row.agent_id,
      toolName: row.tool_name,
      vaultHandle: row.vault_handle,
      domainScope: row.domain_scope,
      accountScope: row.account_scope,
      label: row.label,
      expiresAt: row.expires_at,
      useCount: row.use_count,
      lastUsedAt: row.last_used_at,
      revokedAt: row.revoked_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listApprovalGrants(options?: { agentId?: string; includeRevoked?: boolean }): ApprovalGrantRecord[] {
    const clauses: string[] = [];
    const params: Array<string> = [];
    if (options?.agentId) {
      clauses.push('agent_id = ?');
      params.push(options.agentId);
    }
    if (!options?.includeRevoked) {
      clauses.push('revoked_at IS NULL');
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM approval_grants ${where} ORDER BY created_at DESC`)
      .all(...params) as unknown as RawApprovalGrantRow[];
    return rows.map((r) => this.mapApprovalGrant(r));
  }

  getApprovalGrant(id: string): ApprovalGrantRecord | null {
    const row = this.db
      .prepare('SELECT * FROM approval_grants WHERE id = ?')
      .get(id) as unknown as RawApprovalGrantRow | undefined;
    return row ? this.mapApprovalGrant(row) : null;
  }

  createApprovalGrant(input: {
    agentId: string;
    toolName: string;
    vaultHandle?: string | null;
    domainScope?: string | null;
    accountScope?: string | null;
    label?: string;
    expiresAt?: string | null;
  }): ApprovalGrantRecord {
    const normHandle = input.vaultHandle
      ? input.vaultHandle.replace(/^vault:\/\//i, '').trim().toLowerCase() || null
      : null;
    const normDomain = input.domainScope ? normalizeHost(input.domainScope) || null : null;
    const normAccount = input.accountScope?.trim() || null;
    const label = input.label?.trim() || '';
    const now = nowIso();

    // Deduplicate active grant with identical scope by refreshing expiry/label
    const existing = this.db
      .prepare(
        `SELECT * FROM approval_grants
         WHERE agent_id = ?
           AND tool_name = ?
           AND COALESCE(vault_handle, '') = COALESCE(?, '')
           AND COALESCE(domain_scope, '') = COALESCE(?, '')
           AND COALESCE(account_scope, '') = COALESCE(?, '')
           AND revoked_at IS NULL
         LIMIT 1`,
      )
      .get(input.agentId, input.toolName, normHandle, normDomain, normAccount) as unknown as
      | RawApprovalGrantRow
      | undefined;

    if (existing) {
      this.db
        .prepare(
          `UPDATE approval_grants
           SET expires_at = ?, label = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(input.expiresAt ?? null, label || existing.label, now, existing.id);
      return this.getApprovalGrant(existing.id)!;
    }

    const id = genId('grant');
    this.db
      .prepare(
        `INSERT INTO approval_grants (
           id, agent_id, tool_name, vault_handle, domain_scope, account_scope,
           label, expires_at, use_count, last_used_at, revoked_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?)`,
      )
      .run(
        id,
        input.agentId,
        input.toolName,
        normHandle,
        normDomain,
        normAccount,
        label,
        input.expiresAt ?? null,
        now,
        now,
      );
    return this.getApprovalGrant(id)!;
  }

  findMatchingApprovalGrant(params: {
    agentId: string;
    toolName: string;
    vaultHandle?: string | null;
    hostname?: string | null;
    accountScope?: string | null;
    requireVaultHandle?: boolean;
    requireDomainScope?: boolean;
  }): ApprovalGrantRecord | null {
    const rows = this.db
      .prepare(
        `SELECT * FROM approval_grants
         WHERE agent_id = ? AND tool_name = ? AND revoked_at IS NULL
         ORDER BY created_at DESC`,
      )
      .all(params.agentId, params.toolName) as unknown as RawApprovalGrantRow[];

    const nowMs = Date.now();
    const normHandle = params.vaultHandle
      ? params.vaultHandle.replace(/^vault:\/\//i, '').trim().toLowerCase() || null
      : null;
    const normHostname = params.hostname ? normalizeHost(params.hostname) || '' : '';

    for (const row of rows) {
      if (row.expires_at) {
        const expMs = Date.parse(row.expires_at);
        if (!Number.isFinite(expMs) || expMs <= nowMs) continue;
      }

      if (params.requireVaultHandle) {
        if (!row.vault_handle || !normHandle || row.vault_handle !== normHandle) continue;
      } else if (row.vault_handle && row.vault_handle !== normHandle) {
        continue;
      }

      if (params.requireDomainScope) {
        if (!row.domain_scope || !normHostname) continue;
        if (!domainMatchesScope(normHostname, row.domain_scope)) continue;
      } else if (row.domain_scope) {
        if (!normHostname || !domainMatchesScope(normHostname, row.domain_scope)) continue;
      }

      if (row.account_scope && row.account_scope !== (params.accountScope ?? null)) {
        continue;
      }

      return this.mapApprovalGrant(row);
    }

    return null;
  }

  recordApprovalGrantUse(id: string): ApprovalGrantRecord | null {
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE approval_grants
         SET use_count = use_count + 1, last_used_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(now, now, id);
    return this.getApprovalGrant(id);
  }

  revokeApprovalGrant(id: string): ApprovalGrantRecord | null {
    const existing = this.getApprovalGrant(id);
    if (!existing) return null;
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE approval_grants
         SET revoked_at = ?, updated_at = ?
         WHERE id = ? AND revoked_at IS NULL`,
      )
      .run(now, now, id);
    return this.getApprovalGrant(id);
  }

  // -------------------------------------------------------------------------
  // MCP Servers & Agent Bindings
  // -------------------------------------------------------------------------

  private mapMcpServer(row: RawMcpServerRow): McpServerRecord {
    return {
      id: row.id,
      name: row.name,
      transport: row.transport as McpTransport,
      config: safeJsonParse<Record<string, unknown>>(row.config_json, {}),
      accountLabel: row.account_label,
      enabled: Boolean(row.enabled),
      status: row.status as McpConnectionStatus,
      lastError: row.last_error,
      discoveredTools: safeJsonParse<McpDiscoveredTool[]>(row.discovered_tools_json, []),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listMcpServers(): McpServerRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM mcp_servers ORDER BY created_at ASC')
      .all() as unknown as RawMcpServerRow[];
    return rows.map((r) => this.mapMcpServer(r));
  }

  getMcpServer(id: string): McpServerRecord | null {
    const row = this.db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(id) as unknown as RawMcpServerRow | undefined;
    return row ? this.mapMcpServer(row) : null;
  }

  createMcpServer(input: {
    id?: string;
    name: string;
    transport: McpTransport;
    config: Record<string, unknown>;
    accountLabel: string;
    enabled: boolean;
  }): McpServerRecord {
    const id = input.id ?? genId('mcp');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO mcp_servers (
           id, name, transport, config_json, account_label, enabled, status, discovered_tools_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'disconnected', '[]', ?, ?)`,
      )
      .run(id, input.name, input.transport, JSON.stringify(input.config), input.accountLabel, input.enabled ? 1 : 0, now, now);
    return this.getMcpServer(id)!;
  }

  updateMcpServer(
    id: string,
    patch: Partial<{
      name: string;
      transport: McpTransport;
      config: Record<string, unknown>;
      accountLabel: string;
      enabled: boolean;
    }>,
  ): McpServerRecord | null {
    const existing = this.getMcpServer(id);
    if (!existing) return null;
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE mcp_servers
         SET name = ?, transport = ?, config_json = ?, account_label = ?, enabled = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name ?? existing.name,
        patch.transport ?? existing.transport,
        JSON.stringify(patch.config ?? existing.config),
        patch.accountLabel ?? existing.accountLabel,
        patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        now,
        id,
      );
    return this.getMcpServer(id);
  }

  updateMcpServerStatus(
    id: string,
    status: McpConnectionStatus,
    lastError: string | null,
    discoveredTools?: McpDiscoveredTool[],
  ): McpServerRecord | null {
    const existing = this.getMcpServer(id);
    if (!existing) return null;
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE mcp_servers
         SET status = ?, last_error = ?, discovered_tools_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        status,
        lastError,
        JSON.stringify(discoveredTools ?? existing.discoveredTools),
        now,
        id,
      );
    return this.getMcpServer(id);
  }

  deleteMcpServer(id: string): boolean {
    const info = this.db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(id);
    return info.changes > 0;
  }

  private mapAgentMcpBinding(row: RawAgentMcpBindingRow): AgentMcpBindingRecord {
    return {
      id: row.id,
      agentId: row.agent_id,
      mcpServerId: row.mcp_server_id,
      accountScope: row.account_scope,
      allowedTools: safeJsonParse<string[]>(row.allowed_tools_json, []),
      requireApprovalOverrides: safeJsonParse<Record<string, boolean>>(row.require_approval_overrides_json, {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listAgentMcpBindings(agentId: string): AgentMcpBindingRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM agent_mcp_bindings WHERE agent_id = ? ORDER BY created_at ASC')
      .all(agentId) as unknown as RawAgentMcpBindingRow[];
    return rows.map((r) => this.mapAgentMcpBinding(r));
  }

  getAgentMcpBinding(agentId: string, mcpServerId: string): AgentMcpBindingRecord | null {
    const row = this.db
      .prepare('SELECT * FROM agent_mcp_bindings WHERE agent_id = ? AND mcp_server_id = ?')
      .get(agentId, mcpServerId) as unknown as RawAgentMcpBindingRow | undefined;
    return row ? this.mapAgentMcpBinding(row) : null;
  }

  upsertAgentMcpBinding(input: {
    agentId: string;
    mcpServerId: string;
    accountScope: string;
    allowedTools: string[];
    requireApprovalOverrides: Record<string, boolean>;
  }): AgentMcpBindingRecord {
    const existing = this.getAgentMcpBinding(input.agentId, input.mcpServerId);
    const now = nowIso();
    if (existing) {
      this.db
        .prepare(
          `UPDATE agent_mcp_bindings
           SET account_scope = ?, allowed_tools_json = ?, require_approval_overrides_json = ?, updated_at = ?
           WHERE agent_id = ? AND mcp_server_id = ?`,
        )
        .run(
          input.accountScope,
          JSON.stringify(input.allowedTools),
          JSON.stringify(input.requireApprovalOverrides),
          now,
          input.agentId,
          input.mcpServerId,
        );
    } else {
      const id = genId('bind');
      this.db
        .prepare(
          `INSERT INTO agent_mcp_bindings (
             id, agent_id, mcp_server_id, account_scope, allowed_tools_json, require_approval_overrides_json, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.agentId,
          input.mcpServerId,
          input.accountScope,
          JSON.stringify(input.allowedTools),
          JSON.stringify(input.requireApprovalOverrides),
          now,
          now,
        );
    }
    return this.getAgentMcpBinding(input.agentId, input.mcpServerId)!;
  }

  deleteAgentMcpBinding(agentId: string, mcpServerId: string): boolean {
    const info = this.db
      .prepare('DELETE FROM agent_mcp_bindings WHERE agent_id = ? AND mcp_server_id = ?')
      .run(agentId, mcpServerId);
    return info.changes > 0;
  }

  // -------------------------------------------------------------------------
  // Routines (Cron)
  // -------------------------------------------------------------------------

  private mapRoutine(row: RawRoutineRow): RoutineRecord {
    return {
      id: row.id,
      name: row.name,
      agentId: row.agent_id,
      channelId: row.channel_id,
      cronExpr: row.cron_expr,
      timezone: row.timezone,
      promptMd: row.prompt_md,
      quietExitEnabled: Boolean(row.quiet_exit_enabled),
      enabled: Boolean(row.enabled),
      lastRunAt: row.last_run_at,
      lastStatus: row.last_status,
      nextRunAt: row.next_run_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listRoutines(): RoutineRecord[] {
    const rows = this.db.prepare('SELECT * FROM routines ORDER BY created_at ASC').all() as unknown as RawRoutineRow[];
    return rows.map((r) => this.mapRoutine(r));
  }

  getRoutine(id: string): RoutineRecord | null {
    const row = this.db.prepare('SELECT * FROM routines WHERE id = ?').get(id) as unknown as RawRoutineRow | undefined;
    return row ? this.mapRoutine(row) : null;
  }

  countEnabledRoutines(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM routines WHERE enabled = 1').get() as unknown as { cnt: number };
    return Number(row.cnt);
  }

  createRoutine(input: {
    name: string;
    agentId: string;
    channelId: string;
    cronExpr: string;
    timezone: string;
    promptMd: string;
    quietExitEnabled: boolean;
    enabled: boolean;
    nextRunAt: string | null;
  }): RoutineRecord {
    const id = genId('rtn');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO routines (
           id, name, agent_id, channel_id, cron_expr, timezone, prompt_md,
           quiet_exit_enabled, enabled, next_run_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.agentId,
        input.channelId,
        input.cronExpr,
        input.timezone,
        input.promptMd,
        input.quietExitEnabled ? 1 : 0,
        input.enabled ? 1 : 0,
        input.nextRunAt,
        now,
        now,
      );
    return this.getRoutine(id)!;
  }

  updateRoutine(
    id: string,
    patch: Partial<{
      name: string;
      cronExpr: string;
      timezone: string;
      promptMd: string;
      quietExitEnabled: boolean;
      enabled: boolean;
      lastRunAt: string | null;
      lastStatus: string | null;
      nextRunAt: string | null;
    }>,
  ): RoutineRecord | null {
    const existing = this.getRoutine(id);
    if (!existing) return null;
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE routines
         SET name = ?, cron_expr = ?, timezone = ?, prompt_md = ?,
             quiet_exit_enabled = ?, enabled = ?, last_run_at = ?, last_status = ?, next_run_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name ?? existing.name,
        patch.cronExpr ?? existing.cronExpr,
        patch.timezone ?? existing.timezone,
        patch.promptMd ?? existing.promptMd,
        patch.quietExitEnabled !== undefined ? (patch.quietExitEnabled ? 1 : 0) : existing.quietExitEnabled ? 1 : 0,
        patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        patch.lastRunAt !== undefined ? patch.lastRunAt : existing.lastRunAt,
        patch.lastStatus !== undefined ? patch.lastStatus : existing.lastStatus,
        patch.nextRunAt !== undefined ? patch.nextRunAt : existing.nextRunAt,
        now,
        id,
      );
    return this.getRoutine(id);
  }

  deleteRoutine(id: string): boolean {
    const info = this.db.prepare('DELETE FROM routines WHERE id = ?').run(id);
    return info.changes > 0;
  }

  recordRoutineRun(input: {
    routineId: string;
    jobId?: string | null;
    status?: string;
    startedAt?: string;
    finishedAt?: string | null;
    durationMs?: number | null;
    error?: string | null;
    summary?: string | null;
  }): RoutineRunSummary {
    const id = genId('rrun');
    const startedAt = input.startedAt ?? nowIso();
    const durationMs =
      typeof input.durationMs === 'number' && Number.isFinite(input.durationMs)
        ? Math.max(0, Math.round(input.durationMs))
        : null;
    this.db
      .prepare(
        `INSERT INTO routine_runs (id, routine_id, job_id, status, started_at, finished_at, duration_ms, error, summary)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.routineId,
        input.jobId ?? null,
        input.status ?? 'started',
        startedAt,
        input.finishedAt ?? null,
        durationMs,
        input.error ?? null,
        input.summary ?? null,
      );
    return {
      id,
      routineId: input.routineId,
      jobId: input.jobId ?? null,
      status: input.status ?? 'started',
      startedAt,
      finishedAt: input.finishedAt ?? null,
      durationMs,
      error: input.error ?? null,
      summary: input.summary ?? null,
    };
  }

  listRoutineRuns(routineId: string, limit = 20): RoutineRunSummary[] {
    const safeLimit = Math.max(1, Math.min(200, Math.round(limit)));
    const rows = this.db
      .prepare(
        `SELECT * FROM routine_runs
         WHERE routine_id = ?
         ORDER BY started_at DESC
         LIMIT ?`,
      )
      .all(routineId, safeLimit) as unknown as Array<{
        id: string;
        routine_id: string;
        job_id: string | null;
        status: string;
        started_at: string;
        finished_at: string | null;
        duration_ms: number | null;
        error: string | null;
        summary: string | null;
      }>;
    return rows.map((r) => ({
      id: r.id,
      routineId: r.routine_id,
      jobId: r.job_id ?? null,
      status: r.status,
      startedAt: r.started_at,
      finishedAt: r.finished_at ?? null,
      durationMs: r.duration_ms !== null && r.duration_ms !== undefined ? Number(r.duration_ms) : null,
      error: r.error ?? null,
      summary: r.summary ?? null,
    }));
  }

  // -------------------------------------------------------------------------
  // Local Webhooks
  // -------------------------------------------------------------------------

  private mapWebhook(row: RawWebhookRow): WebhookRecord {
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      agentId: row.agent_id,
      channelId: row.channel_id,
      promptTemplate: row.prompt_template,
      quietExitEnabled: Boolean(row.quiet_exit_enabled),
      enabled: Boolean(row.enabled),
      lastTriggeredAt: row.last_triggered_at,
      triggerCount: row.trigger_count,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listWebhooks(): WebhookRecord[] {
    const rows = this.db.prepare('SELECT * FROM webhooks ORDER BY created_at ASC').all() as unknown as RawWebhookRow[];
    return rows.map((r) => this.mapWebhook(r));
  }

  getWebhook(id: string): WebhookRecord | null {
    const row = this.db.prepare('SELECT * FROM webhooks WHERE id = ?').get(id) as unknown as RawWebhookRow | undefined;
    return row ? this.mapWebhook(row) : null;
  }

  getWebhookBySlugWithHash(slug: string): (WebhookRecord & { secretHash: string }) | null {
    const row = this.db.prepare('SELECT * FROM webhooks WHERE slug = ?').get(slug) as unknown as RawWebhookRow | undefined;
    return row ? { ...this.mapWebhook(row), secretHash: row.secret_hash } : null;
  }

  createWebhook(input: {
    name: string;
    slug: string;
    agentId: string;
    channelId: string;
    secretHash: string;
    promptTemplate: string;
    quietExitEnabled: boolean;
    enabled: boolean;
  }): WebhookRecord {
    const id = genId('whk');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO webhooks (
           id, name, slug, agent_id, channel_id, secret_hash, prompt_template,
           quiet_exit_enabled, enabled, trigger_count, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.slug,
        input.agentId,
        input.channelId,
        input.secretHash,
        input.promptTemplate,
        input.quietExitEnabled ? 1 : 0,
        input.enabled ? 1 : 0,
        now,
        now,
      );
    return this.getWebhook(id)!;
  }

  updateWebhook(
    id: string,
    patch: Partial<{
      name: string;
      promptTemplate: string;
      quietExitEnabled: boolean;
      enabled: boolean;
      secretHash: string;
    }>,
  ): WebhookRecord | null {
    const existingRow = this.db.prepare('SELECT * FROM webhooks WHERE id = ?').get(id) as unknown as RawWebhookRow | undefined;
    if (!existingRow) return null;
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE webhooks
         SET name = ?, prompt_template = ?, quiet_exit_enabled = ?, enabled = ?, secret_hash = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name ?? existingRow.name,
        patch.promptTemplate ?? existingRow.prompt_template,
        patch.quietExitEnabled !== undefined ? (patch.quietExitEnabled ? 1 : 0) : existingRow.quiet_exit_enabled,
        patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existingRow.enabled,
        patch.secretHash ?? existingRow.secret_hash,
        now,
        id,
      );
    return this.getWebhook(id);
  }

  recordWebhookTrigger(id: string): void {
    const now = nowIso();
    this.db
      .prepare('UPDATE webhooks SET last_triggered_at = ?, trigger_count = trigger_count + 1, updated_at = ? WHERE id = ?')
      .run(now, now, id);
  }

  deleteWebhook(id: string): boolean {
    const info = this.db.prepare('DELETE FROM webhooks WHERE id = ?').run(id);
    return info.changes > 0;
  }

  recordWebhookLog(input: {
    webhookId: string;
    status?: 'accepted' | 'rejected' | 'error';
    httpStatus?: number;
    statusCode?: number;
    success?: boolean;
    summary?: string;
    payloadPreview?: string;
    runId?: string | null;
    jobId?: string | null;
    error?: string | null;
  }): WebhookLogEntry {
    const id = genId('whlog');
    const now = nowIso();
    const status: 'accepted' | 'rejected' | 'error' =
      input.status ??
      (input.success === false
        ? (input.statusCode && input.statusCode >= 400 && input.statusCode < 500 ? 'rejected' : 'error')
        : 'accepted');
    const statusCode =
      typeof input.httpStatus === 'number' && Number.isFinite(input.httpStatus)
        ? Math.max(100, Math.min(599, Math.round(input.httpStatus)))
        : typeof input.statusCode === 'number' && Number.isFinite(input.statusCode)
          ? Math.max(100, Math.min(599, Math.round(input.statusCode)))
          : status === 'accepted'
            ? 202
            : status === 'rejected'
              ? 401
              : 500;
    const success = input.success !== undefined ? input.success : status === 'accepted';
    const jobId = input.runId ?? input.jobId ?? null;
    const payloadPreview = input.payloadPreview ? input.payloadPreview.slice(0, 2000) : undefined;
    const error = input.error !== undefined ? (input.error ? input.error.slice(0, 1000) : null) : input.summary ? input.summary.slice(0, 1000) : null;
    this.db
      .prepare(
        `INSERT INTO webhook_logs (id, webhook_id, status, status_code, success, job_id, payload_preview, summary, error, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.webhookId,
        status,
        statusCode,
        success ? 1 : 0,
        jobId,
        payloadPreview ?? null,
        input.summary ?? null,
        error,
        now,
      );
    return {
      id,
      webhookId: input.webhookId,
      statusCode,
      success,
      jobId,
      payloadPreview,
      error,
      createdAt: now,
    };
  }

  listWebhookLogs(webhookId?: string, limit = 20): WebhookLogEntry[] {
    const safeLimit = Math.max(1, Math.min(200, Math.round(limit)));
    const rows = webhookId
      ? (this.db
          .prepare(
            `SELECT * FROM webhook_logs
             WHERE webhook_id = ?
             ORDER BY created_at DESC
             LIMIT ?`,
          )
          .all(webhookId, safeLimit) as unknown as Array<{
            id: string;
            webhook_id: string;
            status_code: number;
            success: number;
            job_id: string | null;
            payload_preview: string | null;
            error: string | null;
            created_at: string;
          }>)
      : (this.db
          .prepare(
            `SELECT * FROM webhook_logs
             ORDER BY created_at DESC
             LIMIT ?`,
          )
          .all(safeLimit) as unknown as Array<{
            id: string;
            webhook_id: string;
            status_code: number;
            success: number;
            job_id: string | null;
            payload_preview: string | null;
            error: string | null;
            created_at: string;
          }>);
    return rows.map((r) => ({
      id: r.id,
      webhookId: r.webhook_id,
      statusCode: Number(r.status_code),
      success: Boolean(r.success),
      jobId: r.job_id ?? null,
      payloadPreview: r.payload_preview ?? undefined,
      error: r.error ?? null,
      createdAt: r.created_at,
    }));
  }

  // -------------------------------------------------------------------------
  // Vault Handles (Non-secret metadata only; ciphertext lives in vault.enc)
  // -------------------------------------------------------------------------

  private mapVaultHandle(row: RawVaultHandleRow): VaultHandleRecord {
    const meta = safeJsonParse<Record<string, unknown>>(row.meta_json, {});
    return {
      id: row.id,
      handle: row.handle,
      label: row.label,
      kind: row.kind as VaultKind,
      domainScope: row.domain_scope,
      usernameHint: row.username_hint,
      allowedAgentIds: safeJsonParse<string[]>(row.allowed_agent_ids_json, []),
      hasPassword: Boolean(row.has_password),
      hasTotp: Boolean(row.has_totp),
      hasSecretValue: Boolean(row.has_secret_value),
      cardBrand: typeof meta.cardBrand === 'string' ? meta.cardBrand : null,
      cardLast4: typeof meta.cardLast4 === 'string' ? meta.cardLast4 : null,
      cardExp: typeof meta.cardExp === 'string' ? meta.cardExp : null,
      contactSummary: typeof meta.contactSummary === 'string' ? meta.contactSummary : null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listVaultHandles(): VaultHandleRecord[] {
    const rows = this.db.prepare('SELECT * FROM vault_handles ORDER BY handle ASC').all() as unknown as RawVaultHandleRow[];
    return rows.map((r) => this.mapVaultHandle(r));
  }

  upsertVaultHandle(record: VaultHandleRecord): VaultHandleRecord {
    const metaJson = JSON.stringify({
      cardBrand: record.cardBrand ?? null,
      cardLast4: record.cardLast4 ?? null,
      cardExp: record.cardExp ?? null,
      contactSummary: record.contactSummary ?? null,
    });
    this.db
      .prepare(
        `INSERT INTO vault_handles (
           id, handle, label, kind, domain_scope, username_hint,
           allowed_agent_ids_json, has_password, has_totp, has_secret_value, meta_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(handle) DO UPDATE SET
           label = excluded.label,
           kind = excluded.kind,
           domain_scope = excluded.domain_scope,
           username_hint = excluded.username_hint,
           allowed_agent_ids_json = excluded.allowed_agent_ids_json,
           has_password = excluded.has_password,
           has_totp = excluded.has_totp,
           has_secret_value = excluded.has_secret_value,
           meta_json = excluded.meta_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        record.id,
        record.handle,
        record.label,
        record.kind,
        record.domainScope,
        record.usernameHint,
        JSON.stringify(record.allowedAgentIds),
        record.hasPassword ? 1 : 0,
        record.hasTotp ? 1 : 0,
        record.hasSecretValue ? 1 : 0,
        metaJson,
        record.createdAt,
        record.updatedAt,
      );
    const row = this.db.prepare('SELECT * FROM vault_handles WHERE handle = ?').get(record.handle) as unknown as RawVaultHandleRow;
    return this.mapVaultHandle(row);
  }

  deleteVaultHandle(handle: string): boolean {
    const info = this.db.prepare('DELETE FROM vault_handles WHERE handle = ?').run(handle);
    return info.changes > 0;
  }

  // -------------------------------------------------------------------------
  // Browser Profiles
  // -------------------------------------------------------------------------

  private mapBrowserProfile(row: RawBrowserProfileRow): Omit<BrowserProfileRecord, 'mode' | 'currentUrl' | 'title' | 'takeoverRequested' | 'takeoverReason' | 'lastError'> {
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      agentId: row.agent_id,
      userDataDir: row.user_data_dir,
      headlessDefault: Boolean(row.headless_default),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listBrowserProfiles() {
    const rows = this.db.prepare('SELECT * FROM browser_profiles ORDER BY created_at ASC').all() as unknown as RawBrowserProfileRow[];
    return rows.map((r) => this.mapBrowserProfile(r));
  }

  getBrowserProfile(id: string) {
    const row = this.db.prepare('SELECT * FROM browser_profiles WHERE id = ?').get(id) as unknown as RawBrowserProfileRow | undefined;
    return row ? this.mapBrowserProfile(row) : null;
  }

  getBrowserProfileByAgent(agentId: string) {
    const row = this.db.prepare('SELECT * FROM browser_profiles WHERE agent_id = ?').get(agentId) as unknown as RawBrowserProfileRow | undefined;
    return row ? this.mapBrowserProfile(row) : null;
  }

  getBrowserProfileBySlug(slug: string) {
    const row = this.db
      .prepare('SELECT * FROM browser_profiles WHERE slug = ?')
      .get(slug) as unknown as RawBrowserProfileRow | undefined;
    return row ? this.mapBrowserProfile(row) : null;
  }

  createBrowserProfile(input: {
    id?: string;
    name: string;
    slug: string;
    agentId: string | null;
    userDataDir: string;
    headlessDefault: boolean;
  }) {
    const id = input.id ?? genId('brw');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO browser_profiles (id, name, slug, agent_id, user_data_dir, headless_default, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.name, input.slug, input.agentId, input.userDataDir, input.headlessDefault ? 1 : 0, now, now);
    return this.getBrowserProfile(id)!;
  }

  deleteBrowserProfile(id: string): boolean {
    const info = this.db.prepare('DELETE FROM browser_profiles WHERE id = ?').run(id);
    return info.changes > 0;
  }

  // -------------------------------------------------------------------------
  // Multi-Agent Room Channels (Phase 4)
  // -------------------------------------------------------------------------

  listChannelMemberIds(channelId: string): string[] {
    const rows = this.db
      .prepare('SELECT agent_id FROM channel_members WHERE channel_id = ?')
      .all(channelId) as unknown as Array<{ agent_id: string }>;
    return rows.map((r) => r.agent_id);
  }

  listChannelsWithMembers(): ChannelWithMembers[] {
    return this.listChannels().map((ch) => ({
      ...ch,
      memberAgentIds: this.listChannelMemberIds(ch.id),
    }));
  }

  getChannelWithMembers(id: string): ChannelWithMembers | null {
    const ch = this.getChannel(id);
    if (!ch) return null;
    return {
      ...ch,
      memberAgentIds: this.listChannelMemberIds(ch.id),
    };
  }

  createRoomChannel(input: {
    name: string;
    slug: string;
    coordinatorAgentId: string;
    memberAgentIds: string[];
    maxHandoffHops: number;
  }): ChannelWithMembers {
    const id = genId('room');
    const now = nowIso();
    const members = Array.from(new Set([input.coordinatorAgentId, ...input.memberAgentIds]));
    this.db
      .prepare(
        `INSERT INTO channels (id, slug, name, kind, agent_id, coordinator_agent_id, max_handoff_hops, created_at, updated_at)
         VALUES (?, ?, ?, 'room', NULL, ?, ?, ?, ?)`,
      )
      .run(id, input.slug, input.name, input.coordinatorAgentId, input.maxHandoffHops, now, now);

    const insMember = this.db.prepare('INSERT OR IGNORE INTO channel_members (channel_id, agent_id) VALUES (?, ?)');
    for (const agentId of members) {
      insMember.run(id, agentId);
    }
    return this.getChannelWithMembers(id)!;
  }

  updateRoomChannel(
    id: string,
    patch: {
      name?: string;
      coordinatorAgentId?: string;
      memberAgentIds?: string[];
      maxHandoffHops?: number;
    },
  ): ChannelWithMembers | null {
    const existing = this.getChannelWithMembers(id);
    if (!existing || existing.kind !== 'room') return null;
    const nextName = patch.name !== undefined ? patch.name : existing.name;
    const nextCoord = patch.coordinatorAgentId ?? existing.coordinatorAgentId ?? existing.memberAgentIds[0];
    const nextHops = patch.maxHandoffHops !== undefined ? patch.maxHandoffHops : existing.maxHandoffHops;
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE channels
         SET name = ?, coordinator_agent_id = ?, max_handoff_hops = ?, updated_at = ?
         WHERE id = ? AND kind = 'room'`,
      )
      .run(nextName, nextCoord, nextHops, now, id);
    if (patch.memberAgentIds !== undefined || patch.coordinatorAgentId !== undefined) {
      const members = Array.from(
        new Set([nextCoord, ...(patch.memberAgentIds ?? existing.memberAgentIds)].filter(Boolean)),
      );
      this.db.prepare('DELETE FROM channel_members WHERE channel_id = ?').run(id);
      const ins = this.db.prepare('INSERT OR IGNORE INTO channel_members (channel_id, agent_id) VALUES (?, ?)');
      for (const agentId of members) {
        ins.run(id, agentId);
      }
    }
    return this.getChannelWithMembers(id);
  }

  clearChannelMessages(id: string): { cleared: boolean; deletedCount: number } {
    const ch = this.getChannel(id);
    if (!ch || ch.kind !== 'room') return { cleared: false, deletedCount: 0 };
    const info = this.db.prepare('DELETE FROM messages WHERE channel_id = ?').run(id);
    return { cleared: true, deletedCount: Number(info.changes ?? 0) };
  }

  deleteChannel(id: string): boolean {
    const info = this.db.prepare("DELETE FROM channels WHERE id = ? AND kind = 'room'").run(id);
    return info.changes > 0;
  }

  // -------------------------------------------------------------------------
  // Teach a Task Recordings
  // -------------------------------------------------------------------------

  private mapTeachRecording(row: RawTeachRecordingRow): TeachRecordingRecord {
    return {
      id: row.id,
      agentId: row.agent_id,
      profileId: row.profile_id,
      name: row.name,
      target: row.target === 'desktop_vm' ? 'desktop_vm' : 'browser',
      status: row.status as TeachRecordingStatus,
      steps: safeJsonParse<RecordedStep[]>(row.steps_json, []),
      draftSkillMd: row.draft_skill_md,
      savedSkillFilename: row.saved_skill_filename,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listTeachRecordings(): TeachRecordingRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM teach_recordings ORDER BY created_at DESC')
      .all() as unknown as RawTeachRecordingRow[];
    return rows.map((r) => this.mapTeachRecording(r));
  }

  getTeachRecording(id: string): TeachRecordingRecord | null {
    const row = this.db
      .prepare('SELECT * FROM teach_recordings WHERE id = ?')
      .get(id) as unknown as RawTeachRecordingRow | undefined;
    return row ? this.mapTeachRecording(row) : null;
  }

  createTeachRecording(input: {
    agentId: string;
    profileId: string;
    name: string;
    target?: TeachTarget;
  }): TeachRecordingRecord {
    const id = genId('tch');
    const now = nowIso();
    const target: TeachTarget = input.target === 'desktop_vm' ? 'desktop_vm' : 'browser';
    this.db
      .prepare(
        `INSERT INTO teach_recordings (id, agent_id, profile_id, name, target, status, steps_json, draft_skill_md, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'recording', '[]', '', ?, ?)`,
      )
      .run(id, input.agentId, input.profileId, input.name, target, now, now);
    return this.getTeachRecording(id)!;
  }

  updateTeachRecording(
    id: string,
    patch: Partial<{
      name: string;
      status: TeachRecordingStatus;
      steps: RecordedStep[];
      draftSkillMd: string;
      savedSkillFilename: string | null;
    }>,
  ): TeachRecordingRecord | null {
    const existing = this.getTeachRecording(id);
    if (!existing) return null;
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE teach_recordings
         SET name = ?, status = ?, steps_json = ?, draft_skill_md = ?, saved_skill_filename = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name ?? existing.name,
        patch.status ?? existing.status,
        JSON.stringify(patch.steps ?? existing.steps),
        patch.draftSkillMd ?? existing.draftSkillMd,
        patch.savedSkillFilename !== undefined ? patch.savedSkillFilename : existing.savedSkillFilename,
        now,
        id,
      );
    return this.getTeachRecording(id);
  }

  deleteTeachRecording(id: string): boolean {
    const info = this.db.prepare('DELETE FROM teach_recordings WHERE id = ?').run(id);
    return info.changes > 0;
  }

  // -------------------------------------------------------------------------
  // Shared Structured Tables
  // -------------------------------------------------------------------------

  private mapSharedTable(row: RawSharedTableRow): SharedTableRecord {
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      description: row.description,
      columns: safeJsonParse<TableColumnDef[]>(row.columns_json, []),
      rowCount: Number(row.row_count ?? 0),
      isScratch: Boolean(row.is_scratch ?? 0),
      expiresAt: row.expires_at ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listSharedTables(): SharedTableRecord[] {
    const rows = this.db
      .prepare(
        `SELECT t.*, (SELECT COUNT(*) FROM shared_rows r WHERE r.table_id = t.id) AS row_count
         FROM shared_tables t
         ORDER BY t.created_at ASC`,
      )
      .all() as unknown as RawSharedTableRow[];
    return rows.map((r) => this.mapSharedTable(r));
  }

  getSharedTable(idOrSlug: string): SharedTableRecord | null {
    const row = this.db
      .prepare(
        `SELECT t.*, (SELECT COUNT(*) FROM shared_rows r WHERE r.table_id = t.id) AS row_count
         FROM shared_tables t
         WHERE t.id = ? OR t.slug = ?`,
      )
      .get(idOrSlug, idOrSlug) as unknown as RawSharedTableRow | undefined;
    return row ? this.mapSharedTable(row) : null;
  }

  createSharedTable(input: {
    name: string;
    slug: string;
    description: string;
    columns: TableColumnDef[];
    isScratch?: boolean;
    expiresAt?: string | null;
  }): SharedTableRecord {
    const id = genId('tbl');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO shared_tables (id, name, slug, description, columns_json, is_scratch, expires_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.slug,
        input.description,
        JSON.stringify(input.columns),
        input.isScratch ? 1 : 0,
        input.expiresAt ?? null,
        now,
        now,
      );
    return this.getSharedTable(id)!;
  }

  updateSharedTableWithReport(
    idOrSlug: string,
    patch: {
      name?: string;
      description?: string;
      columns?: TableColumnDef[];
      isScratch?: boolean;
      expiresAt?: string | null;
      pruneDroppedColumns?: boolean;
    },
  ): {
    table: SharedTableRecord;
    migrationReport?: ReturnType<CommandCenterStore['reconcileSharedTableRowsAfterSchemaUpdate']>;
  } | null {
    const existing = this.getSharedTable(idOrSlug);
    if (!existing) return null;
    const nextName = patch.name !== undefined ? patch.name : existing.name;
    const nextDescription = patch.description !== undefined ? patch.description : existing.description;
    const nextColumns = patch.columns !== undefined ? patch.columns : existing.columns;
    const nextIsScratch = patch.isScratch !== undefined ? patch.isScratch : Boolean(existing.isScratch);
    const nextExpiresAt = patch.expiresAt !== undefined ? patch.expiresAt : (existing.expiresAt ?? null);
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE shared_tables
         SET name = ?, description = ?, columns_json = ?, is_scratch = ?, expires_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        nextName,
        nextDescription,
        JSON.stringify(nextColumns),
        nextIsScratch ? 1 : 0,
        nextExpiresAt,
        now,
        existing.id,
      );
    let migrationReport:
      | ReturnType<CommandCenterStore['reconcileSharedTableRowsAfterSchemaUpdate']>
      | undefined;
    if (patch.columns !== undefined) {
      migrationReport = this.reconcileSharedTableRowsAfterSchemaUpdate(
        existing.id,
        nextColumns,
        patch.pruneDroppedColumns !== false,
      );
    }
    const table = this.getSharedTable(existing.id);
    if (!table) return null;
    return { table, ...(migrationReport ? { migrationReport } : {}) };
  }

  updateSharedTable(
    idOrSlug: string,
    patch: {
      name?: string;
      description?: string;
      columns?: TableColumnDef[];
      isScratch?: boolean;
      expiresAt?: string | null;
      pruneDroppedColumns?: boolean;
    },
  ): SharedTableRecord | null {
    return this.updateSharedTableWithReport(idOrSlug, patch)?.table ?? null;
  }

  sweepSharedTables(input: SweepTablesInput): SweepTablesResult {
    const dryRun = Boolean(input.dryRun);
    const selectedSet = new Set((input.tableIds ?? []).map((s) => s.trim()).filter(Boolean));
    const hasExplicitFilters =
      selectedSet.size > 0 ||
      input.deleteScratch !== undefined ||
      input.deleteExpired !== undefined ||
      input.deleteEmpty !== undefined;
    const deleteScratch = hasExplicitFilters ? Boolean(input.deleteScratch) : true;
    const deleteExpired = hasExplicitFilters ? Boolean(input.deleteExpired) : true;
    const deleteEmpty = Boolean(input.deleteEmpty);
    const nowMs = Date.now();
    const cutoffMs =
      typeof input.olderThanHours === 'number' && Number.isFinite(input.olderThanHours)
        ? nowMs - input.olderThanHours * 3_600_000
        : null;

    const allTables = this.listSharedTables();
    const deletedTables: SweepTablesResult['deletedTables'] = [];

    for (const table of allTables) {
      let reason: 'scratch' | 'expired' | 'empty' | 'selected' | null = null;

      if (selectedSet.has(table.id) || selectedSet.has(table.slug)) {
        reason = 'selected';
      } else {
        const expMs = table.expiresAt ? Date.parse(table.expiresAt) : Number.NaN;
        const isExpired = Number.isFinite(expMs) && expMs <= nowMs;
        const ageRefMs = Date.parse(table.updatedAt || table.createdAt);
        const meetsAgeGate = cutoffMs === null || (Number.isFinite(ageRefMs) && ageRefMs <= cutoffMs);

        if (deleteExpired && isExpired) {
          reason = 'expired';
        } else if (deleteScratch && table.isScratch && meetsAgeGate) {
          reason = 'scratch';
        } else if (deleteEmpty && table.rowCount === 0 && meetsAgeGate) {
          reason = 'empty';
        }
      }

      if (reason) {
        deletedTables.push({
          id: table.id,
          name: table.name,
          slug: table.slug,
          reason,
          rowCount: table.rowCount,
        });
      }
    }

    if (!dryRun && deletedTables.length > 0) {
      const delStmt = this.db.prepare('DELETE FROM shared_tables WHERE id = ?');
      this.db.exec('BEGIN;');
      try {
        for (const t of deletedTables) {
          delStmt.run(t.id);
        }
        this.db.exec('COMMIT;');
      } catch (err) {
        this.db.exec('ROLLBACK;');
        throw err;
      }
    }

    return {
      dryRun,
      deletedCount: deletedTables.length,
      deletedTables,
      keptCount: Math.max(0, allTables.length - deletedTables.length),
    };
  }

  reconcileSharedTableRowsAfterSchemaUpdate(
    tableId: string,
    columns: TableColumnDef[],
    pruneDroppedColumns = true,
  ): {
    totalRows: number;
    prunedRows: number;
    droppedColumns: string[];
    nonConformingRowCount: number;
    nonConformingRows: Array<{ rowId: string; error: string }>;
    warning?: string;
  } {
    const allowedKeys = new Set(columns.map((c) => c.key));
    const rows = this.db
      .prepare('SELECT id, data_json FROM shared_rows WHERE table_id = ?')
      .all(tableId) as unknown as Array<{ id: string; data_json: string }>;

    const droppedSet = new Set<string>();
    const nonConformingRows: Array<{ rowId: string; error: string }> = [];
    let prunedRows = 0;
    const now = nowIso();

    for (const r of rows) {
      const parsed = safeJsonParse<Record<string, unknown>>(r.data_json, {});
      let changed = false;
      const nextData: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (allowedKeys.has(k)) {
          nextData[k] = v;
        } else {
          droppedSet.add(k);
          if (pruneDroppedColumns) {
            changed = true;
          } else {
            nextData[k] = v;
          }
        }
      }
      if (changed) {
        prunedRows += 1;
        this.db
          .prepare('UPDATE shared_rows SET data_json = ?, updated_at = ? WHERE id = ?')
          .run(JSON.stringify(nextData), now, r.id);
      }
      try {
        validateSharedRowData(columns, nextData);
      } catch (err) {
        nonConformingRows.push({
          rowId: r.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const droppedColumns = Array.from(droppedSet);
    const warnings: string[] = [];
    if (droppedColumns.length > 0) {
      warnings.push(
        pruneDroppedColumns
          ? `Pruned dropped column(s) [${droppedColumns.join(', ')}] from ${prunedRows} existing row(s).`
          : `Dropped column(s) [${droppedColumns.join(', ')}] are still present on existing rows.`,
      );
    }
    if (nonConformingRows.length > 0) {
      warnings.push(
        `${nonConformingRows.length} existing row(s) violate the updated schema and should be updated or deleted.`,
      );
    }
    return {
      totalRows: rows.length,
      prunedRows,
      droppedColumns,
      nonConformingRowCount: nonConformingRows.length,
      nonConformingRows: nonConformingRows.slice(0, 20),
      ...(warnings.length > 0 ? { warning: warnings.join(' ') } : {}),
    };
  }

  deleteSharedTable(id: string): boolean {
    const info = this.db.prepare('DELETE FROM shared_tables WHERE id = ?').run(id);
    return info.changes > 0;
  }

  private mapSharedRow(row: RawSharedRowRecord): SharedRowRecord {
    return {
      id: row.id,
      tableId: row.table_id,
      data: safeJsonParse<Record<string, unknown>>(row.data_json, {}),
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listSharedRows(tableId: string, limit = 200): SharedRowRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM shared_rows WHERE table_id = ? ORDER BY updated_at DESC LIMIT ?')
      .all(tableId, limit) as unknown as RawSharedRowRecord[];
    return rows.map((r) => this.mapSharedRow(r));
  }

  upsertSharedRow(input: {
    tableId: string;
    rowId?: string;
    data: Record<string, unknown>;
    createdBy: string;
  }): SharedRowRecord {
    const tbl = this.db
      .prepare('SELECT slug, columns_json FROM shared_tables WHERE id = ?')
      .get(input.tableId) as unknown as { slug: string; columns_json: string } | undefined;
    if (!tbl) {
      const err = new Error(`Shared table not found: ${input.tableId}`) as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }
    const columns = safeJsonParse<TableColumnDef[]>(tbl.columns_json, []);
    const allowedKeys = new Set(columns.map((c) => c.key));
    const validatedData = validateSharedRowData(columns, input.data);

    const now = nowIso();
    if (input.rowId) {
      const existing = this.db
        .prepare('SELECT * FROM shared_rows WHERE id = ? AND table_id = ?')
        .get(input.rowId, input.tableId) as unknown as RawSharedRowRecord | undefined;
      if (existing) {
        const prevClean: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(safeJsonParse<Record<string, unknown>>(existing.data_json, {}))) {
          if (allowedKeys.has(k)) prevClean[k] = v;
        }
        const merged = { ...prevClean, ...validatedData };
        this.db
          .prepare('UPDATE shared_rows SET data_json = ?, updated_at = ? WHERE id = ?')
          .run(JSON.stringify(merged), now, input.rowId);
        const row = this.db.prepare('SELECT * FROM shared_rows WHERE id = ?').get(input.rowId) as unknown as RawSharedRowRecord;
        return this.mapSharedRow(row);
      }
      // Prevent raw SQLite UNIQUE constraint crash when rowId belongs to a different table
      const otherRow = this.db
        .prepare('SELECT table_id FROM shared_rows WHERE id = ?')
        .get(input.rowId) as unknown as { table_id: string } | undefined;
      if (otherRow && otherRow.table_id !== input.tableId) {
        const err = new Error(
          `Row "${input.rowId}" belongs to another table and cannot be upserted into "${tbl.slug}".`,
        ) as Error & { statusCode?: number };
        err.statusCode = 409;
        throw err;
      }
    }
    const id = input.rowId ?? genId('row');
    this.db
      .prepare(
        `INSERT INTO shared_rows (id, table_id, data_json, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.tableId, JSON.stringify(validatedData), input.createdBy, now, now);
    const row = this.db.prepare('SELECT * FROM shared_rows WHERE id = ?').get(id) as unknown as RawSharedRowRecord;
    return this.mapSharedRow(row);
  }

  getSharedRow(tableId: string, rowId: string): SharedRowRecord | null {
    const row = this.db
      .prepare('SELECT * FROM shared_rows WHERE id = ? AND table_id = ?')
      .get(rowId, tableId) as unknown as RawSharedRowRecord | undefined;
    return row ? this.mapSharedRow(row) : null;
  }

  deleteSharedRow(tableId: string, rowId: string): boolean {
    const info = this.db
      .prepare('DELETE FROM shared_rows WHERE id = ? AND table_id = ?')
      .run(rowId, tableId);
    return info.changes > 0;
  }

  // -------------------------------------------------------------------------
  // Agent-Maintained Dashboards
  // -------------------------------------------------------------------------

  private mapDashboard(row: RawDashboardRow): DashboardRecord {
    const rawWidgets = safeJsonParse<unknown[]>(row.widgets_json, []);
    const widgets: DashboardWidget[] = [];
    for (const w of Array.isArray(rawWidgets) ? rawWidgets : []) {
      const parsed = DashboardWidgetSchema.safeParse(w);
      if (parsed.success) widgets.push(parsed.data);
    }
    return {
      id: row.id,
      slug: row.slug,
      title: row.title,
      description: row.description,
      ownerAgentId: row.owner_agent_id,
      widgets,
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private normalizeWidget(
    input: DashboardWidgetInput,
    updatedBy: string,
    existing?: DashboardWidget,
  ): DashboardWidget {
    const parsed = DashboardWidgetInputSchema.parse(input);
    const id = parsed.id ?? existing?.id ?? `w-${crypto.randomBytes(4).toString('hex')}`;
    const span = parsed.span ?? existing?.span ?? (parsed.type === 'kpi' ? 3 : 6);
    return {
      ...parsed,
      id,
      span,
      updatedBy,
      updatedAt: nowIso(),
    } as DashboardWidget;
  }

  listDashboards(): DashboardRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM dashboards ORDER BY updated_at DESC, title ASC')
      .all() as unknown as RawDashboardRow[];
    return rows.map((r) => this.mapDashboard(r));
  }

  getDashboard(idOrSlug: string): DashboardRecord | null {
    const row = this.db
      .prepare('SELECT * FROM dashboards WHERE id = ? OR slug = ?')
      .get(idOrSlug, idOrSlug) as unknown as RawDashboardRow | undefined;
    return row ? this.mapDashboard(row) : null;
  }

  createDashboard(input: {
    id?: string;
    slug: string;
    title: string;
    description?: string;
    ownerAgentId?: string | null;
    widgets?: DashboardWidgetInput[];
    createdBy?: string;
  }): DashboardRecord {
    const id = input.id ?? genId('dash');
    const now = nowIso();
    const createdBy = input.createdBy ?? 'user';
    const widgets = (input.widgets ?? []).map((w) => this.normalizeWidget(w, createdBy));
    this.db
      .prepare(
        `INSERT INTO dashboards (id, slug, title, description, owner_agent_id, widgets_json, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.slug,
        input.title,
        input.description ?? '',
        input.ownerAgentId ?? null,
        JSON.stringify(widgets),
        createdBy,
        now,
        now,
      );
    return this.getDashboard(id)!;
  }

  updateDashboard(
    idOrSlug: string,
    patch: {
      title?: string;
      description?: string;
      ownerAgentId?: string | null;
      widgets?: DashboardWidget[];
    },
  ): DashboardRecord | null {
    const existing = this.getDashboard(idOrSlug);
    if (!existing) return null;
    const now = nowIso();
    const widgets = patch.widgets !== undefined
      ? patch.widgets.map((w) => DashboardWidgetSchema.parse(w))
      : existing.widgets;
    this.db
      .prepare(
        `UPDATE dashboards
         SET title = ?, description = ?, owner_agent_id = ?, widgets_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.title ?? existing.title,
        patch.description ?? existing.description,
        patch.ownerAgentId !== undefined ? patch.ownerAgentId : existing.ownerAgentId,
        JSON.stringify(widgets),
        now,
        existing.id,
      );
    return this.getDashboard(existing.id);
  }

  upsertDashboardWidget(
    idOrSlug: string,
    widgetInput: DashboardWidgetInput,
    updatedBy: string,
  ): { dashboard: DashboardRecord; widget: DashboardWidget } | null {
    const existing = this.getDashboard(idOrSlug);
    if (!existing) return null;

    const titleLower = widgetInput.title.trim().toLowerCase();
    const matchIdx = existing.widgets.findIndex((w) =>
      widgetInput.id ? w.id === widgetInput.id : w.title.trim().toLowerCase() === titleLower,
    );

    const prev = matchIdx >= 0 ? existing.widgets[matchIdx] : undefined;
    const normalized = this.normalizeWidget(widgetInput, updatedBy, prev);
    const nextWidgets = [...existing.widgets];
    if (matchIdx >= 0) {
      nextWidgets[matchIdx] = normalized;
    } else {
      nextWidgets.push(normalized);
    }

    const updated = this.updateDashboard(existing.id, { widgets: nextWidgets })!;
    return { dashboard: updated, widget: normalized };
  }

  deleteDashboardWidget(
    idOrSlug: string,
    widgetId: string,
  ): { dashboard: DashboardRecord; deleted: boolean } | null {
    const existing = this.getDashboard(idOrSlug);
    if (!existing) return null;
    const nextWidgets = existing.widgets.filter((w) => w.id !== widgetId);
    if (nextWidgets.length === existing.widgets.length) {
      return { dashboard: existing, deleted: false };
    }
    const updated = this.updateDashboard(existing.id, { widgets: nextWidgets });
    return updated ? { dashboard: updated, deleted: true } : null;
  }

  deleteDashboard(idOrSlug: string): boolean {
    const existing = this.getDashboard(idOrSlug);
    if (!existing) return false;
    const info = this.db.prepare('DELETE FROM dashboards WHERE id = ?').run(existing.id);
    return info.changes > 0;
  }

  resolveDashboardTables(
    dashboard: DashboardRecord,
  ): Record<string, { table: SharedTableRecord; rows: SharedRowRecord[] }> {
    const resolved: Record<string, { table: SharedTableRecord; rows: SharedRowRecord[] }> = {};
    for (const widget of dashboard.widgets) {
      if (
        (widget.type === 'bar_chart' || widget.type === 'line_chart' || widget.type === 'table') &&
        widget.tableSlug &&
        !resolved[widget.tableSlug]
      ) {
        const table = this.getSharedTable(widget.tableSlug);
        if (table) {
          resolved[widget.tableSlug] = {
            table,
            rows: this.listSharedRows(table.id, 200),
          };
        }
      }
    }
    return resolved;
  }

  // -------------------------------------------------------------------------
  // Token Usage Ledger & Subscription Summaries
  // -------------------------------------------------------------------------

  recordTokenUsage(entry: {
    jobId?: string | null;
    agentId: string;
    channelId?: string | null;
    providerId?: string | null;
    providerKind?: ProviderKind | string | null;
    modelId?: string | null;
    inputTokens: number;
    uncachedInputTokens?: number;
    outputTokens: number;
    cachedTokens?: number;
    cacheCreationTokens?: number;
    reasoningTokens?: number;
    cachedIncludedInInput?: boolean;
    reasoningIncludedInOutput?: boolean;
    usageSource: 'provider' | 'estimated';
    createdAt?: string;
  }): void {
    const rawInput = Math.max(0, Math.round(entry.inputTokens));
    const rawOutput = Math.max(0, Math.round(entry.outputTokens));
    const rawCached = Math.max(0, Math.round(entry.cachedTokens ?? 0));
    const rawCacheCreate = Math.max(0, Math.round(entry.cacheCreationTokens ?? 0));
    const reasoningTokens = Math.max(0, Math.round(entry.reasoningTokens ?? 0));
    const outputTokens =
      entry.reasoningIncludedInOutput === false ? rawOutput + reasoningTokens : Math.max(rawOutput, reasoningTokens);

    let uncachedInput: number;
    let cachedTokens: number;
    let totalInput: number;
    if (entry.uncachedInputTokens !== undefined && Number.isFinite(entry.uncachedInputTokens)) {
      uncachedInput = Math.max(0, Math.round(entry.uncachedInputTokens));
      cachedTokens = rawCached;
      totalInput = uncachedInput + cachedTokens;
    } else if (entry.cachedIncludedInInput === false) {
      uncachedInput = rawInput;
      cachedTokens = rawCached;
      totalInput = uncachedInput + cachedTokens;
    } else {
      totalInput = Math.max(rawInput, rawCached);
      cachedTokens = Math.min(totalInput, rawCached);
      uncachedInput = Math.max(0, totalInput - cachedTokens);
    }

    if (totalInput === 0 && outputTokens === 0 && reasoningTokens === 0) return;

    const billingMode = classifyBillingMode(entry.providerKind);
    const estimatedCostUsd = computeEstimatedCostUsd({
      modelId: entry.modelId,
      billingMode,
      inputTokens: totalInput,
      uncachedInputTokens: uncachedInput,
      outputTokens,
      cachedTokens,
      cacheCreationTokens: rawCacheCreate,
      reasoningTokens,
      reasoningIncludedInOutput: true,
    });

    this.db
      .prepare(
        `INSERT INTO token_usage_ledger
          (id, job_id, agent_id, channel_id, provider_id, provider_kind, model_id, billing_mode,
           input_tokens, uncached_input_tokens, output_tokens, cached_tokens, reasoning_tokens,
           estimated_cost_usd, usage_source, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        genId('tok'),
        entry.jobId ?? null,
        entry.agentId,
        entry.channelId ?? null,
        entry.providerId ?? null,
        entry.providerKind ?? null,
        entry.modelId ?? null,
        billingMode,
        totalInput,
        uncachedInput,
        outputTokens,
        cachedTokens,
        reasoningTokens,
        estimatedCostUsd,
        entry.usageSource,
        entry.createdAt ?? nowIso(),
      );
  }

  getTokenAnalytics(options?: {
    range?: '24h' | '7d' | '30d' | 'all';
    billing?: 'all' | BillingMode;
  }): TokenAnalyticsSummary {
    const range = options?.range ?? '30d';
    const billingFilter = options?.billing ?? 'all';

    const nowMs = Date.now();
    const cutoffMs =
      range === '24h'
        ? nowMs - 24 * 60 * 60 * 1000
        : range === '7d'
          ? nowMs - 7 * 24 * 60 * 60 * 1000
          : range === '30d'
            ? nowMs - 30 * 24 * 60 * 60 * 1000
            : 0;
    const cutoffIso = cutoffMs > 0 ? new Date(cutoffMs).toISOString() : null;

    const where: string[] = [];
    const params: (string | number)[] = [];
    if (cutoffIso) {
      where.push('l.created_at >= ?');
      params.push(cutoffIso);
    }
    if (billingFilter !== 'all') {
      where.push('l.billing_mode = ?');
      params.push(billingFilter);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

    const rows = this.db
      .prepare(
        `SELECT l.agent_id, a.name AS agent_name, l.provider_id, p.name AS provider_name,
                l.provider_kind, l.model_id, l.billing_mode, l.input_tokens, l.output_tokens,
                l.cached_tokens, l.reasoning_tokens, l.estimated_cost_usd, l.usage_source, l.created_at
         FROM token_usage_ledger l
         LEFT JOIN agents a ON a.id = l.agent_id
         LEFT JOIN providers p ON p.id = l.provider_id
         ${whereSql}
         ORDER BY l.created_at ASC`,
      )
      .all(...params) as unknown as Array<{
      agent_id: string;
      agent_name: string | null;
      provider_id: string | null;
      provider_name: string | null;
      provider_kind: string | null;
      model_id: string | null;
      billing_mode: BillingMode;
      input_tokens: number;
      output_tokens: number;
      cached_tokens: number;
      reasoning_tokens: number;
      estimated_cost_usd: number;
      usage_source: string;
      created_at: string;
    }>;

    const totals = {
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
      requestCount: 0,
      providerReportedCount: 0,
      estimatedCount: 0,
    };

    const byAgentMap = new Map<string, TokenAnalyticsBreakdownRow>();
    const byProviderMap = new Map<string, TokenAnalyticsBreakdownRow>();
    const byModelMap = new Map<string, TokenAnalyticsBreakdownRow>();
    const dailyMap = new Map<string, TokenAnalyticsDailyPoint>();

    const addRow = (
      map: Map<string, TokenAnalyticsBreakdownRow>,
      key: string,
      label: string,
      sublabel: string | undefined,
      billingMode: BillingMode,
      r: (typeof rows)[number],
    ) => {
      let cur = map.get(key);
      if (!cur) {
        cur = {
          key,
          label,
          sublabel,
          billingMode,
          inputTokens: 0,
          outputTokens: 0,
          cachedTokens: 0,
          reasoningTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
          requestCount: 0,
          providerReportedCount: 0,
          estimatedCount: 0,
        };
        map.set(key, cur);
      }
      const inp = Number(r.input_tokens) || 0;
      const out = Number(r.output_tokens) || 0;
      const cac = Number(r.cached_tokens) || 0;
      const reas = Number(r.reasoning_tokens) || 0;
      const usd = Number(r.estimated_cost_usd) || 0;
      cur.inputTokens += inp;
      cur.outputTokens += out;
      cur.cachedTokens += cac;
      cur.reasoningTokens = (cur.reasoningTokens ?? 0) + reas;
      // Canonical invariant: output_tokens already includes reasoning_tokens (subset breakdown only)
      cur.totalTokens += inp + out;
      cur.estimatedCostUsd += usd;
      cur.requestCount += 1;
      if (r.usage_source === 'provider') cur.providerReportedCount += 1;
      else cur.estimatedCount += 1;
    };

    for (const r of rows) {
      const inp = Number(r.input_tokens) || 0;
      const out = Number(r.output_tokens) || 0;
      const cac = Number(r.cached_tokens) || 0;
      const reas = Number(r.reasoning_tokens) || 0;
      const usd = Number(r.estimated_cost_usd) || 0;
      const mode: BillingMode = r.billing_mode || 'unknown';

      totals.inputTokens += inp;
      totals.outputTokens += out;
      totals.cachedTokens += cac;
      totals.reasoningTokens += reas;
      totals.totalTokens += inp + out;
      totals.estimatedCostUsd += usd;
      totals.requestCount += 1;
      if (r.usage_source === 'provider') totals.providerReportedCount += 1;
      else totals.estimatedCount += 1;

      addRow(byAgentMap, r.agent_id, r.agent_name ?? r.agent_id, r.provider_name ?? r.model_id ?? undefined, mode, r);
      const pKey = r.provider_id ?? 'unknown-provider';
      addRow(byProviderMap, pKey, r.provider_name ?? pKey, r.provider_kind ?? undefined, mode, r);
      const mKey = `${r.model_id ?? 'unknown-model'}::${mode}`;
      addRow(byModelMap, mKey, r.model_id ?? 'unknown-model', r.provider_name ?? undefined, mode, r);

      const dateKey = r.created_at.slice(0, 10);
      let day = dailyMap.get(dateKey);
      if (!day) {
        day = {
          date: dateKey,
          subscriptionTokens: 0,
          apiTokens: 0,
          localTokens: 0,
          estimatedCostUsd: 0,
          requestCount: 0,
        };
        dailyMap.set(dateKey, day);
      }
      if (mode === 'subscription') day.subscriptionTokens += inp + out;
      else if (mode === 'api') day.apiTokens += inp + out;
      else day.localTokens += inp + out;
      day.estimatedCostUsd += usd;
      day.requestCount += 1;
    }

    const roundUsd = (n: number) => Math.round(n * 10000) / 10000;
    totals.estimatedCostUsd = roundUsd(totals.estimatedCostUsd);

    const finalizeRows = (map: Map<string, TokenAnalyticsBreakdownRow>) =>
      Array.from(map.values())
        .map((row) => ({ ...row, estimatedCostUsd: roundUsd(row.estimatedCostUsd) }))
        .sort((a, b) => b.totalTokens - a.totalTokens);

    return {
      range,
      billingFilter,
      totals,
      byAgent: finalizeRows(byAgentMap),
      byProvider: finalizeRows(byProviderMap),
      byModel: finalizeRows(byModelMap),
      dailySeries: Array.from(dailyMap.values())
        .map((d) => ({ ...d, estimatedCostUsd: roundUsd(d.estimatedCostUsd) }))
        .sort((a, b) => a.date.localeCompare(b.date)),
      pricingUpdatedAt: PRICING_CATALOG_UPDATED_AT,
    };
  }

  getSubscriptionUsageSummaries(): SubscriptionUsageSummary[] {
    const subscriptionKinds = new Set<ProviderKind>(['google_acp', 'claude_cli', 'codex_cli', 'grok_cli']);
    const providers = this.listProviders().filter((p) => p.enabled && subscriptionKinds.has(p.kind));
    if (providers.length === 0) return [];

    const nowMs = Date.now();
    const cutoff30d = new Date(nowMs - 30 * 24 * 60 * 60 * 1000).toISOString();
    const rows = this.db
      .prepare(
        `SELECT provider_id, input_tokens, output_tokens, cached_tokens, estimated_cost_usd, usage_source, created_at
         FROM token_usage_ledger
         WHERE created_at >= ? AND billing_mode = 'subscription'`,
      )
      .all(cutoff30d) as unknown as Array<{
      provider_id: string | null;
      input_tokens: number;
      output_tokens: number;
      cached_tokens: number;
      estimated_cost_usd: number;
      usage_source: string;
      created_at: string;
    }>;

    const windowDefs: Array<{ window: TokenUsageWindowStats['window']; ms: number }> = [
      { window: '5h', ms: 5 * 60 * 60 * 1000 },
      { window: '24h', ms: 24 * 60 * 60 * 1000 },
      { window: '7d', ms: 7 * 24 * 60 * 60 * 1000 },
      { window: '30d', ms: 30 * 24 * 60 * 60 * 1000 },
    ];

    return providers.map((p) => {
      const pRows = rows.filter((r) => r.provider_id === p.id);
      const windows: TokenUsageWindowStats[] = windowDefs.map(({ window, ms }) => {
        const minMs = nowMs - ms;
        let inputTokens = 0;
        let outputTokens = 0;
        let cachedTokens = 0;
        let estimatedCostUsd = 0;
        let requestCount = 0;
        let providerReportedCount = 0;
        let estimatedCount = 0;
        for (const r of pRows) {
          if (new Date(r.created_at).getTime() < minMs) continue;
          inputTokens += Number(r.input_tokens) || 0;
          outputTokens += Number(r.output_tokens) || 0;
          cachedTokens += Number(r.cached_tokens) || 0;
          estimatedCostUsd += Number(r.estimated_cost_usd) || 0;
          requestCount += 1;
          if (r.usage_source === 'provider') providerReportedCount += 1;
          else estimatedCount += 1;
        }
        return {
          window,
          inputTokens,
          outputTokens,
          cachedTokens,
          totalTokens: inputTokens + outputTokens,
          estimatedCostUsd: Math.round(estimatedCostUsd * 10000) / 10000,
          requestCount,
          providerReportedCount,
          estimatedCount,
        };
      });

      const w5h = windows[0];
      const w24h = windows[1];
      let warningLevel: SubscriptionUsageSummary['warningLevel'] = 'none';
      let warningMessage: string | null = null;
      if (p.healthStatus === 'rate_limited') {
        warningLevel = 'red';
        warningMessage = p.rateLimitResetAt
          ? `Rate limited until ${new Date(p.rateLimitResetAt).toLocaleTimeString()}`
          : 'Provider reported a rate limit.';
      } else if (w5h.totalTokens >= 2_000_000 || w24h.totalTokens >= 8_000_000) {
        warningLevel = 'amber';
        warningMessage =
          w5h.totalTokens >= 2_000_000
            ? 'High 5h usage (local telemetry >= 2M tokens).'
            : 'High 24h usage (local telemetry >= 8M tokens).';
      }

      return {
        providerId: p.id,
        providerName: p.name,
        providerKind: p.kind,
        family: getProviderFamily(p.kind),
        healthStatus: p.healthStatus,
        rateLimitResetAt: p.rateLimitResetAt ?? null,
        warningLevel,
        warningMessage,
        windows,
        dataSource: 'local_telemetry',
      };
    });
  }

  // -------------------------------------------------------------------------
  // Telemetry Analytics
  // -------------------------------------------------------------------------

  getTelemetryAnalytics(options?: {
    range?: '24h' | '7d' | '30d' | 'all';
    billing?: 'all' | BillingMode;
  }): TelemetryAnalytics {
    const jobsByStatus = (
      this.db.prepare('SELECT status, COUNT(*) AS count FROM jobs GROUP BY status ORDER BY count DESC').all() as unknown as Array<{
        status: string;
        count: number;
      }>
    ).map((r) => ({ status: r.status, count: Number(r.count) }));

    const recentJobsRaw = this.db
      .prepare(
        `SELECT j.id, a.name AS agent_name, j.status, j.started_at, j.finished_at
         FROM jobs j
         LEFT JOIN agents a ON a.id = j.agent_id
         WHERE j.started_at IS NOT NULL AND j.finished_at IS NOT NULL
         ORDER BY j.finished_at DESC
         LIMIT 12`,
      )
      .all() as unknown as Array<{ id: string; agent_name: string | null; status: string; started_at: string; finished_at: string }>;

    const recentJobDurations = recentJobsRaw
      .map((r) => ({
        jobId: r.id,
        agentName: r.agent_name ?? 'Agent',
        status: r.status,
        durationMs: Math.max(0, new Date(r.finished_at).getTime() - new Date(r.started_at).getTime()),
      }))
      .reverse();

    const toolBreakdown = (
      this.db
        .prepare(
          `SELECT tool_name, COUNT(*) AS count
           FROM audit_logs
           WHERE tool_name IS NOT NULL
           GROUP BY tool_name
           ORDER BY count DESC
           LIMIT 10`,
        )
        .all() as unknown as Array<{ tool_name: string; count: number }>
    ).map((r) => ({ toolName: r.tool_name, count: Number(r.count) }));

    const auditCountsByDecision = (
      this.db
        .prepare('SELECT decision, COUNT(*) AS count FROM audit_logs GROUP BY decision ORDER BY count DESC')
        .all() as unknown as Array<{ decision: string; count: number }>
    ).map((r) => ({ decision: r.decision, count: Number(r.count) }));

    const totalMessages = Number(
      (this.db.prepare('SELECT COUNT(*) AS cnt FROM messages').get() as unknown as { cnt: number }).cnt,
    );
    const totalMemories = Number(
      (this.db.prepare('SELECT COUNT(*) AS cnt FROM memory_items').get() as unknown as { cnt: number }).cnt,
    );
    const providers = this.listProviders();

    return {
      jobsByStatus,
      recentJobDurations,
      toolBreakdown,
      auditCountsByDecision,
      totalMessages,
      totalMemories,
      activeProviders: providers.filter((p) => p.healthStatus === 'healthy' && p.enabled).length,
      totalProviders: providers.length,
      tokenAnalytics: this.getTokenAnalytics(options),
      generatedAt: nowIso(),
    };
  }

  // -------------------------------------------------------------------------
  // Inter-Agent Durable Inbox (#47)
  // -------------------------------------------------------------------------

  private mapAgentInboxRow(row: {
    id: string;
    from_agent_id: string;
    from_agent_slug: string;
    from_agent_name: string;
    to_agent_id: string;
    to_agent_slug: string;
    to_agent_name: string;
    subject: string;
    body: string;
    payload_json: string | null;
    status: string;
    reply_to_id: string | null;
    created_at: string;
    read_at: string | null;
  }): AgentInboxMessageRecord {
    return {
      id: row.id,
      fromAgentId: row.from_agent_id,
      fromAgentSlug: row.from_agent_slug,
      fromAgentName: row.from_agent_name,
      toAgentId: row.to_agent_id,
      toAgentSlug: row.to_agent_slug,
      toAgentName: row.to_agent_name,
      subject: row.subject,
      body: row.body,
      payload: row.payload_json ? safeJsonParse<Record<string, unknown> | null>(row.payload_json, null) : null,
      status: (row.status === 'read' || row.status === 'archived' ? row.status : 'unread') as AgentInboxMessageStatus,
      replyToId: row.reply_to_id ?? null,
      createdAt: row.created_at,
      readAt: row.read_at ?? null,
    };
  }

  createAgentInboxMessage(input: {
    fromAgentId: string;
    fromAgentSlug: string;
    fromAgentName: string;
    toAgentId: string;
    toAgentSlug: string;
    toAgentName: string;
    subject: string;
    body: string;
    payload?: Record<string, unknown> | null;
    replyToId?: string | null;
  }): AgentInboxMessageRecord {
    const id = genId('aim');
    const createdAt = nowIso();
    const payloadJson = input.payload ? JSON.stringify(input.payload) : null;
    this.db
      .prepare(
        `INSERT INTO agent_inbox_messages (
          id, from_agent_id, from_agent_slug, from_agent_name,
          to_agent_id, to_agent_slug, to_agent_name,
          subject, body, payload_json, status, reply_to_id, created_at, read_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unread', ?, ?, NULL)`,
      )
      .run(
        id,
        input.fromAgentId,
        input.fromAgentSlug,
        input.fromAgentName,
        input.toAgentId,
        input.toAgentSlug,
        input.toAgentName,
        input.subject,
        input.body,
        payloadJson,
        input.replyToId ?? null,
        createdAt,
      );
    return this.getAgentInboxMessage(id)!;
  }

  getAgentInboxMessage(id: string): AgentInboxMessageRecord | null {
    const row = this.db
      .prepare('SELECT * FROM agent_inbox_messages WHERE id = ?')
      .get(id) as unknown as Parameters<CommandCenterStore['mapAgentInboxRow']>[0] | undefined;
    return row ? this.mapAgentInboxRow(row) : null;
  }

  listAgentInboxMessages(
    agentId: string,
    opts?: { status?: 'unread' | 'read' | 'archived' | 'all'; limit?: number; includeSent?: boolean },
  ): AgentInboxMessageRecord[] {
    const status = opts?.status ?? 'unread';
    const limit = Math.max(1, Math.min(100, Math.round(opts?.limit ?? 20)));
    const includeSent = Boolean(opts?.includeSent);
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (includeSent) {
      clauses.push('(to_agent_id = ? OR from_agent_id = ?)');
      params.push(agentId, agentId);
    } else {
      clauses.push('to_agent_id = ?');
      params.push(agentId);
    }
    if (status === 'unread' || status === 'read' || status === 'archived') {
      clauses.push('status = ?');
      params.push(status);
    } else if (includeSent) {
      clauses.push("(status != 'archived' OR from_agent_id = ?)");
      params.push(agentId);
    } else {
      clauses.push("status != 'archived'");
    }
    params.push(limit);

    const rows = this.db
      .prepare(
        `SELECT * FROM agent_inbox_messages
         WHERE ${clauses.join(' AND ')}
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(...params) as unknown as Array<Parameters<CommandCenterStore['mapAgentInboxRow']>[0]>;
    return rows.map((r) => this.mapAgentInboxRow(r));
  }

  markAgentInboxMessagesRead(agentId: string, messageIds: string[]): number {
    if (!messageIds.length) return 0;
    const now = nowIso();
    const upd = this.db.prepare(
      `UPDATE agent_inbox_messages
       SET status = 'read', read_at = COALESCE(read_at, ?)
       WHERE id = ? AND to_agent_id = ? AND status = 'unread'`,
    );
    let count = 0;
    for (const id of messageIds) {
      const info = upd.run(now, id, agentId);
      count += Number(info.changes ?? 0);
    }
    return count;
  }

  archiveAgentInboxMessages(agentId: string, messageIds: string[]): number {
    const cleanIds = Array.from(new Set(messageIds.map((id) => id.trim()).filter(Boolean)));
    if (cleanIds.length === 0) return 0;
    const placeholders = cleanIds.map(() => '?').join(',');
    const now = nowIso();
    const info = this.db
      .prepare(
        `UPDATE agent_inbox_messages
         SET status = 'archived', read_at = COALESCE(read_at, ?)
         WHERE id IN (${placeholders}) AND to_agent_id = ? AND status != 'archived'`,
      )
      .run(now, ...cleanIds, agentId);
    return Number(info.changes ?? 0);
  }

  countUnreadAgentInboxMessages(agentId: string): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM agent_inbox_messages WHERE to_agent_id = ? AND status = 'unread'`)
      .get(agentId) as unknown as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  // -------------------------------------------------------------------------
  // Mobile Paired Devices
  // -------------------------------------------------------------------------

  private mapPairedDeviceRow(row: {
    id: string;
    device_name: string;
    platform: string;
    app_version: string;
    created_at: string;
    last_seen_at: string | null;
    revoked_at: string | null;
  }): PairedDeviceRecord {
    const platform: MobileDevicePlatform =
      row.platform === 'ios' || row.platform === 'web' ? row.platform : 'android';
    return {
      id: row.id,
      deviceName: row.device_name,
      platform,
      appVersion: row.app_version,
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at ?? null,
      revokedAt: row.revoked_at ?? null,
    };
  }

  createPairedDevice(input: {
    deviceName: string;
    platform: MobileDevicePlatform;
    appVersion: string;
    tokenHash: string;
  }): PairedDeviceRecord {
    const id = genId('dev');
    const createdAt = nowIso();
    this.db
      .prepare(
        `INSERT INTO paired_devices (
          id, device_name, platform, app_version, token_hash, created_at, last_seen_at, revoked_at
        ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)`,
      )
      .run(id, input.deviceName, input.platform, input.appVersion, input.tokenHash, createdAt);
    return {
      id,
      deviceName: input.deviceName,
      platform: input.platform,
      appVersion: input.appVersion,
      createdAt,
      lastSeenAt: null,
      revokedAt: null,
    };
  }

  findActivePairedDeviceByTokenHash(tokenHash: string): PairedDeviceRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, device_name, platform, app_version, created_at, last_seen_at, revoked_at
         FROM paired_devices
         WHERE token_hash = ? AND revoked_at IS NULL
         LIMIT 1`,
      )
      .get(tokenHash) as unknown as Parameters<CommandCenterStore['mapPairedDeviceRow']>[0] | undefined;
    return row ? this.mapPairedDeviceRow(row) : null;
  }

  touchPairedDeviceLastSeen(id: string, iso: string): void {
    this.db
      .prepare('UPDATE paired_devices SET last_seen_at = ? WHERE id = ? AND revoked_at IS NULL')
      .run(iso, id);
  }

  listPairedDevices(includeRevoked = false): PairedDeviceRecord[] {
    const sql = includeRevoked
      ? `SELECT id, device_name, platform, app_version, created_at, last_seen_at, revoked_at
         FROM paired_devices
         ORDER BY created_at DESC`
      : `SELECT id, device_name, platform, app_version, created_at, last_seen_at, revoked_at
         FROM paired_devices
         WHERE revoked_at IS NULL
         ORDER BY created_at DESC`;
    const rows = this.db.prepare(sql).all() as unknown as Array<
      Parameters<CommandCenterStore['mapPairedDeviceRow']>[0]
    >;
    return rows.map((r) => this.mapPairedDeviceRow(r));
  }

  revokePairedDevice(id: string): PairedDeviceRecord | null {
    const now = nowIso();
    const res = this.db
      .prepare('UPDATE paired_devices SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?')
      .run(now, id);
    if (Number(res.changes ?? 0) === 0) return null;
    const row = this.db
      .prepare(
        `SELECT id, device_name, platform, app_version, created_at, last_seen_at, revoked_at
         FROM paired_devices
         WHERE id = ?`,
      )
      .get(id) as unknown as Parameters<CommandCenterStore['mapPairedDeviceRow']>[0] | undefined;
    return row ? this.mapPairedDeviceRow(row) : null;
  }

  // -------------------------------------------------------------------------
  // Wave 10 Tables & Analytics (#129, #130, #135, #137, #138, #140, #142, #143)
  // -------------------------------------------------------------------------

  getMemoryBudgetSummary(agentId: string): MemoryBudgetSummary {
    const items = this.listMemoryItems(agentId).filter((m) => !m.undoneAt);
    const budget = this.getGlobalSettings().contextMemory.essentialMemoryBudgetBytes ?? 8192;
    let essentialCount = 0;
    let searchableCount = 0;
    let essentialBytesUsed = 0;
    for (const m of items) {
      const norm = normalizeMemoryTier(m.tier);
      if (norm === 'essential' || m.pinned) {
        essentialCount += 1;
        essentialBytesUsed += Buffer.byteLength(`${m.content}\n`, 'utf-8');
      } else {
        searchableCount += 1;
      }
    }
    return {
      essentialBytesUsed,
      essentialBudgetBytes: budget,
      essentialCount,
      searchableCount,
    };
  }

  recordMemoryAutoCaptureRun(
    agentId: string,
    result: { status: MemoryAutoCaptureStatus['lastStatus']; capturedIds?: string[]; skipReason?: string | null },
    enabled = true,
  ): MemoryAutoCaptureStatus {
    const now = nowIso();
    const existing = this.db
      .prepare('SELECT * FROM memory_auto_capture_meta WHERE agent_id = ?')
      .get(agentId) as unknown as {
      agent_id: string;
      run_count: number;
      captured_count: number;
      last_run_at: string | null;
      last_captured_at: string | null;
      last_status: string;
      last_skip_reason: string | null;
      last_captured_ids_json: string;
    } | undefined;
    const capturedIds = result.capturedIds ?? [];
    const runCount = (existing?.run_count ?? 0) + 1;
    const capturedCount = (existing?.captured_count ?? 0) + capturedIds.length;
    const lastCapturedAt = capturedIds.length > 0 ? now : (existing?.last_captured_at ?? null);
    this.db
      .prepare(
        `INSERT INTO memory_auto_capture_meta
          (agent_id, run_count, captured_count, last_run_at, last_captured_at, last_status, last_skip_reason, last_captured_ids_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(agent_id) DO UPDATE SET
           run_count = excluded.run_count,
           captured_count = excluded.captured_count,
           last_run_at = excluded.last_run_at,
           last_captured_at = excluded.last_captured_at,
           last_status = excluded.last_status,
           last_skip_reason = excluded.last_skip_reason,
           last_captured_ids_json = excluded.last_captured_ids_json`,
      )
      .run(
        agentId,
        runCount,
        capturedCount,
        now,
        lastCapturedAt,
        result.status,
        result.skipReason ?? null,
        JSON.stringify(capturedIds),
      );
    return this.getMemoryAutoCaptureStatus(agentId, enabled);
  }

  getMemoryAutoCaptureStatus(agentId: string, enabled?: boolean): MemoryAutoCaptureStatus {
    const autoEnabled =
      enabled ?? this.getGlobalSettings().contextMemory?.autoCaptureMemories !== false;
    const row = this.db
      .prepare('SELECT * FROM memory_auto_capture_meta WHERE agent_id = ?')
      .get(agentId) as unknown as {
      run_count: number;
      captured_count: number;
      last_run_at: string | null;
      last_captured_at: string | null;
      last_status: string;
      last_skip_reason: string | null;
      last_captured_ids_json: string;
    } | undefined;
    if (!row) {
      return {
        enabled: autoEnabled,
        runCount: 0,
        capturedCount: 0,
        lastRunAt: null,
        lastCapturedAt: null,
        lastStatus: autoEnabled ? 'never' : 'disabled',
        lastSkipReason: null,
        lastCapturedIds: [],
      };
    }
    return {
      enabled: autoEnabled,
      runCount: row.run_count,
      capturedCount: row.captured_count,
      lastRunAt: row.last_run_at,
      lastCapturedAt: row.last_captured_at,
      lastStatus: row.last_status as MemoryAutoCaptureStatus['lastStatus'],
      lastSkipReason: row.last_skip_reason,
      lastCapturedIds: safeJsonParse<string[]>(row.last_captured_ids_json, []),
    };
  }

  createSkillRevision(input: {
    id?: string;
    agentId: string;
    skillFilename: string;
    skillName: string;
    stepIndex: number;
    originalStepText: string;
    proposedStepText: string;
    reason: string;
    triggerType: 'tool_failure' | 'user_correction';
    status?: 'pending' | 'approved' | 'dismissed';
  }): SkillRevisionRecord {
    const id = input.id ?? genId('skrev');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO skill_revisions
          (id, agent_id, skill_filename, skill_name, step_index, original_step_text, proposed_step_text, reason, trigger_type, status, created_at, resolved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        id,
        input.agentId,
        input.skillFilename,
        input.skillName,
        input.stepIndex,
        input.originalStepText,
        input.proposedStepText,
        input.reason,
        input.triggerType,
        input.status ?? 'pending',
        now,
      );
    return this.getSkillRevision(id)!;
  }

  private mapSkillRevision(row: Record<string, unknown>): SkillRevisionRecord {
    return {
      id: String(row.id),
      agentId: String(row.agent_id),
      skillFilename: String(row.skill_filename),
      skillName: String(row.skill_name),
      stepIndex: Number(row.step_index),
      originalStepText: String(row.original_step_text),
      proposedStepText: String(row.proposed_step_text),
      reason: String(row.reason),
      triggerType: row.trigger_type as 'tool_failure' | 'user_correction',
      status: row.status as 'pending' | 'approved' | 'dismissed',
      createdAt: String(row.created_at),
      resolvedAt: row.resolved_at ? String(row.resolved_at) : undefined,
    };
  }

  getSkillRevision(id: string): SkillRevisionRecord | null {
    const row = this.db.prepare('SELECT * FROM skill_revisions WHERE id = ?').get(id) as unknown as Record<string, unknown> | undefined;
    return row ? this.mapSkillRevision(row) : null;
  }

  listSkillRevisions(agentId?: string, status?: string): SkillRevisionRecord[] {
    const rows = agentId
      ? status
        ? (this.db
            .prepare('SELECT * FROM skill_revisions WHERE agent_id = ? AND status = ? ORDER BY created_at DESC')
            .all(agentId, status) as unknown as Record<string, unknown>[])
        : (this.db
            .prepare('SELECT * FROM skill_revisions WHERE agent_id = ? ORDER BY created_at DESC')
            .all(agentId) as unknown as Record<string, unknown>[])
      : (this.db.prepare('SELECT * FROM skill_revisions ORDER BY created_at DESC').all() as unknown as Record<string, unknown>[]);
    return rows.map((r) => this.mapSkillRevision(r));
  }

  updateSkillRevisionStatus(id: string, status: 'approved' | 'dismissed'): SkillRevisionRecord | null {
    const now = nowIso();
    this.db
      .prepare('UPDATE skill_revisions SET status = ?, resolved_at = ? WHERE id = ?')
      .run(status, now, id);
    return this.getSkillRevision(id);
  }

  deleteSkillRevision(id: string): boolean {
    const res = this.db.prepare('DELETE FROM skill_revisions WHERE id = ?').run(id);
    return Number(res.changes ?? 0) > 0;
  }

  private mapPublishedSite(row: Record<string, unknown>): PublishedSiteRecord {
    return {
      id: String(row.id),
      slug: String(row.slug),
      agentId: String(row.agent_id),
      title: String(row.title),
      description: String(row.description ?? ''),
      entryFile: String(row.entry_file ?? 'index.html'),
      publicAccess: Boolean(row.public_access),
      localUrl: String(row.local_url),
      remoteUrl: row.remote_url ? String(row.remote_url) : null,
      sizeBytes: Number(row.size_bytes ?? 0),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  upsertPublishedSite(record: PublishedSiteRecord): PublishedSiteRecord {
    this.db
      .prepare(
        `INSERT INTO published_sites
          (id, slug, agent_id, title, description, entry_file, public_access, local_url, remote_url, size_bytes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(slug) DO UPDATE SET
           agent_id = excluded.agent_id,
           title = excluded.title,
           description = excluded.description,
           entry_file = excluded.entry_file,
           public_access = excluded.public_access,
           local_url = excluded.local_url,
           remote_url = excluded.remote_url,
           size_bytes = excluded.size_bytes,
           updated_at = excluded.updated_at`,
      )
      .run(
        record.id,
        record.slug,
        record.agentId,
        record.title,
        record.description,
        record.entryFile,
        record.publicAccess ? 1 : 0,
        record.localUrl,
        record.remoteUrl,
        record.sizeBytes,
        record.createdAt,
        record.updatedAt,
      );
    return this.getPublishedSite(record.slug)!;
  }

  listPublishedSites(): PublishedSiteRecord[] {
    const rows = this.db.prepare('SELECT * FROM published_sites ORDER BY updated_at DESC').all() as unknown as Record<string, unknown>[];
    return rows.map((r) => this.mapPublishedSite(r));
  }

  getPublishedSite(slug: string): PublishedSiteRecord | null {
    const row = this.db.prepare('SELECT * FROM published_sites WHERE slug = ?').get(slug) as unknown as Record<string, unknown> | undefined;
    return row ? this.mapPublishedSite(row) : null;
  }

  deletePublishedSite(slug: string): boolean {
    const res = this.db.prepare('DELETE FROM published_sites WHERE slug = ?').run(slug);
    return Number(res.changes ?? 0) > 0;
  }

  private mapEventSubscription(row: Record<string, unknown>): EventSubscriptionRecord {
    return {
      id: String(row.id),
      agentId: String(row.agent_id),
      channelId: row.channel_id ? String(row.channel_id) : null,
      jobId: row.job_id ? String(row.job_id) : null,
      eventType: row.event_type as EventSubscriptionRecord['eventType'],
      matchKey: String(row.match_key),
      resumePrompt: String(row.resume_prompt),
      status: row.status as EventSubscriptionRecord['status'],
      expiresAt: row.expires_at ? String(row.expires_at) : null,
      triggeredAt: row.triggered_at ? String(row.triggered_at) : null,
      createdAt: String(row.created_at),
    };
  }

  createEventSubscription(record: EventSubscriptionRecord): EventSubscriptionRecord {
    this.db
      .prepare(
        `INSERT INTO event_subscriptions
          (id, agent_id, channel_id, job_id, event_type, match_key, resume_prompt, status, expires_at, triggered_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.agentId,
        record.channelId ?? null,
        record.jobId ?? null,
        record.eventType,
        record.matchKey,
        record.resumePrompt,
        record.status,
        record.expiresAt ?? null,
        record.triggeredAt ?? null,
        record.createdAt,
      );
    return record;
  }

  listEventSubscriptions(agentId?: string): EventSubscriptionRecord[] {
    const rows = agentId
      ? (this.db.prepare('SELECT * FROM event_subscriptions WHERE agent_id = ? ORDER BY created_at DESC').all(agentId) as unknown as Record<string, unknown>[])
      : (this.db.prepare('SELECT * FROM event_subscriptions ORDER BY created_at DESC').all() as unknown as Record<string, unknown>[]);
    return rows.map((r) => this.mapEventSubscription(r));
  }

  updateEventSubscriptionStatus(
    id: string,
    status: EventSubscriptionRecord['status'],
    triggeredAt?: string | null,
  ): EventSubscriptionRecord | null {
    this.db
      .prepare('UPDATE event_subscriptions SET status = ?, triggered_at = COALESCE(?, triggered_at) WHERE id = ?')
      .run(status, triggeredAt ?? null, id);
    const row = this.db.prepare('SELECT * FROM event_subscriptions WHERE id = ?').get(id) as unknown as Record<string, unknown> | undefined;
    return row ? this.mapEventSubscription(row) : null;
  }

  upsertChatBridge(record: ChatBridgeRecord): ChatBridgeRecord {
    this.db
      .prepare(
        `INSERT INTO chat_bridges
          (id, platform, name, enabled, status, default_agent_id, channel_id, vault_token_handle, vault_secret_handle,
           allow_approvals, allow_digest_routing, allowed_external_users_json, webhook_url, last_inbound_at, last_error, config_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           enabled = excluded.enabled,
           status = excluded.status,
           default_agent_id = excluded.default_agent_id,
           channel_id = excluded.channel_id,
           vault_token_handle = excluded.vault_token_handle,
           vault_secret_handle = excluded.vault_secret_handle,
           allow_approvals = excluded.allow_approvals,
           allow_digest_routing = excluded.allow_digest_routing,
           allowed_external_users_json = excluded.allowed_external_users_json,
           webhook_url = excluded.webhook_url,
           last_inbound_at = excluded.last_inbound_at,
           last_error = excluded.last_error,
           config_json = excluded.config_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        record.id,
        record.platform,
        record.name,
        record.enabled ? 1 : 0,
        record.status,
        record.defaultAgentId ?? null,
        record.channelId ?? null,
        record.vaultTokenHandle ?? null,
        record.vaultSecretHandle ?? null,
        record.allowApprovals ? 1 : 0,
        record.allowDigestRouting ? 1 : 0,
        JSON.stringify(record.allowedExternalUsers ?? []),
        record.webhookUrl ?? null,
        record.lastInboundAt ?? null,
        record.lastError ?? null,
        JSON.stringify(record.config ?? {}),
        record.createdAt,
        record.updatedAt,
      );
    return this.getChatBridge(record.id)!;
  }

  private mapChatBridgeRow(row: Record<string, unknown>): ChatBridgeRecord {
    return {
      id: String(row.id),
      platform: row.platform as ChatBridgeRecord['platform'],
      name: String(row.name),
      enabled: Boolean(row.enabled),
      status: row.status as ChatBridgeRecord['status'],
      defaultAgentId: row.default_agent_id ? String(row.default_agent_id) : null,
      channelId: row.channel_id ? String(row.channel_id) : null,
      vaultTokenHandle: row.vault_token_handle ? String(row.vault_token_handle) : null,
      vaultSecretHandle: row.vault_secret_handle ? String(row.vault_secret_handle) : null,
      allowApprovals: Boolean(row.allow_approvals),
      allowDigestRouting: Boolean(row.allow_digest_routing),
      allowedExternalUsers: safeJsonParse<string[]>(String(row.allowed_external_users_json ?? '[]'), []),
      webhookUrl: row.webhook_url ? String(row.webhook_url) : null,
      lastInboundAt: row.last_inbound_at ? String(row.last_inbound_at) : null,
      lastError: row.last_error ? String(row.last_error) : null,
      config: safeJsonParse<Record<string, unknown>>(String(row.config_json ?? '{}'), {}),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  listChatBridges(): ChatBridgeRecord[] {
    const rows = this.db.prepare('SELECT * FROM chat_bridges ORDER BY created_at DESC').all() as unknown as Record<string, unknown>[];
    return rows.map((r) => this.mapChatBridgeRow(r));
  }

  getChatBridge(id: string): ChatBridgeRecord | null {
    const row = this.db.prepare('SELECT * FROM chat_bridges WHERE id = ?').get(id) as unknown as Record<string, unknown> | undefined;
    return row ? this.mapChatBridgeRow(row) : null;
  }

  deleteChatBridge(id: string): boolean {
    const res = this.db.prepare('DELETE FROM chat_bridges WHERE id = ?').run(id);
    return Number(res.changes ?? 0) > 0;
  }

  upsertWorkflow(def: WorkflowDefinition): WorkflowDefinition {
    this.db
      .prepare(
        `INSERT INTO workflows (id, name, description, enabled, nodes_json, edges_json, last_run_at, last_status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           description = excluded.description,
           enabled = excluded.enabled,
           nodes_json = excluded.nodes_json,
           edges_json = excluded.edges_json,
           last_run_at = excluded.last_run_at,
           last_status = excluded.last_status,
           updated_at = excluded.updated_at`,
      )
      .run(
        def.id,
        def.name,
        def.description ?? '',
        def.enabled ? 1 : 0,
        JSON.stringify(def.nodes ?? []),
        JSON.stringify(def.edges ?? []),
        def.lastRunAt ?? null,
        def.lastStatus ?? null,
        def.createdAt,
        def.updatedAt,
      );
    return this.getWorkflow(def.id)!;
  }

  private mapWorkflow(row: Record<string, unknown>): WorkflowDefinition {
    return {
      id: String(row.id),
      name: String(row.name),
      description: String(row.description ?? ''),
      enabled: Boolean(row.enabled),
      nodes: safeJsonParse<WorkflowDefinition['nodes']>(String(row.nodes_json ?? '[]'), []),
      edges: safeJsonParse<WorkflowDefinition['edges']>(String(row.edges_json ?? '[]'), []),
      lastRunAt: row.last_run_at ? String(row.last_run_at) : null,
      lastStatus: row.last_status ? (String(row.last_status) as WorkflowDefinition['lastStatus']) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  listWorkflows(): WorkflowDefinition[] {
    const rows = this.db.prepare('SELECT * FROM workflows ORDER BY updated_at DESC').all() as unknown as Record<string, unknown>[];
    return rows.map((r) => this.mapWorkflow(r));
  }

  getWorkflow(id: string): WorkflowDefinition | null {
    const row = this.db.prepare('SELECT * FROM workflows WHERE id = ?').get(id) as unknown as Record<string, unknown> | undefined;
    return row ? this.mapWorkflow(row) : null;
  }

  deleteWorkflow(id: string): boolean {
    const res = this.db.prepare('DELETE FROM workflows WHERE id = ?').run(id);
    return Number(res.changes ?? 0) > 0;
  }

  upsertWorkflowRun(run: WorkflowRunRecord): WorkflowRunRecord {
    this.db
      .prepare(
        `INSERT INTO workflow_runs
          (id, workflow_id, status, trigger_type, node_states_json, pending_approval_node_id, started_at, finished_at, error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           status = excluded.status,
           node_states_json = excluded.node_states_json,
           pending_approval_node_id = excluded.pending_approval_node_id,
           finished_at = excluded.finished_at,
           error = excluded.error`,
      )
      .run(
        run.id,
        run.workflowId,
        run.status,
        run.triggerType,
        JSON.stringify(run.nodeStates ?? {}),
        run.pendingApprovalNodeId ?? null,
        run.startedAt,
        run.finishedAt ?? null,
        run.error ?? null,
      );
    return this.getWorkflowRun(run.id)!;
  }

  private mapWorkflowRun(row: Record<string, unknown>): WorkflowRunRecord {
    return {
      id: String(row.id),
      workflowId: String(row.workflow_id),
      status: row.status as WorkflowRunRecord['status'],
      triggerType: String(row.trigger_type),
      nodeStates: safeJsonParse<Record<string, unknown>>(String(row.node_states_json ?? '{}'), {}),
      pendingApprovalNodeId: row.pending_approval_node_id ? String(row.pending_approval_node_id) : null,
      startedAt: String(row.started_at),
      finishedAt: row.finished_at ? String(row.finished_at) : null,
      error: row.error ? String(row.error) : null,
    };
  }

  listWorkflowRuns(workflowId?: string): WorkflowRunRecord[] {
    const rows = workflowId
      ? (this.db.prepare('SELECT * FROM workflow_runs WHERE workflow_id = ? ORDER BY started_at DESC').all(workflowId) as unknown as Record<string, unknown>[])
      : (this.db.prepare('SELECT * FROM workflow_runs ORDER BY started_at DESC').all() as unknown as Record<string, unknown>[]);
    return rows.map((r) => this.mapWorkflowRun(r));
  }

  getWorkflowRun(id: string): WorkflowRunRecord | null {
    const row = this.db.prepare('SELECT * FROM workflow_runs WHERE id = ?').get(id) as unknown as Record<string, unknown> | undefined;
    return row ? this.mapWorkflowRun(row) : null;
  }

  getUsageSpendReport(options?: { range?: string; agentId?: string }): UsageSpendReport {
    const range = options?.range ?? '30d';
    const nowMs = Date.now();
    const cutoffMs =
      range === '24h'
        ? nowMs - 24 * 60 * 60 * 1000
        : range === '7d'
          ? nowMs - 7 * 24 * 60 * 60 * 1000
          : range === '30d'
            ? nowMs - 30 * 24 * 60 * 60 * 1000
            : 0;
    const cutoffIso = cutoffMs > 0 ? new Date(cutoffMs).toISOString() : null;
    const where: string[] = [];
    const params: string[] = [];
    if (cutoffIso) {
      where.push('l.created_at >= ?');
      params.push(cutoffIso);
    }
    if (options?.agentId) {
      where.push('l.agent_id = ?');
      params.push(options.agentId);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT l.agent_id, a.name AS agent_name, l.provider_id, p.name AS provider_name,
                l.provider_kind, l.model_id, l.input_tokens, l.output_tokens, l.cached_tokens,
                l.estimated_cost_usd, l.created_at
         FROM token_usage_ledger l
         LEFT JOIN agents a ON a.id = l.agent_id
         LEFT JOIN providers p ON p.id = l.provider_id
         ${whereSql}
         ORDER BY l.created_at ASC`,
      )
      .all(...params) as unknown as Array<{
      agent_id: string;
      agent_name: string | null;
      provider_id: string | null;
      provider_name: string | null;
      provider_kind: string | null;
      model_id: string | null;
      input_tokens: number;
      output_tokens: number;
      cached_tokens: number;
      estimated_cost_usd: number;
      created_at: string;
    }>;

    const totals = {
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
      requestCount: 0,
    };
    const byAgentMap = new Map<string, UsageSpendBreakdownRow>();
    const byModelMap = new Map<string, UsageSpendBreakdownRow>();
    const byProviderMap = new Map<string, UsageSpendBreakdownRow>();
    const dailyMap = new Map<string, UsageSpendDailyRow>();

    const addTo = (
      map: Map<string, UsageSpendBreakdownRow>,
      id: string,
      name: string | undefined,
      inp: number,
      out: number,
      cached: number,
      usd: number,
    ) => {
      let row = map.get(id);
      if (!row) {
        row = {
          id,
          ...(name ? { name } : {}),
          inputTokens: 0,
          outputTokens: 0,
          cachedTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
          requestCount: 0,
        };
        map.set(id, row);
      }
      row.inputTokens += inp;
      row.outputTokens += out;
      row.cachedTokens += cached;
      row.totalTokens += inp + out;
      row.estimatedCostUsd += usd;
      row.requestCount += 1;
    };

    const roundUsd = (n: number) => Math.round(n * 10000) / 10000;
    for (const r of rows) {
      const inp = Number(r.input_tokens) || 0;
      const out = Number(r.output_tokens) || 0;
      const cached = Number(r.cached_tokens) || 0;
      const usd = Number(r.estimated_cost_usd) || 0;
      totals.inputTokens += inp;
      totals.outputTokens += out;
      totals.cachedTokens += cached;
      totals.totalTokens += inp + out;
      totals.estimatedCostUsd += usd;
      totals.requestCount += 1;

      addTo(byAgentMap, r.agent_id, r.agent_name ?? r.agent_id, inp, out, cached, usd);
      addTo(byModelMap, r.model_id ?? 'unknown', r.model_id ?? 'unknown', inp, out, cached, usd);
      const provId = r.provider_id ?? r.provider_kind ?? 'unknown';
      addTo(byProviderMap, provId, r.provider_name ?? provId, inp, out, cached, usd);

      const date = r.created_at.slice(0, 10);
      let day = dailyMap.get(date);
      if (!day) {
        day = {
          date,
          inputTokens: 0,
          outputTokens: 0,
          cachedTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
          requestCount: 0,
        };
        dailyMap.set(date, day);
      }
      day.inputTokens += inp;
      day.outputTokens += out;
      day.cachedTokens += cached;
      day.totalTokens += inp + out;
      day.estimatedCostUsd += usd;
      day.requestCount += 1;
    }

    const finalize = (map: Map<string, UsageSpendBreakdownRow>) =>
      Array.from(map.values())
        .map((r) => ({ ...r, estimatedCostUsd: roundUsd(r.estimatedCostUsd) }))
        .sort((a, b) => b.totalTokens - a.totalTokens);

    return {
      range,
      totals: { ...totals, estimatedCostUsd: roundUsd(totals.estimatedCostUsd) },
      byAgent: finalize(byAgentMap),
      byModel: finalize(byModelMap),
      byProvider: finalize(byProviderMap),
      daily: Array.from(dailyMap.values())
        .map((d) => ({ ...d, estimatedCostUsd: roundUsd(d.estimatedCostUsd) }))
        .sort((a, b) => a.date.localeCompare(b.date)),
    };
  }

  close(): void {
    this.db.close();
  }
}

import type { RiskTier } from '@command-center/shared';

export const HARD_APPROVAL_TIERS: ReadonlySet<RiskTier> = new Set<RiskTier>([
  'DESTRUCTIVE',
  'EXTERNAL_SIDE_EFFECT',
  'FINANCIAL',
  'SETTINGS_CHANGE',
]);

export interface ToolRiskAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  openWorldHint?: boolean;
}

export const BUILTIN_RISK_MAP: Record<string, RiskTier> = {
  workspace_list_files: 'READ_ONLY',
  workspace_read_file: 'READ_ONLY',
  memory_search: 'READ_ONLY',
  workspace_write_file: 'WORKSPACE_WRITE',
  memory_save: 'WORKSPACE_WRITE',
  workspace_delete_file: 'DESTRUCTIVE',
  report_quiet_exit: 'READ_ONLY',
  browser_open: 'READ_ONLY',
  browser_list_tabs: 'READ_ONLY',
  browser_navigate: 'READ_ONLY',
  browser_snapshot: 'READ_ONLY',
  browser_scroll: 'READ_ONLY',
  browser_wait: 'READ_ONLY',
  browser_screenshot: 'READ_ONLY',
  browser_close_tab: 'READ_ONLY',
  browser_request_takeover: 'READ_ONLY',
  browser_click: 'EXTERNAL_SIDE_EFFECT',
  browser_hover: 'READ_ONLY',
  browser_drag: 'EXTERNAL_SIDE_EFFECT',
  browser_type: 'EXTERNAL_SIDE_EFFECT',
  browser_fill_fields: 'EXTERNAL_SIDE_EFFECT',
  browser_select: 'EXTERNAL_SIDE_EFFECT',
  browser_vault_fill: 'EXTERNAL_SIDE_EFFECT',
  vault_fill_login: 'EXTERNAL_SIDE_EFFECT',
  vault_fill_totp: 'EXTERNAL_SIDE_EFFECT',
  vault_fill_contact: 'EXTERNAL_SIDE_EFFECT',
  vault_fill_card: 'FINANCIAL',
  terminal_exec: 'EXTERNAL_SIDE_EFFECT',
  delegate_task: 'READ_ONLY',
  table_query: 'READ_ONLY',
  table_create: 'WORKSPACE_WRITE',
  table_update_schema: 'WORKSPACE_WRITE',
  table_upsert_row: 'WORKSPACE_WRITE',
  table_delete_row: 'DESTRUCTIVE',
  table_delete: 'DESTRUCTIVE',
  dashboard_list: 'READ_ONLY',
  dashboard_create: 'WORKSPACE_WRITE',
  dashboard_upsert_widget: 'WORKSPACE_WRITE',
  dashboard_delete_widget: 'DESTRUCTIVE',
  ui_get_appearance: 'READ_ONLY',
  ui_update_appearance: 'WORKSPACE_WRITE',
  desktop_start_engine: 'WORKSPACE_WRITE',
  desktop_screenshot: 'READ_ONLY',
  desktop_open_file: 'WORKSPACE_WRITE',
  desktop_exec: 'EXTERNAL_SIDE_EFFECT',
  desktop_click: 'EXTERNAL_SIDE_EFFECT',
  desktop_type: 'EXTERNAL_SIDE_EFFECT',
  desktop_hotkey: 'EXTERNAL_SIDE_EFFECT',
  desktop_request_takeover: 'READ_ONLY',
  agent_list_creation_options: 'READ_ONLY',
  agent_create: 'SETTINGS_CHANGE',
  agent_list_peers: 'READ_ONLY',
  agent_send_message: 'WORKSPACE_WRITE',
  agent_read_inbox: 'READ_ONLY',
  feedback_list_reports: 'READ_ONLY',
  feedback_submit_report: 'WORKSPACE_WRITE',
  composio_list_toolkits: 'READ_ONLY',
  composio_search_tools: 'READ_ONLY',
  composio_get_connect_link: 'READ_ONLY',
  composio_execute_tool: 'EXTERNAL_SIDE_EFFECT',
  dashboard_update: 'WORKSPACE_WRITE',
  dashboard_delete: 'DESTRUCTIVE',
  memory_list: 'READ_ONLY',
  memory_update: 'WORKSPACE_WRITE',
  memory_delete: 'DESTRUCTIVE',
  feedback_update_report: 'WORKSPACE_WRITE',
  routine_list: 'READ_ONLY',
  routine_create: 'EXTERNAL_SIDE_EFFECT',
  routine_update: 'EXTERNAL_SIDE_EFFECT',
  routine_delete: 'DESTRUCTIVE',
  routine_run: 'EXTERNAL_SIDE_EFFECT',
  webhook_list: 'READ_ONLY',
  workspace_search: 'READ_ONLY',
  workspace_edit_file: 'WORKSPACE_WRITE',
  workspace_move_file: 'WORKSPACE_WRITE',
  env_list_shared_files: 'READ_ONLY',
  env_read_shared_file: 'READ_ONLY',
  env_write_shared_file: 'WORKSPACE_WRITE',
  attachment_list: 'READ_ONLY',
  attachment_read: 'READ_ONLY',
  vault_list_handles: 'READ_ONLY',
  browser_switch_tab: 'READ_ONLY',
  browser_press_key: 'EXTERNAL_SIDE_EFFECT',
  browser_back: 'READ_ONLY',
  browser_reload: 'READ_ONLY',
  desktop_scroll: 'READ_ONLY',
  desktop_drag: 'EXTERNAL_SIDE_EFFECT',
  desktop_double_click: 'EXTERNAL_SIDE_EFFECT',
  desktop_right_click: 'EXTERNAL_SIDE_EFFECT',
  channel_list: 'READ_ONLY',
  agent_update: 'SETTINGS_CHANGE',
  tool_search: 'READ_ONLY',
  desktop_list_windows: 'READ_ONLY',
  desktop_get_screen_info: 'READ_ONLY',
  desktop_clipboard_get: 'READ_ONLY',
  desktop_focus_window: 'WORKSPACE_WRITE',
  desktop_clipboard_set: 'WORKSPACE_WRITE',
  desktop_launch_app: 'EXTERNAL_SIDE_EFFECT',
  channel_read_messages: 'READ_ONLY',
  channel_post_message: 'WORKSPACE_WRITE',
  agent_archive_inbox: 'WORKSPACE_WRITE',
  agent_get_context_status: 'READ_ONLY',
  skill_list: 'READ_ONLY',
  skill_read: 'READ_ONLY',
  skill_propose: 'WORKSPACE_WRITE',
  skill_update: 'WORKSPACE_WRITE',
  skill_delete: 'DESTRUCTIVE',
  table_sweep_scratch: 'DESTRUCTIVE',
  host_desktop_move: 'EXTERNAL_SIDE_EFFECT',
  host_desktop_click: 'EXTERNAL_SIDE_EFFECT',
  host_desktop_type: 'EXTERNAL_SIDE_EFFECT',
  host_desktop_hotkey: 'EXTERNAL_SIDE_EFFECT',
  app_get_changelog: 'READ_ONLY',
  web_search: 'READ_ONLY',
  taught_skill_replay: 'EXTERNAL_SIDE_EFFECT',
  // Wave 9 tool parity (#128)
  web_fetch: 'READ_ONLY',
  feedback_get_report: 'READ_ONLY',
  webhook_create: 'EXTERNAL_SIDE_EFFECT',
  webhook_update: 'EXTERNAL_SIDE_EFFECT',
  webhook_delete: 'DESTRUCTIVE',
  webhook_get_logs: 'READ_ONLY',
  desktop_copy_to_workspace: 'WORKSPACE_WRITE',
  desktop_copy_from_workspace: 'EXTERNAL_SIDE_EFFECT',
  routine_get_runs: 'READ_ONLY',
  channel_create_room: 'SETTINGS_CHANGE',
  channel_update_members: 'SETTINGS_CHANGE',
  channel_delete: 'DESTRUCTIVE',
  agent_compact_context: 'WORKSPACE_WRITE',
  browser_upload_file: 'EXTERNAL_SIDE_EFFECT',
  browser_get_downloads: 'READ_ONLY',
  browser_evaluate: 'EXTERNAL_SIDE_EFFECT',
  env_delete_shared_file: 'DESTRUCTIVE',
  agent_delete: 'DESTRUCTIVE',
  agent_import: 'SETTINGS_CHANGE',
  agent_export: 'READ_ONLY',
  // Wave 10 tool parity
  routine_no_update: 'READ_ONLY',
  html_render: 'READ_ONLY',
  site_publish: 'WORKSPACE_WRITE',
  site_list: 'READ_ONLY',
  site_get: 'READ_ONLY',
  site_delete: 'DESTRUCTIVE',
  await_event: 'READ_ONLY',
  event_subscriptions_list: 'READ_ONLY',
  event_subscription_cancel: 'WORKSPACE_WRITE',
  agent_usage_report: 'READ_ONLY',
};

const FINANCIAL_RE = /\b(pay|payment|charge|transfer|wire|refund|checkout|purchase|buy|invoice_pay|funds|bank|card|billing|stripe|wallet|crypto|withdraw)\b/i;
const DESTRUCTIVE_RE = /\b(delete|remove|rm|unlink|drop|truncate|purge|destroy|wipe|erase|terminate|kill|revoke|archive_all)\b/i;
const SETTINGS_RE = /\b(setting|settings|config|configure|permission|permissions|role|acl|policy|secret|credential|password|token|oauth|admin|system)\b/i;
const EXTERNAL_RE = /\b(send|email|mail|post|publish|tweet|message|dm|slack|discord|sms|call|webhook|upload|share|invite|notify|submit|push|deploy|comms)\b/i;
const WRITE_RE = /\b(write|save|create|update|edit|patch|put|insert|append|mkdir|rename|move|copy|draft)\b/i;
const READ_RE = /\b(get|read|list|search|find|fetch|query|lookup|view|show|inspect|summary|status|check|stat|count)\b/i;

/**
 * Fail-closed deterministic risk classifier enforced in code.
 * Priority: FINANCIAL > DESTRUCTIVE > SETTINGS_CHANGE > EXTERNAL_SIDE_EFFECT > WORKSPACE_WRITE > READ_ONLY.
 * Unrecognized tools default to EXTERNAL_SIDE_EFFECT (requiring operator approval).
 */
export function classifyToolRisk(
  toolName: string,
  description = '',
  annotations?: ToolRiskAnnotations,
): RiskTier {
  if (toolName in BUILTIN_RISK_MAP) {
    return BUILTIN_RISK_MAP[toolName];
  }

  // Normalize underscores/dots/hyphens into word boundaries so regexes catch `comms_send_email` & `ledger.transfer_funds`.
  const haystack = `${toolName} ${description}`.replace(/[._:/-]+/g, ' ');

  if (FINANCIAL_RE.test(haystack)) return 'FINANCIAL';
  if (annotations?.destructiveHint || DESTRUCTIVE_RE.test(haystack)) return 'DESTRUCTIVE';
  if (SETTINGS_RE.test(haystack)) return 'SETTINGS_CHANGE';
  if (annotations?.openWorldHint || EXTERNAL_RE.test(haystack)) return 'EXTERNAL_SIDE_EFFECT';

  if (annotations?.readOnlyHint === true && !WRITE_RE.test(haystack)) return 'READ_ONLY';
  if (READ_RE.test(haystack) && !WRITE_RE.test(haystack)) return 'READ_ONLY';
  if (WRITE_RE.test(haystack)) return 'EXTERNAL_SIDE_EFFECT';

  // Fail closed: unknown tools always require explicit operator approval.
  return 'EXTERNAL_SIDE_EFFECT';
}

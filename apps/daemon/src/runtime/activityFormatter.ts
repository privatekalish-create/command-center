import { redactSensitiveText, type SecretRedactor } from '../vault/secretRedactor.js';

const TOOL_LABELS: Record<string, string> = {
  workspace_read_file: 'Read file',
  workspace_write_file: 'Write file',
  workspace_list_files: 'List files',
  workspace_delete_file: 'Delete file',
  terminal_exec: 'Run shell',
  browser_open: 'Browse page',
  browser_navigate: 'Navigate page',
  browser_list_tabs: 'List tabs',
  browser_close_tab: 'Close tab',
  browser_snapshot: 'Inspect page',
  browser_click: 'Click element',
  browser_hover: 'Hover element',
  browser_drag: 'Drag element',
  browser_type: 'Type text',
  browser_fill_fields: 'Fill form',
  browser_select: 'Select option',
  browser_scroll: 'Scroll page',
  browser_wait: 'Wait on page',
  browser_screenshot: 'Capture browser',
  browser_request_takeover: 'Request takeover',
  browser_vault_fill: 'Fill login',
  vault_fill_login: 'Fill login',
  vault_fill_totp: 'Fill 2FA code',
  vault_fill_card: 'Fill payment card',
  vault_fill_contact: 'Fill contact info',
  desktop_start_engine: 'Start container engine',
  desktop_exec: 'Run desktop command',
  desktop_screenshot: 'Capture desktop',
  desktop_open_file: 'Open desktop file',
  desktop_click: 'Click desktop',
  desktop_type: 'Type on desktop',
  desktop_hotkey: 'Press hotkey',
  desktop_request_takeover: 'Request desktop takeover',
  desktop_list_windows: 'List desktop windows',
  desktop_focus_window: 'Focus desktop window',
  desktop_clipboard_get: 'Read desktop clipboard',
  desktop_clipboard_set: 'Write desktop clipboard',
  desktop_launch_app: 'Launch desktop app',
  desktop_get_screen_info: 'Inspect desktop screen',
  host_desktop_move: 'Move host cursor',
  host_desktop_click: 'Click host desktop',
  host_desktop_type: 'Type on host desktop',
  host_desktop_hotkey: 'Press host hotkey',
  feedback_submit_report: 'File bug / feature report',
  feedback_list_reports: 'List feedback reports',
  memory_search: 'Search memory',
  memory_save: 'Save memory',
  delegate_task: 'Delegate task',
  agent_list_creation_options: 'List agent options',
  agent_create: 'Create agent',
  agent_list_peers: 'List peers',
  agent_send_message: 'Send peer message',
  agent_read_inbox: 'Read peer inbox',
  agent_archive_inbox: 'Archive inbox messages',
  agent_get_context_status: 'Check context usage',
  channel_post_message: 'Post to room',
  channel_read_messages: 'Read room messages',
  skill_list: 'List skills',
  skill_read: 'Read skill',
  skill_propose: 'Propose learned skill',
  skill_update: 'Update skill',
  skill_delete: 'Delete skill',
  table_sweep_scratch: 'Clean up scratch tables',
  ui_get_appearance: 'Inspect appearance',
  ui_update_appearance: 'Update appearance',
  composio_list_toolkits: 'List Composio toolkits',
  composio_search_tools: 'Search Composio tools',
  composio_get_connect_link: 'Get OAuth connect link',
  composio_execute_tool: 'Run Composio tool',
  dashboard_list: 'List dashboards',
  dashboard_create: 'Create dashboard',
  dashboard_upsert_widget: 'Update widget',
  dashboard_delete_widget: 'Remove widget',
  table_query: 'Query table',
  table_create: 'Create table',
  table_update_schema: 'Update table schema',
  table_upsert_row: 'Upsert table row',
  table_delete_row: 'Delete table row',
  table_delete: 'Delete table',
  dashboard_update: 'Update dashboard',
  dashboard_delete: 'Delete dashboard',
  memory_list: 'List memory',
  memory_update: 'Update memory',
  memory_delete: 'Delete memory',
  feedback_update_report: 'Update feedback report',
  routine_list: 'List routines',
  routine_create: 'Create routine',
  routine_update: 'Update routine',
  routine_delete: 'Delete routine',
  routine_run: 'Run routine',
  webhook_list: 'List webhooks',
  workspace_search: 'Search workspace',
  workspace_edit_file: 'Edit file',
  workspace_move_file: 'Move file',
  env_list_shared_files: 'List shared files',
  env_read_shared_file: 'Read shared file',
  env_write_shared_file: 'Write shared file',
  attachment_list: 'List attachments',
  attachment_read: 'Read attachment',
  vault_list_handles: 'List vault handles',
  browser_switch_tab: 'Switch tab',
  browser_press_key: 'Press browser key',
  browser_back: 'Go back',
  browser_reload: 'Reload page',
  desktop_scroll: 'Scroll desktop',
  desktop_drag: 'Drag on desktop',
  desktop_double_click: 'Double-click desktop',
  desktop_right_click: 'Right-click desktop',
  channel_list: 'List channels',
  agent_update: 'Update agent',
  tool_search: 'Search tools',
  report_quiet_exit: 'Quiet exit',
  app_get_changelog: 'Inspect app changelog',
  web_search: 'Search the web',
  taught_skill_replay: 'Replay taught skill',
};

function scrub(text: string, redactor?: SecretRedactor): string {
  return redactor ? redactor.redact(text) : redactSensitiveText(text);
}

function clip(text: string, max = 90): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  if (oneLine.length <= max) return oneLine;
  return `${oneLine.slice(0, max - 1)}…`;
}

export function formatToolHumanLabel(toolName: string): string {
  const direct = TOOL_LABELS[toolName];
  if (direct) return direct;

  if (toolName.includes('__')) {
    const [, raw] = toolName.split('__', 2);
    return `MCP: ${(raw || toolName).replace(/[_-]+/g, ' ')}`;
  }

  const lower = toolName.toLowerCase();
  const tokens = new Set(lower.split(/[^a-z0-9]+/).filter(Boolean));
  if (tokens.has('shell') || tokens.has('bash') || tokens.has('powershell') || tokens.has('cmd')) return 'Run shell';
  if (tokens.has('search') || tokens.has('grep') || tokens.has('find')) return 'Search';
  if (tokens.has('browse') || tokens.has('navigate')) return 'Browse page';
  if (tokens.has('file') && (tokens.has('read') || tokens.has('cat'))) return 'Read file';
  if (tokens.has('file') && (tokens.has('write') || tokens.has('edit'))) return 'Write file';
  if (tokens.has('inbox')) return 'Read peer inbox';
  if (tokens.has('composio')) return 'Run Composio tool';

  const words = toolName.replace(/[._-]+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : 'Run tool';
}

export function summarizeToolTarget(
  toolName: string,
  args: Record<string, unknown>,
  redactor?: SecretRedactor,
): string | null {
  if (toolName === 'agent_send_message') {
    const recipient =
      (typeof args.toAgentName === 'string' && args.toAgentName.trim()) ||
      (typeof args.toAgentSlug === 'string' && args.toAgentSlug.trim()) ||
      (typeof args.toAgent === 'string' && args.toAgent.trim()) ||
      '';
    const subj = typeof args.subject === 'string' ? args.subject.trim() : '';
    const parts = [recipient, subj].filter(Boolean);
    if (parts.length > 0) {
      const cleaned = parts.join(' — ').replace(/\baim-[a-z0-9-]+\b/gi, '[message]');
      return clip(scrub(cleaned, redactor), 90);
    }
  }

  if (toolName === 'agent_archive_inbox') {
    const count = Array.isArray(args.messageIds) ? args.messageIds.length : 0;
    return count > 0 ? `${count} message${count === 1 ? '' : 's'}` : null;
  }

  if (toolName === 'channel_post_message' || toolName === 'channel_read_messages') {
    const ch =
      (typeof args.channelSlug === 'string' && args.channelSlug.trim()) ||
      (typeof args.channelName === 'string' && args.channelName.trim()) ||
      (typeof args.channel === 'string' && args.channel.trim()) ||
      (typeof args.channelId === 'string' && args.channelId.trim()) ||
      '';
    if (ch) return clip(scrub(ch, redactor), 90);
  }

  const candidates: Array<unknown> = [
    args.path,
    args.relPath,
    args.filePath,
    args.filename,
    args.skillName,
    args.url,
    args.command,
    args.cmd,
    args.app,
    args.query,
    args.pattern,
    args.selector,
    args.ref,
    args.handle,
    args.toAgentName,
    args.toAgentSlug,
    args.fromAgent,
    args.subject,
    args.toolSlug,
    args.toolkitSlug,
    args.name,
    args.title,
    args.windowId,
    args.keys,
    args.tableSlug,
    args.dashboardSlug,
    args.widgetId,
    args.reportId,
    args.routineId,
    args.tabId,
    args.channelSlug,
    args.slug,
  ];

  for (const raw of candidates) {
    if (typeof raw === 'string' && raw.trim()) {
      const trimmed = raw.trim();
      if (/^aim-[a-z0-9-]+$/i.test(trimmed)) continue;
      const sanitized = trimmed.replace(/\baim-[a-z0-9-]+\b/gi, '[message]');
      return clip(scrub(sanitized, redactor), 90);
    }
  }

  if (typeof args.x === 'number' && typeof args.y === 'number') {
    return `(${Math.round(args.x)}, ${Math.round(args.y)})`;
  }

  if (toolName === 'memory_save' && typeof args.content === 'string') {
    return clip(scrub(args.content, redactor), 80);
  }

  return null;
}

export function summarizeReasoningPlain(text: string, redactor?: SecretRedactor): string {
  const cleaned = scrub(text, redactor).replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'Thinking through the next step';
  const firstSentence = cleaned.match(/^.{1,140}?[.!?](?:\s|$)/);
  if (firstSentence) return firstSentence[0].trim();
  return clip(cleaned, 140);
}

export function truncateActivityOutput(text: string, maxChars = 24_000): string {
  if (!text) return '';
  if (text.length <= maxChars) return text;
  const omitted = text.length - maxChars;
  return `${text.slice(0, maxChars)}\n… [truncated ${omitted} characters]`;
}

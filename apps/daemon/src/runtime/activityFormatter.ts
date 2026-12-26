import { redactSensitiveText, type SecretRedactor } from '../vault/secretRedactor.js';

const TOOL_LABELS: Record<string, string> = {
  workspace_read_file: 'Read file',
  workspace_write_file: 'Write file',
  workspace_list_files: 'List files',
  workspace_delete_file: 'Delete file',
  workspace_search: 'Search files',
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
  vault_list_items: 'List vault items',
  vault_fill_login: 'Fill login',
  vault_fill_totp: 'Fill 2FA code',
  vault_fill_card: 'Fill payment card',
  vault_fill_contact: 'Fill contact info',
  vault_request_item: 'Request vault item',
  desktop_start_engine: 'Start container engine',
  desktop_exec: 'Run desktop command',
  desktop_screenshot: 'Capture desktop',
  desktop_open_file: 'Open desktop file',
  desktop_click: 'Click desktop',
  desktop_type: 'Type on desktop',
  desktop_hotkey: 'Press hotkey',
  desktop_request_takeover: 'Request desktop takeover',
  feedback_submit_report: 'File bug / feature report',
  feedback_list_reports: 'List feedback reports',
  memory_search: 'Search memory',
  memory_save: 'Save memory',
  memory_update: 'Update memory',
  memory_delete: 'Delete memory',
  memory_forget: 'Forget memory',
  delegate_task: 'Delegate task',
  create_agent: 'Create agent',
  dashboard_list: 'List dashboards',
  dashboard_get: 'Read dashboard',
  dashboard_create: 'Create dashboard',
  dashboard_upsert_widget: 'Update widget',
  dashboard_delete_widget: 'Remove widget',
  table_query: 'Query table',
  table_create: 'Create table',
  table_update_schema: 'Update table schema',
  table_upsert_row: 'Upsert table row',
  table_delete_row: 'Delete table row',
  table_insert: 'Insert table row',
  table_update: 'Update table row',
  table_delete: 'Delete table',
  report_quiet_exit: 'Quiet exit',
  send_message: 'Send message',
  update_settings: 'Update settings',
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
  if (lower.includes('read') || lower.includes('cat')) return 'Read file';
  if (lower.includes('write') || lower.includes('edit')) return 'Write file';
  if (lower.includes('shell') || lower.includes('exec') || lower.includes('command')) return 'Run shell';
  if (lower.includes('search') || lower.includes('grep') || lower.includes('find')) return 'Search';
  if (lower.includes('browse') || lower.includes('navigate') || lower.includes('fetch')) return 'Browse page';

  const words = toolName.replace(/[._-]+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : 'Run tool';
}

export function summarizeToolTarget(
  toolName: string,
  args: Record<string, unknown>,
  redactor?: SecretRedactor,
): string | null {
  const candidates: Array<unknown> = [
    args.path,
    args.relPath,
    args.filePath,
    args.filename,
    args.url,
    args.command,
    args.cmd,
    args.query,
    args.pattern,
    args.selector,
    args.ref,
    args.handle,
    args.toAgentSlug,
    args.name,
    args.title,
    args.keys,
    args.tableSlug,
    args.dashboardSlug,
    args.slug,
  ];

  for (const raw of candidates) {
    if (typeof raw === 'string' && raw.trim()) {
      return clip(scrub(raw.trim(), redactor), 90);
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

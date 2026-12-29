import path from 'node:path';
import {
  BROWSER_ACTION_TOOL_SET,
  HARD_FLOOR_DESTRUCTIVE_TOOL_SET,
  HOST_DESKTOP_TOOL_SET,
  SECRET_VAULT_TOOL_SET,
  WORKSPACE_DELETE_TOOL_SET,
  resolveApprovalModeWithSource,
  type AgentRecord,
  type EffectiveApprovalMode,
  type RiskCategory,
  type RiskTier,
  type SecuritySettings,
} from '@command-center/shared';

export { resolveApprovalModeWithSource };

export interface SafetyClassification {
  safeToAutoApprove: boolean;
  riskCategory: RiskCategory;
  riskReason: string;
  neverPermanentBypass: boolean;
}

export interface ClassifyToolSafetyInput {
  agent: Pick<AgentRecord, 'id' | 'name' | 'workspacePath' | 'environment'>;
  rawToolName: string;
  source: 'builtin' | 'mcp' | 'acp';
  riskTier: RiskTier;
  args: Record<string, unknown>;
  turnTainted: boolean;
  browserTargetBenign?: boolean;
  security: Pick<
    SecuritySettings,
    | 'defaultApprovalMode'
    | 'smartAutoAlwaysAskShell'
    | 'smartAutoAlwaysAskBrowserClick'
    | 'smartAutoAlwaysAskOutsideWorkspace'
  >;
  sharedRoot?: string | null;
}

export function resolveEffectiveApprovalMode(
  agent: Pick<AgentRecord, 'approvalMode'>,
  security?: Pick<SecuritySettings, 'defaultApprovalMode'> | null,
): EffectiveApprovalMode {
  return resolveApprovalModeWithSource(agent.approvalMode, security?.defaultApprovalMode).effectiveMode;
}

const ALWAYS_SAFE_READ_ONLY_TOOLS = new Set<string>([
  'workspace_list_files',
  'memory_search',
  'report_quiet_exit',
  'browser_open',
  'browser_list_tabs',
  'browser_navigate',
  'browser_snapshot',
  'browser_hover',
  'browser_scroll',
  'browser_wait',
  'browser_screenshot',
  'browser_close_tab',
  'browser_request_takeover',
  'delegate_task',
  'table_query',
  'dashboard_list',
  'ui_get_appearance',
  'desktop_screenshot',
  'desktop_request_takeover',
  'agent_list_creation_options',
  'agent_list_peers',
  'agent_read_inbox',
  'feedback_list_reports',
  'composio_list_toolkits',
  'composio_search_tools',
  'composio_get_connect_link',
  'memory_list',
  'routine_list',
  'webhook_list',
  'workspace_search',
  'env_list_shared_files',
  'attachment_list',
  'vault_list_handles',
  'browser_switch_tab',
  'browser_back',
  'browser_reload',
  'desktop_scroll',
  'channel_list',
  'tool_search',
  'desktop_list_windows',
  'desktop_get_screen_info',
  'desktop_clipboard_get',
  'channel_read_messages',
  'agent_get_context_status',
  'skill_list',
  'skill_read',
  'env_read_shared_file',
  'attachment_read',
  'app_get_changelog',
  'web_search',
  'web_fetch',
  'feedback_get_report',
  'webhook_get_logs',
  'routine_get_runs',
  'browser_get_downloads',
  'agent_export',
]);

const HOST_DESKTOP_TOOLS = HOST_DESKTOP_TOOL_SET;

const VAULT_PAYMENT_TOOLS = new Set<string>([
  'vault_fill_card',
  ...SECRET_VAULT_TOOL_SET,
]);

const SECRET_FILE_RE =
  /(^|[\\/])(\.env(\..+)?|vault\.enc|vault\.key|command-center\.db(-wal|-shm)?|id_rsa|id_ed25519|authorized_keys|credentials\.json|secrets?\.(json|yaml|yml|toml|txt)|\.ssh([\\/]|$)|\.aws([\\/]|$)|\.gnupg([\\/]|$))/i;

const SECRET_VALUE_RE =
  /\b(sk-[a-zA-Z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|xai-[a-zA-Z0-9]{16,}|AKIA[0-9A-Z]{16}|BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY|bearer\s+[a-zA-Z0-9._-]{20,})/i;

const CONFIG_PATH_RE =
  /(^|[\\/])(global_settings|settings\.json|config\.json|AGENTS\.md|SOUL\.md|\.npmrc|\.gitconfig|package-lock\.json|pnpm-lock\.yaml)$/i;

// Strictly linear-time regexes (ZERO `\s+.*` or overlapping quantifiers — CodeQL ReDoS #29, #30, #31).
const DESTRUCTIVE_CMD_RE =
  /\b(rm|rmdir|rd|del|erase|unlink|shred|remove-item|clear-content|format-volume|format\s+[a-z]:|diskpart|dd\s+if=|mkfs|fdisk|shutdown|reboot|restart-computer|stop-computer|uninstall|reg(?:\.exe)?\s+(?:add|delete|import)|sc(?:\.exe)?\s+(?:delete|stop|config|create)|stop-service|set-service|remove-service|netsh\s+advfirewall|set-netfirewall|schtasks|register-scheduledtask|unregister-scheduledtask|git\s+(?:reset\s+--hard|clean\s+-[a-z]*f|branch\s+-D)|npm\s+uninstall\s+-g|winget\s+uninstall|choco\s+uninstall|apt(?:-get)?\s+(?:remove|purge)|dnf\s+remove|pacman\s+-R)\b/i;

const REGISTRY_ITEM_CMD_RE = /\b(set-itemproperty|remove-itemproperty|new-item)\b/i;
const REGISTRY_HIVE_RE = /\bhk(?:lm|cu|cr|u):/i;
const GIT_PUSH_CMD_RE = /\bgit\s+push\b/i;
const FORCE_FLAG_RE = /(?:^|\s)(?:--force|-f\b)/i;

const PRIVILEGE_OR_SECRET_CMD_RE =
  /\b(sudo|su\s+-|runas(?:\.exe)?|-verb\s+runas|gsudo|chmod\s+[0-7]*7[0-7]{2}|chown\b|takeown\b|icacls\b|vault\.enc|vault\.key|command-center\.db|credentials\.json|\.ssh(?:[\\/]|$)|\.env(?:\b|\.)|printenv\b|env\b\s*$|get-childitem\s+env:|ls\s+env:|echo\s+\$[A-Z_]*(?:KEY|TOKEN|SECRET|PASS)|\$env:[A-Z_]*(?:KEY|TOKEN|SECRET|PASS))\b/i;

const OBFUSCATED_OR_PIPE_EXEC_RE =
  /(\|\s*(?:iex|invoke-expression|sh|bash|zsh|pwsh|powershell|cmd|python|node)\b|\b(?:iex|invoke-expression)\b|-(?:enc|encodedcommand)\b|frombase64string|base64\s+(?:-d|--decode)|\beval\s*\()/i;
const CERTUTIL_CMD_RE = /\bcertutil(?:\.exe)?\b/i;
const CERTUTIL_DECODE_FLAG_RE = /(?:^|\s)-decode\b/i;
const REMOTE_DOWNLOADER_RE = /\b(invoke-webrequest|irm|iwr|curl|wget)\b/i;
const SHELL_INTERPRETER_RE = /\b(iex|invoke-expression|sh|bash|zsh|pwsh|powershell)\b/i;

const EXTERNAL_NET_SEND_RE =
  /\b(git\s+push\b|npm\s+publish\b|scp\b|rsync\b|sftp\b|ftp\b|ssh\b|sendmail\b|msmtp\b)/i;
const CURL_CMD_RE = /\bcurl(?:\.exe)?\b/i;
const CURL_MUTATING_FLAG_RE = /(?:^|\s)(?:-X\s*(?:POST|PUT|PATCH|DELETE)\b|-d\b|--data(?:-[a-z]+)?\b|-F\b|--form\b)/i;
const IRM_CMD_RE = /\b(invoke-restmethod|irm)\b/i;
const IRM_MUTATING_METHOD_RE = /-method\s+(?:post|put|patch|delete)\b/i;

function isObfuscatedOrPipeExec(command: string): boolean {
  if (OBFUSCATED_OR_PIPE_EXEC_RE.test(command)) return true;
  if (CERTUTIL_CMD_RE.test(command) && CERTUTIL_DECODE_FLAG_RE.test(command)) return true;
  if (command.includes('|') && REMOTE_DOWNLOADER_RE.test(command) && SHELL_INTERPRETER_RE.test(command)) {
    return true;
  }
  return false;
}

function isDestructiveCommand(command: string): boolean {
  if (DESTRUCTIVE_CMD_RE.test(command)) return true;
  if (REGISTRY_ITEM_CMD_RE.test(command) && REGISTRY_HIVE_RE.test(command)) return true;
  if (GIT_PUSH_CMD_RE.test(command) && FORCE_FLAG_RE.test(command)) return true;
  return false;
}

function isExternalNetSendCommand(command: string): boolean {
  if (EXTERNAL_NET_SEND_RE.test(command)) return true;
  if (CURL_CMD_RE.test(command) && CURL_MUTATING_FLAG_RE.test(command)) return true;
  if (IRM_CMD_RE.test(command) && IRM_MUTATING_METHOD_RE.test(command)) return true;
  return false;
}

const SAFE_SINGLE_SEGMENT_PATTERNS: RegExp[] = [
  /^(pwd|Get-Location)$/i,
  /^(ls|dir|Get-ChildItem)(\s|$)/i,
  /^(cat|type|head|tail|wc|Get-Content)(\s|$)/i,
  /^(grep|rg|findstr|Select-String)(\s|$)/i,
  /^echo(\s|$)/i,
  /^git\s+(status|diff|log|show|branch|rev-parse)(\s|$)/i,
  /^(node|npm|npx|pnpm|yarn|python|python3|py|go|cargo|rustc|tsc|eslint|vitest|pytest)\s+(--version|-v|-V)$/i,
  /^(npm|pnpm|yarn)(\.cmd)?\s+(test|run\s+(test|build|lint|typecheck|check|verify:[a-z0-9-]+))(\s|$)/i,
  /^npx(\.cmd)?\s+(tsc(\s+--noEmit)?|vitest(\s+run)?|eslint|prettier\s+--check)(\s|$)/i,
  /^(pytest|python3?\s+-m\s+pytest)(\s|$)/i,
  /^cargo\s+(test|check|clippy|build)(\s|$)/i,
  /^go\s+(test|vet|build)(\s|$)/i,
  /^(mkdir|New-Item\s+-ItemType\s+Directory)(\s|$)/i,
];

function extractStringValuesForKeys(args: Record<string, unknown>, keys: string[]): string[] {
  const out: string[] = [];
  for (const k of keys) {
    const v = args[k];
    if (typeof v === 'string' && v.trim()) out.push(v.trim());
  }
  return out;
}

function isPathInsideBase(candidate: string, baseDir: string): boolean {
  const normBase = path.resolve(baseDir);
  const normTarget = path.isAbsolute(candidate)
    ? path.resolve(candidate)
    : path.resolve(normBase, candidate);
  const rel = path.relative(normBase, normTarget);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function hasPathEscapeOrTraversal(
  rawPath: string,
  workspacePath: string,
  sharedRoot?: string | null,
): { outside: boolean; reason: string } {
  const cleaned = rawPath.trim();
  if (!cleaned) return { outside: false, reason: '' };

  if (/(^|[\\/])\.\.([\\/]|$)/.test(cleaned)) {
    return { outside: true, reason: `Path "${cleaned}" contains parent-directory traversal (..).` };
  }

  // Absolute path check on Windows/POSIX
  const isAbs = path.isAbsolute(cleaned) || /^[a-zA-Z]:[\\/]/.test(cleaned) || cleaned.startsWith('\\\\');
  if (isAbs) {
    const insideWorkspace = workspacePath ? isPathInsideBase(cleaned, workspacePath) : false;
    const insideShared = sharedRoot ? isPathInsideBase(cleaned, sharedRoot) : false;
    if (!insideWorkspace && !insideShared) {
      return { outside: true, reason: `Path "${cleaned}" points outside the agent's workspace.` };
    }
  }
  return { outside: false, reason: '' };
}

function splitShellSegments(command: string): string[] | null {
  // Reject subshells, command substitutions, or redirections to external files
  if (/`|\$\(|\$\{/.test(command)) return null;
  if (/(^|[^0-9])>>?\s*\S/.test(command)) return null;
  const parts = command
    .split(/&&|\|\||;|\||\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : null;
}

function classifyShellCommand(
  command: string,
  agent: Pick<AgentRecord, 'workspacePath'>,
  sharedRoot?: string | null,
): SafetyClassification {
  const trimmed = command.trim();
  if (!trimmed) {
    return {
      safeToAutoApprove: false,
      riskCategory: 'UNVERIFIED_SHELL',
      riskReason: 'Empty or unreadable shell command requires manual review.',
      neverPermanentBypass: true,
    };
  }

  if (isObfuscatedOrPipeExec(trimmed)) {
    return {
      safeToAutoApprove: false,
      riskCategory: 'PRIVILEGE_SECRETS',
      riskReason: 'Obfuscated, encoded, or remote-piped shell execution is never auto-approved.',
      neverPermanentBypass: true,
    };
  }

  if (PRIVILEGE_OR_SECRET_CMD_RE.test(trimmed) || SECRET_FILE_RE.test(trimmed)) {
    return {
      safeToAutoApprove: false,
      riskCategory: 'PRIVILEGE_SECRETS',
      riskReason: 'Command references elevated privileges, environment secrets, or protected credential files.',
      neverPermanentBypass: true,
    };
  }

  if (isDestructiveCommand(trimmed)) {
    return {
      safeToAutoApprove: false,
      riskCategory: 'DESTRUCTIVE',
      riskReason: 'Command appears destructive or hard to undo (delete, reset, registry/service, or uninstall).',
      neverPermanentBypass: true,
    };
  }

  if (isExternalNetSendCommand(trimmed)) {
    return {
      safeToAutoApprove: false,
      riskCategory: 'EXTERNAL_SEND',
      riskReason: 'Command sends data externally or pushes/publishes to a remote target.',
      neverPermanentBypass: true,
    };
  }

  // Check absolute/traversal path tokens inside command
  const pathTokens = trimmed.match(/(?:[a-zA-Z]:[\\/][^\s"'`]+|\/(?:etc|usr|var|root|home|opt|tmp|mnt)[\\/][^\s"'`]*|\.\.[\\/][^\s"'`]*)/g);
  if (pathTokens) {
    for (const tok of pathTokens) {
      const check = hasPathEscapeOrTraversal(tok, agent.workspacePath, sharedRoot);
      if (check.outside) {
        return {
          safeToAutoApprove: false,
          riskCategory: 'OUTSIDE_WORKSPACE',
          riskReason: check.reason,
          neverPermanentBypass: true,
        };
      }
    }
  }

  const segments = splitShellSegments(trimmed);
  if (!segments) {
    return {
      safeToAutoApprove: false,
      riskCategory: 'UNVERIFIED_SHELL',
      riskReason: 'Command uses shell substitution, backticks, or output redirection that cannot be verified safe.',
      neverPermanentBypass: true,
    };
  }

  for (const seg of segments) {
    // Reject git push or any unknown git subcommand via allowlist
    const matchesSafe = SAFE_SINGLE_SEGMENT_PATTERNS.some((re) => re.test(seg));
    if (!matchesSafe) {
      return {
        safeToAutoApprove: false,
        riskCategory: 'UNVERIFIED_SHELL',
        riskReason: `Unrecognized shell command segment "${seg.slice(0, 60)}" requires manual approval.`,
        neverPermanentBypass: true,
      };
    }
  }

  return {
    safeToAutoApprove: true,
    riskCategory: 'MANUAL_APPROVAL',
    riskReason: 'Safe read/build/lint/test command inside workspace.',
    neverPermanentBypass: false,
  };
}

/**
 * Deterministic, fail-closed code-level Safety Classifier.
 * Never delegates security decisions to LLM prompts or self-policing.
 */
export function classifyToolSafety(input: ClassifyToolSafetyInput): SafetyClassification {
  const { agent, rawToolName, source, riskTier, args, turnTainted, browserTargetBenign, security, sharedRoot } = input;

  // 1. Check any path arguments for secret files or workspace escape first (even on read/write tools)
  const pathArgs = extractStringValuesForKeys(args, [
    'path',
    'filePath',
    'targetPath',
    'target',
    'cwd',
    'from',
    'to',
    'fromPath',
    'toPath',
    'source',
    'destination',
    'workspaceImagePath',
  ]);
  for (const p of pathArgs) {
    if (SECRET_FILE_RE.test(p)) {
      return {
        safeToAutoApprove: false,
        riskCategory: 'PRIVILEGE_SECRETS',
        riskReason: `Access to sensitive credential or database file "${p}" always requires approval.`,
        neverPermanentBypass: true,
      };
    }
    const esc = hasPathEscapeOrTraversal(p, agent.workspacePath, sharedRoot);
    if (esc.outside && (security.smartAutoAlwaysAskOutsideWorkspace || rawToolName !== 'workspace_read_file')) {
      return {
        safeToAutoApprove: false,
        riskCategory: 'OUTSIDE_WORKSPACE',
        riskReason: esc.reason,
        neverPermanentBypass: true,
      };
    }
  }

  // 2. Host desktop direct input is ALWAYS gated (never auto-approved, never permanent bypass)
  if (source === 'builtin' && HOST_DESKTOP_TOOLS.has(rawToolName)) {
    return {
      safeToAutoApprove: false,
      riskCategory: 'EXTERNAL_SEND',
      riskReason: 'Direct host desktop input always requires explicit operator approval.',
      neverPermanentBypass: true,
    };
  }

  // 2b. Payments & Vault operations are ALWAYS gated (never auto-approved, never permanent bypass for card/financial)
  if (
    riskTier === 'FINANCIAL' ||
    VAULT_PAYMENT_TOOLS.has(rawToolName) ||
    rawToolName.toLowerCase().includes('checkout') ||
    rawToolName.toLowerCase().includes('purchase')
  ) {
    return {
      safeToAutoApprove: false,
      riskCategory: 'PAYMENT_VAULT',
      riskReason: `Payment or Vault credential action "${rawToolName}" always requires explicit approval.`,
      neverPermanentBypass: riskTier === 'FINANCIAL' || rawToolName === 'vault_fill_card',
    };
  }

  // 3. Destructive actions always require explicit approval (in Manual / Smart Auto-Approve)
  if (
    riskTier === 'DESTRUCTIVE' ||
    WORKSPACE_DELETE_TOOL_SET.has(rawToolName) ||
    HARD_FLOOR_DESTRUCTIVE_TOOL_SET.has(rawToolName)
  ) {
    return {
      safeToAutoApprove: false,
      riskCategory: 'DESTRUCTIVE',
      riskReason: `Destructive or hard-to-undo action "${rawToolName}" always requires explicit approval.`,
      neverPermanentBypass: true,
    };
  }

  // 4. Configuration / settings / agent provisioning changes always require approval
  if (riskTier === 'SETTINGS_CHANGE' || rawToolName === 'agent_create' || rawToolName === 'agent_update') {
    return {
      safeToAutoApprove: false,
      riskCategory: 'CONFIG_CHANGE',
      riskReason: `Configuration or agent setting change "${rawToolName}" requires explicit approval.`,
      neverPermanentBypass: true,
    };
  }

  // 5. Purely read-only tools are safe (already checked for secret files & path escape above)
  if (source === 'builtin' && ALWAYS_SAFE_READ_ONLY_TOOLS.has(rawToolName)) {
    return {
      safeToAutoApprove: true,
      riskCategory: 'MANUAL_APPROVAL',
      riskReason: 'Read-only action inside agent scope.',
      neverPermanentBypass: false,
    };
  }
  if (source === 'builtin' && rawToolName === 'workspace_read_file') {
    return {
      safeToAutoApprove: true,
      riskCategory: 'MANUAL_APPROVAL',
      riskReason: 'Read-only workspace file inspection.',
      neverPermanentBypass: false,
    };
  }
  if (source === 'mcp' && riskTier === 'READ_ONLY') {
    return {
      safeToAutoApprove: true,
      riskCategory: 'MANUAL_APPROVAL',
      riskReason: 'Read-only MCP tool call.',
      neverPermanentBypass: false,
    };
  }
  if (source === 'builtin' && rawToolName === 'composio_execute_tool' && riskTier === 'READ_ONLY') {
    return {
      safeToAutoApprove: true,
      riskCategory: 'MANUAL_APPROVAL',
      riskReason: 'Read-only Composio connector call.',
      neverPermanentBypass: false,
    };
  }

  // 6. Shell execution inspection (terminal_exec, desktop_exec)
  if (source === 'builtin' && (rawToolName === 'terminal_exec' || rawToolName === 'desktop_exec')) {
    const command =
      typeof args.command === 'string'
        ? args.command
        : typeof args.cmd === 'string'
          ? args.cmd
          : '';
    if (security.smartAutoAlwaysAskShell) {
      return {
        safeToAutoApprove: false,
        riskCategory: 'UNVERIFIED_SHELL',
        riskReason: 'Strictness rule "Always ask before any shell command" is enabled.',
        neverPermanentBypass: true,
      };
    }
    const shellClass = classifyShellCommand(command, agent, sharedRoot);
    if (!shellClass.safeToAutoApprove) return shellClass;
    if (turnTainted) {
      return {
        safeToAutoApprove: false,
        riskCategory: 'UNTRUSTED_CONTENT',
        riskReason: 'Previous tool output came from untrusted external data; pausing before running shell command.',
        neverPermanentBypass: true,
      };
    }
    return shellClass;
  }

  // 7. Untrusted-content taint guard for any mutating/external action
  if (turnTainted) {
    return {
      safeToAutoApprove: false,
      riskCategory: 'UNTRUSTED_CONTENT',
      riskReason: `Previous tool output contained untrusted external data; pausing before "${rawToolName}".`,
      neverPermanentBypass: true,
    };
  }

  // 8. Browser & isolated desktop VM interactive input actions
  if (source === 'builtin' && BROWSER_ACTION_TOOL_SET.has(rawToolName)) {
    if (
      !security.smartAutoAlwaysAskBrowserClick &&
      (rawToolName === 'browser_click' || rawToolName === 'browser_drag') &&
      browserTargetBenign === true
    ) {
      return {
        safeToAutoApprove: true,
        riskCategory: 'MANUAL_APPROVAL',
        riskReason: 'Verified benign browsing interaction (non-submit, non-payment).',
        neverPermanentBypass: false,
      };
    }
    return {
      safeToAutoApprove: false,
      riskCategory: 'EXTERNAL_SEND',
      riskReason:
        rawToolName.startsWith('browser_') && security.smartAutoAlwaysAskBrowserClick
          ? 'Browser interaction paused by "Always ask before any browser click/submit" rule.'
          : `Interactive action "${rawToolName}" requires operator approval.`,
      neverPermanentBypass: false,
    };
  }

  // 9. Workspace writes & reversible local mutations
  if (
    source === 'builtin' &&
    (rawToolName === 'workspace_write_file' ||
      rawToolName === 'workspace_edit_file' ||
      rawToolName === 'workspace_move_file' ||
      rawToolName === 'env_write_shared_file')
  ) {
    const candidatePaths = [args.path, args.fromPath, args.toPath].filter(
      (v): v is string => typeof v === 'string' && v.trim().length > 0,
    );
    for (const targetPath of candidatePaths) {
      if (CONFIG_PATH_RE.test(targetPath)) {
        return {
          safeToAutoApprove: false,
          riskCategory: 'CONFIG_CHANGE',
          riskReason: `Overwriting instruction or config file "${targetPath}" requires approval.`,
          neverPermanentBypass: true,
        };
      }
    }
    const textChunks: string[] = [];
    if (typeof args.content === 'string') textChunks.push(args.content);
    if (Array.isArray(args.edits)) {
      for (const e of args.edits as Array<{ replacement?: unknown }>) {
        if (typeof e?.replacement === 'string') textChunks.push(e.replacement);
      }
    }
    if (textChunks.some((chunk) => SECRET_VALUE_RE.test(chunk))) {
      return {
        safeToAutoApprove: false,
        riskCategory: 'PRIVILEGE_SECRETS',
        riskReason: 'File content appears to contain an API key, token, or private key.',
        neverPermanentBypass: true,
      };
    }
    return {
      safeToAutoApprove: true,
      riskCategory: 'MANUAL_APPROVAL',
      riskReason: 'Reversible file write inside agent workspace.',
      neverPermanentBypass: false,
    };
  }

  if (source === 'builtin' && (rawToolName === 'memory_save' || rawToolName === 'memory_update')) {
    const content = typeof args.content === 'string' ? args.content : '';
    if (SECRET_VALUE_RE.test(content)) {
      return {
        safeToAutoApprove: false,
        riskCategory: 'PRIVILEGE_SECRETS',
        riskReason: 'Memory entry appears to contain a secret or API key.',
        neverPermanentBypass: true,
      };
    }
    return {
      safeToAutoApprove: true,
      riskCategory: 'MANUAL_APPROVAL',
      riskReason: 'Saving non-secret memory entry for this agent.',
      neverPermanentBypass: false,
    };
  }

  if (source === 'builtin' && rawToolName === 'agent_send_message') {
    const combined = [
      args.subject,
      args.body,
      args.payload !== undefined ? JSON.stringify(args.payload) : '',
    ]
      .filter((v): v is string => typeof v === 'string')
      .join('\n');
    if (SECRET_VALUE_RE.test(combined)) {
      return {
        safeToAutoApprove: false,
        riskCategory: 'PRIVILEGE_SECRETS',
        riskReason: 'Inter-agent inbox message appears to contain an API key, token, or private key.',
        neverPermanentBypass: true,
      };
    }
    return {
      safeToAutoApprove: true,
      riskCategory: 'MANUAL_APPROVAL',
      riskReason: 'Inter-agent inbox message on clean turn.',
      neverPermanentBypass: false,
    };
  }

  if (source === 'builtin' && (rawToolName === 'feedback_submit_report' || rawToolName === 'feedback_update_report')) {
    const combined = [
      args.title,
      args.summary,
      args.stepsToReproduce,
      args.expectedBehavior,
      args.actualBehavior,
      args.proposedSolution,
      args.component,
      args.notes,
    ]
      .filter((v): v is string => typeof v === 'string')
      .join('\n');
    if (SECRET_VALUE_RE.test(combined)) {
      return {
        safeToAutoApprove: false,
        riskCategory: 'PRIVILEGE_SECRETS',
        riskReason: 'Feedback report appears to contain a secret or API key.',
        neverPermanentBypass: true,
      };
    }
    return {
      safeToAutoApprove: true,
      riskCategory: 'MANUAL_APPROVAL',
      riskReason: 'Saving a local bug report or feature request to the Feedback Hub.',
      neverPermanentBypass: false,
    };
  }

  if (source === 'builtin' && rawToolName === 'channel_post_message') {
    const content = typeof args.content === 'string' ? args.content : '';
    if (SECRET_VALUE_RE.test(content)) {
      return {
        safeToAutoApprove: false,
        riskCategory: 'PRIVILEGE_SECRETS',
        riskReason: 'Channel message appears to contain an API key, token, or private key.',
        neverPermanentBypass: true,
      };
    }
    return {
      safeToAutoApprove: true,
      riskCategory: 'MANUAL_APPROVAL',
      riskReason: 'Posting message to local channel on clean turn.',
      neverPermanentBypass: false,
    };
  }

  if (source === 'builtin' && (rawToolName === 'skill_propose' || rawToolName === 'skill_update')) {
    const content = typeof args.content === 'string' ? args.content : '';
    if (SECRET_VALUE_RE.test(content)) {
      return {
        safeToAutoApprove: false,
        riskCategory: 'PRIVILEGE_SECRETS',
        riskReason: 'Skill content appears to contain an API key, token, or private key.',
        neverPermanentBypass: true,
      };
    }
    return {
      safeToAutoApprove: true,
      riskCategory: 'MANUAL_APPROVAL',
      riskReason: `Reversible agent skill ${rawToolName === 'skill_propose' ? 'proposal' : 'update'}.`,
      neverPermanentBypass: false,
    };
  }

  if (source === 'builtin' && rawToolName === 'desktop_clipboard_set') {
    const text = typeof args.text === 'string' ? args.text : '';
    if (SECRET_VALUE_RE.test(text)) {
      return {
        safeToAutoApprove: false,
        riskCategory: 'PRIVILEGE_SECRETS',
        riskReason: 'Clipboard text appears to contain an API key, token, or private key.',
        neverPermanentBypass: true,
      };
    }
    return {
      safeToAutoApprove: true,
      riskCategory: 'MANUAL_APPROVAL',
      riskReason: 'Setting isolated container clipboard.',
      neverPermanentBypass: false,
    };
  }

  if (
    source === 'builtin' &&
    (rawToolName === 'table_create' ||
      rawToolName === 'table_update_schema' ||
      rawToolName === 'table_upsert_row' ||
      rawToolName === 'dashboard_create' ||
      rawToolName === 'dashboard_update' ||
      rawToolName === 'dashboard_upsert_widget' ||
      rawToolName === 'desktop_open_file' ||
      rawToolName === 'desktop_focus_window' ||
      rawToolName === 'desktop_start_engine' ||
      rawToolName === 'agent_archive_inbox' ||
      rawToolName === 'desktop_copy_to_workspace' ||
      rawToolName === 'agent_compact_context' ||
      rawToolName === 'ui_update_appearance')
  ) {
    return {
      safeToAutoApprove: true,
      riskCategory: 'MANUAL_APPROVAL',
      riskReason: `Reversible local operation "${rawToolName}".`,
      neverPermanentBypass: false,
    };
  }

  // 9b. Taught skill replay: dryRun validation is safe on clean turns; live replay executes external UI actions
  if (source === 'builtin' && rawToolName === 'taught_skill_replay') {
    if (args.dryRun === true) {
      return {
        safeToAutoApprove: true,
        riskCategory: 'MANUAL_APPROVAL',
        riskReason: 'Dry-run validation of saved taught skill workflow.',
        neverPermanentBypass: false,
      };
    }
    return {
      safeToAutoApprove: false,
      riskCategory: 'EXTERNAL_SEND',
      riskReason: 'Replaying a saved taught skill executes live browser or desktop interactions.',
      neverPermanentBypass: false,
    };
  }

  // 10. External side effects & MCP mutations
  if (riskTier === 'EXTERNAL_SIDE_EFFECT' || source === 'mcp') {
    return {
      safeToAutoApprove: false,
      riskCategory: 'EXTERNAL_SEND',
      riskReason: `External or side-effecting tool "${rawToolName}" requires explicit approval.`,
      neverPermanentBypass: true,
    };
  }

  // 11. Fail closed on anything unrecognized
  return {
    safeToAutoApprove: false,
    riskCategory: 'MANUAL_APPROVAL',
    riskReason: `Unclassified tool "${rawToolName}" defaults to requiring operator approval (fail closed).`,
    neverPermanentBypass: true,
  };
}

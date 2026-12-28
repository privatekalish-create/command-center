import {
  AgentToolPolicySchema,
  normalizeAgentEnvironmentConfig,
  type AgentMcpBindingRecord,
  type AgentRecord,
  type AgentToolPolicy,
  type RiskCategory,
  type RiskTier,
  type SecuritySettings,
} from '@command-center/shared';
import { HARD_APPROVAL_TIERS } from './riskClassifier.js';
import { classifyToolSafety, resolveEffectiveApprovalMode } from './safetyClassifier.js';

export { resolveEffectiveApprovalMode };

export const DEFAULT_BUILTIN_TOOLS = [
  'workspace_list_files',
  'workspace_read_file',
  'workspace_write_file',
  'workspace_delete_file',
  'memory_search',
  'memory_save',
  'report_quiet_exit',
  'browser_open',
  'browser_list_tabs',
  'browser_navigate',
  'browser_snapshot',
  'browser_click',
  'browser_hover',
  'browser_drag',
  'browser_type',
  'browser_fill_fields',
  'browser_scroll',
  'browser_select',
  'browser_wait',
  'browser_screenshot',
  'browser_close_tab',
  'browser_vault_fill',
  'vault_fill_login',
  'vault_fill_totp',
  'vault_fill_card',
  'vault_fill_contact',
  'terminal_exec',
  'browser_request_takeover',
  'delegate_task',
  'table_query',
  'table_create',
  'table_update_schema',
  'table_upsert_row',
  'table_delete_row',
  'table_delete',
  'dashboard_list',
  'dashboard_create',
  'dashboard_upsert_widget',
  'dashboard_delete_widget',
  'ui_get_appearance',
  'ui_update_appearance',
  'desktop_start_engine',
  'desktop_screenshot',
  'desktop_open_file',
  'desktop_exec',
  'desktop_click',
  'desktop_type',
  'desktop_hotkey',
  'desktop_request_takeover',
  'agent_list_creation_options',
  'agent_create',
  'agent_list_peers',
  'agent_send_message',
  'agent_read_inbox',
  'feedback_submit_report',
  'feedback_list_reports',
  'composio_list_toolkits',
  'composio_search_tools',
  'composio_get_connect_link',
  'composio_execute_tool',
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
  'workspace_edit_file',
  'workspace_move_file',
  'env_list_shared_files',
  'env_read_shared_file',
  'env_write_shared_file',
  'attachment_list',
  'attachment_read',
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
  'tool_search',
  'desktop_list_windows',
  'desktop_get_screen_info',
  'desktop_clipboard_get',
  'desktop_focus_window',
  'desktop_clipboard_set',
  'desktop_launch_app',
  'channel_read_messages',
  'channel_post_message',
  'agent_archive_inbox',
  'agent_get_context_status',
  'skill_list',
  'skill_read',
  'skill_propose',
  'skill_update',
  'skill_delete',
  'table_sweep_scratch',
];

export const HOST_DESKTOP_TOOLS: ReadonlySet<string> = new Set<string>([
  'host_desktop_move',
  'host_desktop_click',
  'host_desktop_type',
  'host_desktop_hotkey',
]);

export const STANDING_GRANT_FORBIDDEN_TIERS: ReadonlySet<RiskTier> = new Set<RiskTier>([
  'FINANCIAL',
  'DESTRUCTIVE',
  'SETTINGS_CHANGE',
]);

export const STANDING_GRANT_FORBIDDEN_TOOLS: ReadonlySet<string> = new Set<string>([
  'vault_fill_card',
  'workspace_delete_file',
  'host_desktop_move',
  'host_desktop_click',
  'host_desktop_type',
  'host_desktop_hotkey',
]);

export const VAULT_LOGIN_GRANT_TOOLS: ReadonlySet<string> = new Set<string>([
  'vault_fill_login',
  'vault_fill_totp',
  'browser_vault_fill',
  'vault_fill_contact',
]);

export const BROWSER_INTERACTION_GRANT_TOOLS: ReadonlySet<string> = new Set<string>([
  'browser_click',
  'browser_type',
  'browser_fill_fields',
  'browser_select',
  'browser_drag',
]);

export function isStandingGrantEligible(toolName: string, riskTier: RiskTier): boolean {
  if (STANDING_GRANT_FORBIDDEN_TOOLS.has(toolName)) return false;
  if (STANDING_GRANT_FORBIDDEN_TIERS.has(riskTier)) return false;
  return true;
}

export function normalizeAgentToolPolicy(raw: Record<string, unknown> | undefined | null): AgentToolPolicy {
  const allowHostDesktopControl = Boolean(raw?.allowHostDesktopControl);
  const parsed = AgentToolPolicySchema.safeParse({
    allowedBuiltInTools: Array.isArray(raw?.allowedBuiltInTools) ? raw.allowedBuiltInTools : DEFAULT_BUILTIN_TOOLS,
    autoApproveWorkspaceWrites:
      typeof raw?.autoApproveWorkspaceWrites === 'boolean' ? raw.autoApproveWorkspaceWrites : false,
    autoApproveBenignBrowserClicks:
      typeof raw?.autoApproveBenignBrowserClicks === 'boolean' ? raw.autoApproveBenignBrowserClicks : false,
    allowHostDesktopControl,
    maxToolSteps:
      typeof raw?.maxToolSteps === 'number'
        ? Math.max(1, Math.min(100, Math.round(raw.maxToolSteps)))
        : 20,
    ...(raw?.contextCompaction && typeof raw.contextCompaction === 'object'
      ? { contextCompaction: raw.contextCompaction }
      : {}),
    ...(raw?.environment && typeof raw.environment === 'object' ? { environment: raw.environment } : {}),
  });
  if (parsed.success) return parsed.data;
  return {
    allowedBuiltInTools: [...DEFAULT_BUILTIN_TOOLS],
    autoApproveWorkspaceWrites: false,
    autoApproveBenignBrowserClicks: false,
    allowHostDesktopControl,
    maxToolSteps: 20,
  };
}

export type PolicyDecision =
  | {
      action: 'allow';
      reason: string;
      autoApproved?: boolean;
      riskCategory?: RiskCategory;
      riskReason?: string;
      neverPermanentBypass?: boolean;
    }
  | {
      action: 'require_approval';
      reason: string;
      autoApproved?: false;
      riskCategory: RiskCategory;
      riskReason: string;
      neverPermanentBypass: boolean;
    }
  | { action: 'deny'; reason: string };

export interface EvaluateToolCallInput {
  agent: AgentRecord;
  qualifiedToolName: string;
  rawToolName: string;
  source: 'builtin' | 'mcp' | 'acp';
  riskTier: RiskTier;
  mcpServerId?: string;
  serverAccountLabel?: string;
  binding?: AgentMcpBindingRecord | null;
  args: Record<string, unknown>;
  turnTainted: boolean;
  browserTargetBenign?: boolean;
  security?: Pick<
    SecuritySettings,
    | 'defaultApprovalMode'
    | 'smartAutoAlwaysAskShell'
    | 'smartAutoAlwaysAskBrowserClick'
    | 'smartAutoAlwaysAskOutsideWorkspace'
  >;
  feedbackSubmitMode?: 'auto' | 'manual';
  sharedRoot?: string | null;
}

const DEFAULT_SECURITY_POLICY: Pick<
  SecuritySettings,
  | 'defaultApprovalMode'
  | 'smartAutoAlwaysAskShell'
  | 'smartAutoAlwaysAskBrowserClick'
  | 'smartAutoAlwaysAskOutsideWorkspace'
> = {
  defaultApprovalMode: 'manual',
  smartAutoAlwaysAskShell: false,
  smartAutoAlwaysAskBrowserClick: true,
  smartAutoAlwaysAskOutsideWorkspace: true,
};

/**
 * Hard code-level policy engine. Never delegates security decisions to prompts.
 */
export function evaluateToolCall(input: EvaluateToolCallInput): PolicyDecision {
  const policy = normalizeAgentToolPolicy(input.agent.toolPolicy);
  const security = input.security ?? DEFAULT_SECURITY_POLICY;
  const effectiveMode = resolveEffectiveApprovalMode(input.agent, security);

  // 1. Strict allowlist checks
  if (input.source === 'builtin') {
    if (HOST_DESKTOP_TOOLS.has(input.rawToolName)) {
      if (input.agent.toolPolicy?.allowHostDesktopControl !== true) {
        return {
          action: 'deny',
          reason: `Tool "${input.rawToolName}" is denied because direct host desktop control is disabled for ${input.agent.name} (allowHostDesktopControl=false).`,
        };
      }
    } else if (!policy.allowedBuiltInTools.includes(input.rawToolName)) {
      return {
        action: 'deny',
        reason: `Tool "${input.rawToolName}" is not in ${input.agent.name}'s allowed built-in tool list.`,
      };
    }
    if (
      input.rawToolName.startsWith('desktop_') &&
      normalizeAgentEnvironmentConfig(input.agent.environment ?? input.agent.toolPolicy?.environment).mode !==
        'isolated_desktop'
    ) {
      return {
        action: 'deny',
        reason: `${input.rawToolName} is restricted to agents granted an isolated desktop VM.`,
      };
    }
  } else if (input.source === 'mcp') {
    if (!input.binding) {
      return {
        action: 'deny',
        reason: `Agent "${input.agent.name}" has no MCP binding for server "${input.mcpServerId ?? 'unknown'}".`,
      };
    }
    if (input.serverAccountLabel && input.binding.accountScope !== input.serverAccountLabel) {
      return {
        action: 'deny',
        reason: `Account scope mismatch: binding expects "${input.binding.accountScope}" but MCP server is scoped to "${input.serverAccountLabel}".`,
      };
    }
    if (!input.binding.allowedTools.includes(input.rawToolName)) {
      return {
        action: 'deny',
        reason: `MCP tool "${input.rawToolName}" is not allowed for ${input.agent.name} on account "${input.binding.accountScope}".`,
      };
    }
  }

  // 2. Deterministic fail-closed safety classification
  const safety = classifyToolSafety({
    agent: input.agent,
    rawToolName: input.rawToolName,
    source: input.source,
    riskTier: input.riskTier,
    args: input.args,
    turnTainted: input.turnTainted,
    browserTargetBenign: input.browserTargetBenign,
    security,
    sharedRoot: input.sharedRoot ?? null,
  });

  // 2b. Explicit per-tool approval override on MCP binding always pauses
  if (input.source === 'mcp' && input.binding?.requireApprovalOverrides?.[input.rawToolName] === true) {
    return {
      action: 'require_approval',
      reason: `Per-agent binding requires operator approval for "${input.rawToolName}".`,
      riskCategory: safety.safeToAutoApprove ? 'MANUAL_APPROVAL' : safety.riskCategory,
      riskReason: `Per-agent MCP binding requires operator approval for "${input.rawToolName}".`,
      neverPermanentBypass: safety.neverPermanentBypass,
    };
  }

  // 2c. Global Feedback GitHub Submission Mode (auto by default vs. manual Approval Card)
  if (input.source === 'builtin' && input.rawToolName === 'feedback_submit_report') {
    if (safety.riskCategory === 'PRIVILEGE_SECRETS' || input.turnTainted) {
      return {
        action: 'require_approval',
        reason: safety.riskReason,
        riskCategory: safety.riskCategory,
        riskReason: safety.riskReason,
        neverPermanentBypass: true,
      };
    }
    if ((input.feedbackSubmitMode ?? 'auto') === 'manual') {
      if (effectiveMode === 'unrestricted') {
        return {
          action: 'allow',
          autoApproved: true,
          riskCategory: 'MANUAL_APPROVAL',
          riskReason: 'Auto-approved (Unrestricted mode).',
          neverPermanentBypass: false,
          reason: 'Auto-approved (Unrestricted mode).',
        };
      }
      return {
        action: 'require_approval',
        reason: 'Feedback submission mode is set to Manual — approve this card to save and submit the report.',
        riskCategory: 'EXTERNAL_SEND',
        riskReason: 'Global Feedback GitHub Mode is Manual — operator Approval Card required before sending.',
        neverPermanentBypass: false,
      };
    }
    return {
      action: 'allow',
      autoApproved: true,
      riskCategory: 'MANUAL_APPROVAL',
      riskReason: 'Auto-approved by Global Feedback Auto-Submit setting.',
      neverPermanentBypass: false,
      reason: 'Auto-approved by Global Feedback Auto-Submit setting.',
    };
  }

  // 3. Unrestricted Mode: auto-run all allowed tools except payment cards / FINANCIAL, irreversible deletes, and host desktop input
  if (effectiveMode === 'unrestricted') {
    if (input.source === 'builtin' && HOST_DESKTOP_TOOLS.has(input.rawToolName)) {
      const reason =
        'Direct host desktop input always requires explicit operator approval even in Unrestricted mode.';
      return {
        action: 'require_approval',
        reason,
        riskCategory: 'EXTERNAL_SEND',
        riskReason: reason,
        neverPermanentBypass: true,
      };
    }
    if (input.riskTier === 'FINANCIAL' || input.rawToolName === 'vault_fill_card') {
      const reason = `Payment/Financial action "${input.rawToolName}" always requires Payment Approval even in Unrestricted mode.`;
      return {
        action: 'require_approval',
        reason,
        riskCategory: 'PAYMENT_VAULT',
        riskReason: reason,
        neverPermanentBypass: true,
      };
    }
    if (input.source === 'builtin' && (input.rawToolName === 'table_delete' || input.rawToolName === 'dashboard_delete')) {
      const reason =
        input.rawToolName === 'dashboard_delete'
          ? 'Permanently deleting a dashboard and all of its widgets always requires explicit operator approval.'
          : 'Permanently deleting a shared structured table and all of its rows always requires explicit operator approval.';
      return {
        action: 'require_approval',
        reason,
        riskCategory: 'DESTRUCTIVE',
        riskReason: reason,
        neverPermanentBypass: true,
      };
    }
    const isReadOnly =
      input.riskTier === 'READ_ONLY' &&
      input.rawToolName !== 'terminal_exec' &&
      input.rawToolName !== 'desktop_exec';
    return {
      action: 'allow',
      autoApproved: !isReadOnly,
      riskCategory: safety.riskCategory,
      riskReason: isReadOnly
        ? 'Allowed by read-only policy.'
        : 'Auto-approved (Unrestricted mode)',
      neverPermanentBypass: false,
      reason: isReadOnly
        ? 'Allowed by read-only policy.'
        : 'Auto-approved (Unrestricted mode).',
    };
  }

  // 4. Smart Auto-Approve Mode: auto-run safe reversible work, fail closed on unsafe rules
  if (effectiveMode === 'smart_auto') {
    if (safety.safeToAutoApprove) {
      // Distinguish pure read-only allowed vs mutating/shell auto_approved
      const isReadOnly =
        input.riskTier === 'READ_ONLY' &&
        input.rawToolName !== 'terminal_exec' &&
        input.rawToolName !== 'desktop_exec';
      return {
        action: 'allow',
        autoApproved: !isReadOnly,
        riskCategory: safety.riskCategory,
        riskReason: safety.riskReason,
        neverPermanentBypass: false,
        reason: isReadOnly
          ? 'Allowed by read-only policy.'
          : `Auto-approved (Smart Auto-Approve): ${safety.riskReason}`,
      };
    }
    return {
      action: 'require_approval',
      reason: safety.riskReason,
      riskCategory: safety.riskCategory,
      riskReason: safety.riskReason,
      neverPermanentBypass: safety.neverPermanentBypass,
    };
  }

  // 4. Manual Mode (default)
  // Optional per-agent auto-approve for verified benign browsing clicks/drags ONLY.
  // Never applies to FINANCIAL, DESTRUCTIVE, SETTINGS_CHANGE, form submits, Vault fills, or canvas clicks.
  if (
    input.source === 'builtin' &&
    (input.rawToolName === 'browser_click' || input.rawToolName === 'browser_drag') &&
    input.riskTier === 'EXTERNAL_SIDE_EFFECT' &&
    input.browserTargetBenign === true &&
    policy.autoApproveBenignBrowserClicks === true
  ) {
    return {
      action: 'allow',
      reason: `Allowed verified benign browser interaction (autoApproveBenignBrowserClicks is on for ${input.agent.name}).`,
    };
  }

  // Hard approval floor for risky tiers
  if (HARD_APPROVAL_TIERS.has(input.riskTier)) {
    const category = safety.safeToAutoApprove ? 'MANUAL_APPROVAL' : safety.riskCategory;
    const reason = safety.safeToAutoApprove
      ? `Manual approval mode: ${input.riskTier} action requires operator approval.`
      : safety.riskReason;
    return {
      action: 'require_approval',
      reason,
      riskCategory: category,
      riskReason: reason,
      neverPermanentBypass: safety.neverPermanentBypass,
    };
  }

  // Workspace write rules (tainted turns & unsafe classifications ALWAYS force approval)
  if (input.riskTier === 'WORKSPACE_WRITE') {
    if (input.turnTainted) {
      const reason = 'Turn contains untrusted external/file data (tainted); write requires operator approval.';
      return {
        action: 'require_approval',
        reason,
        riskCategory: 'UNTRUSTED_CONTENT',
        riskReason: reason,
        neverPermanentBypass: true,
      };
    }
    if (!safety.safeToAutoApprove) {
      return {
        action: 'require_approval',
        reason: safety.riskReason,
        riskCategory: safety.riskCategory,
        riskReason: safety.riskReason,
        neverPermanentBypass: safety.neverPermanentBypass,
      };
    }
    if (input.source === 'builtin' && input.rawToolName === 'ui_update_appearance') {
      return { action: 'allow', reason: 'Allowed UI appearance update on clean user-initiated turn.' };
    }
    if (!policy.autoApproveWorkspaceWrites) {
      const reason = `Manual approval mode: workspace write requires operator approval for ${input.agent.name}.`;
      return {
        action: 'require_approval',
        reason,
        riskCategory: 'MANUAL_APPROVAL',
        riskReason: reason,
        neverPermanentBypass: false,
      };
    }
    return { action: 'allow', reason: 'Allowed by workspace write policy (clean untainted turn).' };
  }

  // Safety check even on read-only tools if accessing secret files or outside workspace
  if (!safety.safeToAutoApprove) {
    return {
      action: 'require_approval',
      reason: safety.riskReason,
      riskCategory: safety.riskCategory,
      riskReason: safety.riskReason,
      neverPermanentBypass: safety.neverPermanentBypass,
    };
  }

  // Read-only tools allowed once allowlist & safety checks pass
  return { action: 'allow', reason: 'Allowed by read-only policy.' };
}

export function buildScopeSummary(params: {
  source: 'builtin' | 'mcp' | 'acp';
  rawToolName: string;
  riskTier: RiskTier;
  accountScope: string | null;
  args: Record<string, unknown>;
  reason: string;
}): string {
  const scopePart = params.accountScope ? ` [account: ${params.accountScope}]` : '';
  const targetHint =
    typeof params.args.tableSlug === 'string'
      ? ` table=${params.args.tableSlug}`
      : typeof params.args.name === 'string'
        ? ` name=${params.args.name}`
        : typeof params.args.path === 'string'
          ? ` path=${params.args.path}`
          : typeof params.args.to === 'string'
            ? ` to=${params.args.to}`
            : typeof params.args.amount !== 'undefined'
              ? ` amount=${String(params.args.amount)}`
              : '';
  return `${params.source.toUpperCase()} ${params.rawToolName}${scopePart}${targetHint} — ${params.reason}`;
}

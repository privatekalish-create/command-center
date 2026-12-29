import { z } from 'zod';
import type {
  AgentApprovalMode,
  EffectiveApprovalMode,
  RiskTier,
  SecuritySettings,
} from './types.js';

// ============================================================================
// Canonical Approval Action Classes & Tier Policy Matrix (#107, #111)
// ============================================================================

export const APPROVAL_ACTION_CLASSES = [
  'read_only',
  'workspace_write',
  'workspace_delete',
  'shell_exec',
  'browser_action',
  'external_network',
  'config_settings',
  'host_desktop',
  'secret_vault',
  'hard_floor_destructive',
] as const;

export const ApprovalActionClassSchema = z.enum(APPROVAL_ACTION_CLASSES);
export type ApprovalActionClass = z.infer<typeof ApprovalActionClassSchema>;

export const ApprovalGateDispositionSchema = z.enum(['auto', 'prompt', 'hard_prompt']);
export type ApprovalGateDisposition = z.infer<typeof ApprovalGateDispositionSchema>;

export const ApprovalPolicySourceSchema = z.enum(['global', 'override']);
export type ApprovalPolicySource = z.infer<typeof ApprovalPolicySourceSchema>;

export interface ApprovalTierActionRule {
  disposition: ApprovalGateDisposition;
  shortLabel: string;
  detail: string;
  /** True when standing grants are forbidden for this tier + action class. */
  neverPermanentBypass: boolean;
}

export interface ApprovalActionClassMeta {
  id: ApprovalActionClass;
  label: string;
  description: string;
  exampleTools: readonly string[];
  /** True when this action class remains explicitly gated even in `unrestricted`. */
  alwaysGated: boolean;
  tiers: Record<EffectiveApprovalMode, ApprovalTierActionRule>;
}

export interface ApprovalTierMeta {
  mode: EffectiveApprovalMode;
  label: string;
  shortLabel: string;
  /** Concise single-line option summary matching daemon enforcement 100%. */
  summary: string;
  /** Full operator-facing explanation of what auto-runs and what stays gated. */
  description: string;
  /** Explicit statement of hard security floors active in this tier. */
  hardFloorsNote: string;
  badgeTone: 'neutral' | 'success' | 'danger';
}

export interface ResolvedApprovalMode {
  configuredMode: AgentApprovalMode;
  effectiveMode: EffectiveApprovalMode;
  globalDefault: EffectiveApprovalMode;
  source: ApprovalPolicySource;
  sourceBadge: 'GLOBAL' | 'OVERRIDE';
  tierMeta: ApprovalTierMeta;
}

export interface ApprovalTierDiffRow {
  actionClass: ApprovalActionClass;
  label: string;
  description: string;
  alwaysGated: boolean;
  current: ApprovalTierActionRule;
  target: ApprovalTierActionRule;
  changed: boolean;
}

export interface ApprovalMatrixRowForTier {
  actionClass: ApprovalActionClass;
  label: string;
  description: string;
  exampleTools: readonly string[];
  alwaysGated: boolean;
  rule: ApprovalTierActionRule;
}

/**
 * Hard security floors that ALWAYS require explicit one-time operator approval
 * with zero permanent bypass — even in `unrestricted` mode (AGENTS.md invariant).
 */
export const HARD_FLOOR_DESTRUCTIVE_TOOLS = [
  'vault_fill_card',
  'dashboard_delete',
  'table_delete',
] as const;
export const HARD_FLOOR_DESTRUCTIVE_TOOL_SET: ReadonlySet<string> = new Set(
  HARD_FLOOR_DESTRUCTIVE_TOOLS,
);

/**
 * Opt-in direct host OS mouse/keyboard tools that ALWAYS require explicit
 * per-action operator approval even in `unrestricted` mode.
 */
export const HOST_DESKTOP_TOOL_NAMES = [
  'host_desktop_move',
  'host_desktop_click',
  'host_desktop_type',
  'host_desktop_hotkey',
] as const;
export const HOST_DESKTOP_TOOL_SET: ReadonlySet<string> = new Set(HOST_DESKTOP_TOOL_NAMES);

/**
 * Non-card Vault injection tools (Host-Only Vault: raw secrets never enter LLM context).
 */
export const SECRET_VAULT_TOOL_NAMES = [
  'vault_fill_login',
  'vault_fill_totp',
  'vault_fill_contact',
  'browser_vault_fill',
] as const;
export const SECRET_VAULT_TOOL_SET: ReadonlySet<string> = new Set(SECRET_VAULT_TOOL_NAMES);

export const SHELL_EXEC_TOOL_NAMES = ['terminal_exec', 'desktop_exec'] as const;
export const SHELL_EXEC_TOOL_SET: ReadonlySet<string> = new Set(SHELL_EXEC_TOOL_NAMES);

export const BROWSER_ACTION_TOOL_NAMES = [
  'browser_click',
  'browser_drag',
  'browser_type',
  'browser_fill_fields',
  'browser_select',
  'browser_press_key',
  'browser_upload_file',
  'browser_evaluate',
  'desktop_click',
  'desktop_double_click',
  'desktop_right_click',
  'desktop_drag',
  'desktop_type',
  'desktop_hotkey',
  'desktop_launch_app',
] as const;
export const BROWSER_ACTION_TOOL_SET: ReadonlySet<string> = new Set(BROWSER_ACTION_TOOL_NAMES);

export const WORKSPACE_DELETE_TOOL_NAMES = [
  'workspace_delete_file',
  'memory_delete',
  'routine_delete',
  'skill_delete',
  'dashboard_delete_widget',
  'table_delete_row',
  'table_sweep_scratch',
  'delete_chat',
  'webhook_delete',
  'channel_delete',
  'env_delete_shared_file',
  'agent_delete',
] as const;
export const WORKSPACE_DELETE_TOOL_SET: ReadonlySet<string> = new Set(WORKSPACE_DELETE_TOOL_NAMES);

export const READ_ONLY_TOOL_NAMES = [
  'web_fetch',
  'feedback_get_report',
  'webhook_get_logs',
  'routine_get_runs',
  'browser_get_downloads',
  'agent_export',
] as const;
export const READ_ONLY_TOOL_SET: ReadonlySet<string> = new Set(READ_ONLY_TOOL_NAMES);

export const WORKSPACE_WRITE_TOOL_NAMES = [
  'desktop_copy_to_workspace',
  'agent_compact_context',
] as const;
export const WORKSPACE_WRITE_TOOL_SET: ReadonlySet<string> = new Set(WORKSPACE_WRITE_TOOL_NAMES);

export const EXTERNAL_NETWORK_TOOL_NAMES = [
  'webhook_create',
  'webhook_update',
  'desktop_copy_from_workspace',
] as const;
export const EXTERNAL_NETWORK_TOOL_SET: ReadonlySet<string> = new Set(EXTERNAL_NETWORK_TOOL_NAMES);

export const CONFIG_SETTINGS_TOOL_NAMES = [
  'agent_create',
  'agent_update',
  'agent_import',
  'channel_create_room',
  'channel_update_members',
] as const;
export const CONFIG_SETTINGS_TOOL_SET: ReadonlySet<string> = new Set(CONFIG_SETTINGS_TOOL_NAMES);

export const APPROVAL_TIER_METADATA: Record<EffectiveApprovalMode, ApprovalTierMeta> = {
  manual: {
    mode: 'manual',
    label: 'Manual',
    shortLabel: 'Manual',
    summary: 'Ask before every mutating action, file write, delete, shell command, or external click',
    description:
      'Read-only inspections run automatically inside agent scope. Every workspace write, delete, shell command, browser interaction, external call, Vault fill, config change, host desktop input, and hard-floor action pauses for operator approval.',
    hardFloorsNote:
      'Payment cards (vault_fill_card), dashboard/table deletes, config changes, and host desktop input never allow standing bypass.',
    badgeTone: 'neutral',
  },
  smart_auto: {
    mode: 'smart_auto',
    label: 'Smart Auto-Approve',
    shortLabel: 'Auto-Approve (Safe)',
    summary:
      'Auto-run safe workspace writes & allowlisted shell; pause on deletes, secrets, external, config & tainted turns',
    description:
      'Automatically runs read-only queries, reversible local workspace writes, and allowlisted read/build/test shell commands on clean untainted turns. Pauses for deletes, unverified shell, browser submits, external sends, config changes, Vault fills, outside-workspace access, tainted turns, host desktop input, and hard security floors.',
    hardFloorsNote:
      'Strictness toggles (always ask shell / browser click / outside workspace), untrusted-content taint guards, and hard floors remain enforced.',
    badgeTone: 'success',
  },
  unrestricted: {
    mode: 'unrestricted',
    label: 'Full Auto',
    shortLabel: 'Full Auto',
    summary:
      'Auto-run allowed files, deletes, shell, browser, external & config; payment cards, dashboard/table deletes & host desktop stay gated',
    description:
      'Auto-runs allowed workspace writes/deletes, shell commands, browser interactions, external/MCP calls, non-card Vault fills, and config changes without prompting. Payment cards stay gated; Kill Switch & audit log stay active. Hard security floors — payment cards (vault_fill_card / FINANCIAL), dashboard_delete, table_delete, and direct host_desktop_* input — always require explicit approval.',
    hardFloorsNote:
      'Payment cards stay gated; Kill Switch & audit log stay active. Hard floors ALWAYS gated even in Full Auto: vault_fill_card (payment), dashboard_delete, table_delete, and host_desktop_* direct OS input.',
    badgeTone: 'danger',
  },
};

export const APPROVAL_POLICY_MATRIX: readonly ApprovalActionClassMeta[] = [
  {
    id: 'read_only',
    label: 'Read-Only Queries',
    description:
      'Inspecting workspace files, memory, shared tables, dashboards, browser snapshots, changelog, and web search inside agent scope.',
    exampleTools: [
      'workspace_read_file',
      'workspace_list_files',
      'memory_search',
      'table_query',
      'browser_snapshot',
      'web_search',
      'app_get_changelog',
    ],
    alwaysGated: false,
    tiers: {
      manual: {
        disposition: 'auto',
        shortLabel: 'Auto-run',
        detail: 'Runs automatically unless targeting secret files or escaping workspace.',
        neverPermanentBypass: false,
      },
      smart_auto: {
        disposition: 'auto',
        shortLabel: 'Auto-run',
        detail: 'Runs automatically unless targeting secret files or escaping workspace.',
        neverPermanentBypass: false,
      },
      unrestricted: {
        disposition: 'auto',
        shortLabel: 'Auto-run',
        detail: 'Runs automatically for all allowed read-only tools.',
        neverPermanentBypass: false,
      },
    },
  },
  {
    id: 'workspace_write',
    label: 'Workspace & Local Writes',
    description:
      'Creating or editing workspace files, memories, skills, shared table rows, dashboard widgets, and local channel/inbox posts.',
    exampleTools: [
      'workspace_write_file',
      'workspace_edit_file',
      'workspace_move_file',
      'memory_save',
      'table_upsert_row',
      'dashboard_upsert_widget',
      'skill_propose',
    ],
    alwaysGated: false,
    tiers: {
      manual: {
        disposition: 'prompt',
        shortLabel: 'Ask approval',
        detail: 'Pauses for approval unless per-agent autoApproveWorkspaceWrites is enabled on a clean turn.',
        neverPermanentBypass: false,
      },
      smart_auto: {
        disposition: 'auto',
        shortLabel: 'Auto-run (clean)',
        detail: 'Auto-runs reversible local writes on untainted turns; pauses if tainted, outside workspace, or leaking secrets.',
        neverPermanentBypass: false,
      },
      unrestricted: {
        disposition: 'auto',
        shortLabel: 'Auto-run',
        detail: 'Runs automatically without prompting (including on tainted turns).',
        neverPermanentBypass: false,
      },
    },
  },
  {
    id: 'workspace_delete',
    label: 'Deletes (Files, Rows, Widgets, Skills)',
    description:
      'Removing workspace files, memories, routines, skills, dashboard widgets, or table rows (excluding whole-dashboard/table hard floors).',
    exampleTools: [
      'workspace_delete_file',
      'memory_delete',
      'skill_delete',
      'routine_delete',
      'dashboard_delete_widget',
      'table_delete_row',
      'table_sweep_scratch',
    ],
    alwaysGated: false,
    tiers: {
      manual: {
        disposition: 'hard_prompt',
        shortLabel: 'Always ask',
        detail: 'Requires explicit one-time approval; standing bypass is forbidden.',
        neverPermanentBypass: true,
      },
      smart_auto: {
        disposition: 'hard_prompt',
        shortLabel: 'Always ask',
        detail: 'Destructive deletes always pause with no standing bypass.',
        neverPermanentBypass: true,
      },
      unrestricted: {
        disposition: 'auto',
        shortLabel: 'Auto-run',
        detail: 'Runs automatically in Full Auto mode (logged in audit trail).',
        neverPermanentBypass: false,
      },
    },
  },
  {
    id: 'shell_exec',
    label: 'Shell Commands',
    description: 'Running commands via terminal_exec or isolated VM desktop_exec.',
    exampleTools: ['terminal_exec', 'desktop_exec'],
    alwaysGated: false,
    tiers: {
      manual: {
        disposition: 'prompt',
        shortLabel: 'Ask approval',
        detail: 'Every shell command pauses for operator approval.',
        neverPermanentBypass: true,
      },
      smart_auto: {
        disposition: 'prompt',
        shortLabel: 'Safe allowlist / ask',
        detail:
          'Auto-runs allowlisted read/build/lint/test commands on clean turns unless "Always ask shell" is on; pauses on destructive, unverified, or tainted commands.',
        neverPermanentBypass: true,
      },
      unrestricted: {
        disposition: 'auto',
        shortLabel: 'Auto-run',
        detail: 'Runs allowed shell commands automatically without prompting.',
        neverPermanentBypass: false,
      },
    },
  },
  {
    id: 'browser_action',
    label: 'Browser & VM Input Actions',
    description:
      'Clicking, typing, filling forms, dragging, or pressing keys in the agent browser or isolated Linux desktop VM.',
    exampleTools: [
      'browser_click',
      'browser_type',
      'browser_fill_fields',
      'browser_select',
      'desktop_click',
      'desktop_type',
      'desktop_hotkey',
    ],
    alwaysGated: false,
    tiers: {
      manual: {
        disposition: 'prompt',
        shortLabel: 'Ask approval',
        detail: 'Pauses for approval before mutating clicks, typing, or form submissions.',
        neverPermanentBypass: false,
      },
      smart_auto: {
        disposition: 'prompt',
        shortLabel: 'Ask (default)',
        detail:
          'Pauses by default ("Always ask browser click"); auto-runs verified benign non-submit clicks only when that toggle is off.',
        neverPermanentBypass: false,
      },
      unrestricted: {
        disposition: 'auto',
        shortLabel: 'Auto-run',
        detail: 'Runs browser and isolated desktop VM input actions without prompting.',
        neverPermanentBypass: false,
      },
    },
  },
  {
    id: 'external_network',
    label: 'External Sends & Connectors',
    description:
      'External side-effecting calls, MCP server mutations, Composio tool executions, routines/webhooks, and external pushes.',
    exampleTools: ['composio_execute_tool', 'routine_create', 'routine_run', 'mcp:*'],
    alwaysGated: false,
    tiers: {
      manual: {
        disposition: 'prompt',
        shortLabel: 'Ask approval',
        detail: 'Requires approval before sending data or invoking side-effecting external connectors.',
        neverPermanentBypass: false,
      },
      smart_auto: {
        disposition: 'prompt',
        shortLabel: 'Ask approval',
        detail: 'Pauses before external sends, MCP mutations, and side-effecting connector calls.',
        neverPermanentBypass: true,
      },
      unrestricted: {
        disposition: 'auto',
        shortLabel: 'Auto-run',
        detail: 'Runs allowed external/MCP/Composio calls without prompting.',
        neverPermanentBypass: false,
      },
    },
  },
  {
    id: 'config_settings',
    label: 'Agent & System Config Changes',
    description:
      'Creating/updating agents, changing settings, or overwriting instruction/config files (AGENTS.md, SOUL.md, config.json).',
    exampleTools: ['agent_create', 'agent_update', 'workspace_write_file (AGENTS.md)'],
    alwaysGated: false,
    tiers: {
      manual: {
        disposition: 'hard_prompt',
        shortLabel: 'Always ask',
        detail: 'Requires explicit approval with no standing bypass.',
        neverPermanentBypass: true,
      },
      smart_auto: {
        disposition: 'hard_prompt',
        shortLabel: 'Always ask',
        detail: 'Config and agent provisioning changes always pause with no standing bypass.',
        neverPermanentBypass: true,
      },
      unrestricted: {
        disposition: 'auto',
        shortLabel: 'Auto-run',
        detail: 'Runs allowed config and agent updates automatically in Full Auto mode.',
        neverPermanentBypass: false,
      },
    },
  },
  {
    id: 'secret_vault',
    label: 'Vault Credential Fills (Non-Card)',
    description:
      'Injecting login passwords, TOTP codes, or contact fields from the Host-Only encrypted Vault (raw secrets never enter LLM context).',
    exampleTools: ['vault_fill_login', 'vault_fill_totp', 'vault_fill_contact', 'browser_vault_fill'],
    alwaysGated: false,
    tiers: {
      manual: {
        disposition: 'prompt',
        shortLabel: 'Ask approval',
        detail: 'Requires approval (or scoped standing grant for non-card Vault fills); secrets stay host-only.',
        neverPermanentBypass: false,
      },
      smart_auto: {
        disposition: 'prompt',
        shortLabel: 'Ask approval',
        detail: 'Pauses for Vault credential fills (scoped standing grant allowed for non-card logins); secrets stay host-only.',
        neverPermanentBypass: false,
      },
      unrestricted: {
        disposition: 'auto',
        shortLabel: 'Auto-run (host-only)',
        detail: 'Auto-fills allowed non-card Vault logins/TOTP/contacts directly on host without exposing secrets to the LLM.',
        neverPermanentBypass: false,
      },
    },
  },
  {
    id: 'host_desktop',
    label: 'Direct Host Desktop Input',
    description:
      'Opt-in direct mouse/keyboard control of the host OS (host_desktop_*). Disabled by default per agent.',
    exampleTools: ['host_desktop_move', 'host_desktop_click', 'host_desktop_type', 'host_desktop_hotkey'],
    alwaysGated: true,
    tiers: {
      manual: {
        disposition: 'hard_prompt',
        shortLabel: 'Hard gate',
        detail: 'Always requires explicit one-time approval; standing bypass is forbidden.',
        neverPermanentBypass: true,
      },
      smart_auto: {
        disposition: 'hard_prompt',
        shortLabel: 'Hard gate',
        detail: 'Always requires explicit one-time approval; standing bypass is forbidden.',
        neverPermanentBypass: true,
      },
      unrestricted: {
        disposition: 'hard_prompt',
        shortLabel: 'Hard gate (always)',
        detail: 'Remains explicitly gated even in Full Auto mode; no standing bypass.',
        neverPermanentBypass: true,
      },
    },
  },
  {
    id: 'hard_floor_destructive',
    label: 'Hard Security Floors (Payments & Whole-Asset Deletes)',
    description:
      'Irreversible whole-asset deletes and payment card actions: vault_fill_card (FINANCIAL), dashboard_delete, and table_delete.',
    exampleTools: ['vault_fill_card', 'dashboard_delete', 'table_delete'],
    alwaysGated: true,
    tiers: {
      manual: {
        disposition: 'hard_prompt',
        shortLabel: 'Hard gate',
        detail: 'Always requires explicit one-time approval; standing bypass is forbidden.',
        neverPermanentBypass: true,
      },
      smart_auto: {
        disposition: 'hard_prompt',
        shortLabel: 'Hard gate',
        detail: 'Always requires explicit one-time approval; standing bypass is forbidden.',
        neverPermanentBypass: true,
      },
      unrestricted: {
        disposition: 'hard_prompt',
        shortLabel: 'Hard gate (always)',
        detail:
          'Hard floor enforced even in Full Auto: vault_fill_card, dashboard_delete, and table_delete ALWAYS pause for explicit operator approval.',
        neverPermanentBypass: true,
      },
    },
  },
] as const;

export const APPROVAL_POLICY_BY_CLASS: Record<ApprovalActionClass, ApprovalActionClassMeta> =
  Object.fromEntries(APPROVAL_POLICY_MATRIX.map((entry) => [entry.id, entry])) as Record<
    ApprovalActionClass,
    ApprovalActionClassMeta
  >;

/**
 * Resolves an agent's effective approval tier alongside its policy source
 * (`GLOBAL` vs per-agent `OVERRIDE`) so daemon and UI agree 100%.
 */
export function resolveApprovalModeWithSource(
  agentMode: AgentApprovalMode | undefined | null,
  globalDefault: EffectiveApprovalMode | undefined | null,
): ResolvedApprovalMode {
  const normalizedGlobal: EffectiveApprovalMode =
    globalDefault === 'unrestricted'
      ? 'unrestricted'
      : globalDefault === 'smart_auto'
        ? 'smart_auto'
        : 'manual';

  const configuredMode: AgentApprovalMode =
    agentMode === 'manual' ||
    agentMode === 'smart_auto' ||
    agentMode === 'unrestricted' ||
    agentMode === 'inherit_global'
      ? agentMode
      : 'inherit_global';

  const isOverride = configuredMode !== 'inherit_global';
  const effectiveMode: EffectiveApprovalMode = isOverride ? configuredMode : normalizedGlobal;

  return {
    configuredMode,
    effectiveMode,
    globalDefault: normalizedGlobal,
    source: isOverride ? 'override' : 'global',
    sourceBadge: isOverride ? 'OVERRIDE' : 'GLOBAL',
    tierMeta: APPROVAL_TIER_METADATA[effectiveMode],
  };
}

export function getApprovalPolicyRule(
  mode: EffectiveApprovalMode,
  actionClass: ApprovalActionClass,
): ApprovalTierActionRule {
  return APPROVAL_POLICY_BY_CLASS[actionClass].tiers[mode];
}

export function getApprovalDisposition(
  mode: EffectiveApprovalMode,
  actionClass: ApprovalActionClass,
): ApprovalGateDisposition {
  return APPROVAL_POLICY_BY_CLASS[actionClass].tiers[mode].disposition;
}

export function isHardFloorActionClass(actionClass: ApprovalActionClass): boolean {
  return APPROVAL_POLICY_BY_CLASS[actionClass].alwaysGated;
}

export function isHardFloorTool(toolName: string, riskTier?: RiskTier): boolean {
  if (riskTier === 'FINANCIAL') return true;
  return HARD_FLOOR_DESTRUCTIVE_TOOL_SET.has(toolName) || HOST_DESKTOP_TOOL_SET.has(toolName);
}

/**
 * Canonical mapping from a tool call + risk tier into one of the 10 shared
 * `ApprovalActionClass` buckets so daemon enforcement and UI policy tables share
 * one classification path.
 */
export function classifyActionClassForTool(params: {
  rawToolName: string;
  source: 'builtin' | 'mcp' | 'acp';
  riskTier: RiskTier;
  hasSecretOrVaultAccess?: boolean;
  isConfigFileWrite?: boolean;
}): ApprovalActionClass {
  const { rawToolName, source, riskTier, hasSecretOrVaultAccess, isConfigFileWrite } = params;

  // 1. Hard security floors first (never bypassed, even in unrestricted)
  if (
    riskTier === 'FINANCIAL' ||
    (source === 'builtin' && HARD_FLOOR_DESTRUCTIVE_TOOL_SET.has(rawToolName)) ||
    rawToolName === 'vault_fill_card'
  ) {
    return 'hard_floor_destructive';
  }

  // 2. Direct host OS desktop input (always hard-gated)
  if (source === 'builtin' && HOST_DESKTOP_TOOL_SET.has(rawToolName)) {
    return 'host_desktop';
  }

  // 3. Vault / secret access
  if (
    (source === 'builtin' && SECRET_VAULT_TOOL_SET.has(rawToolName)) ||
    hasSecretOrVaultAccess === true
  ) {
    return 'secret_vault';
  }

  // 4. Config / agent / system settings
  if (
    riskTier === 'SETTINGS_CHANGE' ||
    isConfigFileWrite === true ||
    (source === 'builtin' && CONFIG_SETTINGS_TOOL_SET.has(rawToolName))
  ) {
    return 'config_settings';
  }

  // 5. Shell execution
  if (source === 'builtin' && SHELL_EXEC_TOOL_SET.has(rawToolName)) {
    return 'shell_exec';
  }

  // 6. Workspace/local deletes (non-hard-floor destructive)
  if (
    riskTier === 'DESTRUCTIVE' ||
    (source === 'builtin' && WORKSPACE_DELETE_TOOL_SET.has(rawToolName))
  ) {
    return 'workspace_delete';
  }

  // 7. Browser & isolated desktop VM interactive input
  if (source === 'builtin' && BROWSER_ACTION_TOOL_SET.has(rawToolName)) {
    return 'browser_action';
  }

  // 8. Pure read-only tools (including web_search, web_fetch, app_get_changelog, MCP read-only)
  if (
    riskTier === 'READ_ONLY' ||
    (source === 'builtin' && READ_ONLY_TOOL_SET.has(rawToolName))
  ) {
    return 'read_only';
  }

  // 9. Reversible workspace/local writes
  if (
    (source === 'builtin' && riskTier === 'WORKSPACE_WRITE') ||
    (source === 'builtin' && WORKSPACE_WRITE_TOOL_SET.has(rawToolName))
  ) {
    return 'workspace_write';
  }

  // 10. External network, side effects, MCP/Composio mutations
  return 'external_network';
}

/**
 * Builds the 10-row "what this tier does" diff table comparing a current tier
 * against a candidate target tier for the Approval Mode UI.
 */
export function buildApprovalTierDiff(
  currentMode: EffectiveApprovalMode,
  targetMode: EffectiveApprovalMode,
): ApprovalTierDiffRow[] {
  return APPROVAL_POLICY_MATRIX.map((entry) => {
    const current = entry.tiers[currentMode];
    const target = entry.tiers[targetMode];
    return {
      actionClass: entry.id,
      label: entry.label,
      description: entry.description,
      alwaysGated: entry.alwaysGated,
      current,
      target,
      changed: current.disposition !== target.disposition,
    };
  });
}

/**
 * Returns the effective 10-row policy table for a tier, reflecting live
 * Smart Auto-Approve strictness toggles when provided.
 */
export function getEffectiveMatrixForTier(
  mode: EffectiveApprovalMode,
  strictness?: Partial<
    Pick<
      SecuritySettings,
      | 'smartAutoAlwaysAskShell'
      | 'smartAutoAlwaysAskBrowserClick'
      | 'smartAutoAlwaysAskOutsideWorkspace'
    >
  >,
): ApprovalMatrixRowForTier[] {
  return APPROVAL_POLICY_MATRIX.map((entry) => {
    let rule: ApprovalTierActionRule = entry.tiers[mode];
    if (mode === 'smart_auto' && strictness) {
      if (entry.id === 'shell_exec' && strictness.smartAutoAlwaysAskShell === true) {
        rule = {
          disposition: 'hard_prompt',
          shortLabel: 'Always ask (strict)',
          detail: 'Strictness toggle "Always ask before any shell command" is enabled.',
          neverPermanentBypass: true,
        };
      } else if (
        entry.id === 'browser_action' &&
        strictness.smartAutoAlwaysAskBrowserClick === false
      ) {
        rule = {
          disposition: 'prompt',
          shortLabel: 'Benign auto / ask',
          detail:
            'Auto-runs verified non-submit browser clicks; pauses on typing, form fills, and submits.',
          neverPermanentBypass: false,
        };
      }
    }
    return {
      actionClass: entry.id,
      label: entry.label,
      description: entry.description,
      exampleTools: entry.exampleTools,
      alwaysGated: entry.alwaysGated,
      rule,
    };
  });
}

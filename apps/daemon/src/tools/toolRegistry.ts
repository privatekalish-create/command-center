import fs from 'node:fs';
import path from 'node:path';
import {
  normalizeAgentEnvironmentConfig,
  type AgentRecord,
  type ApprovalGrantHint,
  type RiskCategory,
  type RiskTier,
  type ToolActivityEvent,
} from '@command-center/shared';
import type { RoutineScheduler } from '../automation/routineScheduler.js';
import type { BrowserManager } from '../browser/browserManager.js';
import type { TeachRecorder } from '../browser/teachRecorder.js';
import type { ComposioService } from '../connectors/composioService.js';
import type { CommandCenterStore } from '../db/database.js';
import type { ContainerDesktopRuntime } from '../env/containerDesktopRuntime.js';
import type { EnvironmentRuntime } from '../env/environmentRuntime.js';
import type { SandboxRegistry } from '../env/sandboxRegistry.js';
import type { McpHub } from '../mcp/mcpHub.js';
import type { ModelRouter } from '../providers/modelRouter.js';
import type { ToolDescriptor } from '../providers/types.js';
import type { EventBus } from '../runtime/eventBus.js';
import type { WorkspaceManager } from '../runtime/workspaceManager.js';
import type { ApprovalGate } from '../safety/approvalGate.js';
import {
  BROWSER_INTERACTION_GRANT_TOOLS,
  buildScopeSummary,
  evaluateToolCall,
  HOST_DESKTOP_TOOLS,
  isStandingGrantEligible,
  normalizeAgentToolPolicy,
  VAULT_LOGIN_GRANT_TOOLS,
} from '../safety/policyEngine.js';
import { classifyToolRisk } from '../safety/riskClassifier.js';
import { wrapUntrustedOutput } from '../safety/untrustedData.js';
import { redactSensitiveText, type SecretRedactor } from '../vault/secretRedactor.js';
import type { VaultService } from '../vault/vaultService.js';
import {
  BUILTIN_TOOL_CATALOG,
  executeBuiltInTool,
  getBuiltInToolMeta,
  type BuiltInExecutionContext,
  type DelegateTaskHandler,
  type InboxWakeHandler,
} from './builtinTools.js';

export interface ToolExecutionOutcome {
  output: string;
  tainted: boolean;
  decision: 'allowed' | 'auto_approved' | 'approved' | 'edited_approved' | 'grant_approved' | 'denied' | 'error';
  riskTier: RiskTier;
  riskCategory?: RiskCategory | null;
  riskReason?: string | null;
  accountScope: string | null;
  source: 'builtin' | 'mcp';
  executedArgs: Record<string, unknown>;
  mutatedBrain: boolean;
  quietExitReason?: string;
  durationMs: number;
}

export const CORE_LAZY_TOOLS: ReadonlySet<string> = new Set<string>([
  'tool_search',
  'workspace_list_files',
  'workspace_read_file',
  'workspace_write_file',
  'workspace_edit_file',
  'workspace_search',
  'memory_search',
  'memory_save',
  'terminal_exec',
  'agent_list_peers',
  'agent_send_message',
  'agent_read_inbox',
  'agent_get_context_status',
  'delegate_task',
  'report_quiet_exit',
  'attachment_list',
  'attachment_read',
]);

const LAZY_INTENT_GROUPS: ReadonlyArray<{ match: RegExp; prefixes: string[] }> = [
  { match: /\b(browser|web|url|http|website|page|tab|click|login|form|navigate|screenshot)\b/i, prefixes: ['browser_', 'web_fetch'] },
  { match: /\b(desktop|vnc|gui|window|windows|clipboard|screen|launch|libreoffice|drag|hotkey|double.?click|right.?click)\b/i, prefixes: ['desktop_'] },
  { match: /\b(host|host.?desktop|mouse|keyboard)\b/i, prefixes: ['host_desktop_'] },
  { match: /\b(vault|password|secret|credential|totp|2fa|card|payment|contact)\b/i, prefixes: ['vault_', 'browser_vault_'] },
  { match: /\b(composio|oauth|gmail|slack|notion|github|linear|jira|calendar|toolkit)\b/i, prefixes: ['composio_'] },
  { match: /\b(dashboard|widget|chart|kpi)\b/i, prefixes: ['dashboard_'] },
  { match: /\b(table|tables|row|column|schema|spreadsheet|scratch|sweep|cleanup)\b/i, prefixes: ['table_'] },
  { match: /\b(skill|skills|procedure|learned|taught|propose|replay|workflow)\b/i, prefixes: ['skill_', 'taught_skill_'] },
  { match: /\b(search|lookup|look up|google|duckduckgo|internet|online|web|news|current|latest|find online)\b/i, prefixes: ['web_search'] },
  { match: /\b(changelog|version|release|releases|whats new|what's new|shipped|upgrade|update notes)\b/i, prefixes: ['app_get_changelog'] },
  { match: /\b(bug|feature|feedback|report|issue)\b/i, prefixes: ['feedback_'] },
  { match: /\b(routine|cron|schedule|webhook|automation)\b/i, prefixes: ['routine_', 'webhook_'] },
  { match: /\b(theme|appearance|wallpaper|background|color|accent|density)\b/i, prefixes: ['ui_'] },
  { match: /\b(shared|env_)\b/i, prefixes: ['env_'] },
  { match: /\b(agent|create agent|new agent|update agent|channel|room|broadcast|coordinate|peer|reply|wait|inbox|context|compaction)\b/i, prefixes: ['agent_', 'channel_'] },
  { match: /\b(memory|remember|forget|prune)\b/i, prefixes: ['memory_'] },
];

export function capToolOutputWithOverflow(
  output: string,
  opts: {
    toolName: string;
    callId: string;
    workspaceDir: string;
    workspaces: WorkspaceManager;
    maxBytes?: number;
  },
): { output: string; overflowPath?: string } {
  const maxBytes = opts.maxBytes ?? 24_576;
  const totalBytes = Buffer.byteLength(output, 'utf-8');
  if (totalBytes <= maxBytes) return { output };
  const safeCall = opts.callId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'call';
  const safeTool = opts.toolName.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'tool';
  const relPath = `.tool-overflow/${safeCall}-${safeTool}.txt`;
  let savedPath: string | undefined;
  try {
    const baseReal = fs.realpathSync(opts.workspaceDir);
    const filesDir = path.resolve(baseReal, 'files');
    if (!filesDir.startsWith(baseReal + path.sep)) {
      throw new Error('Overflow files directory outside workspace');
    }
    const overflowDir = path.resolve(filesDir, '.tool-overflow');
    if (!overflowDir.startsWith(filesDir + path.sep)) {
      throw new Error('Overflow directory outside files root');
    }
    fs.mkdirSync(overflowDir, { recursive: true });
    const overflowReal = fs.realpathSync(overflowDir);
    if (!overflowReal.startsWith(baseReal + path.sep)) {
      throw new Error('Overflow directory symlink escape rejected');
    }
    const target = path.resolve(overflowReal, `${safeCall}-${safeTool}.txt`);
    if (!target.startsWith(overflowReal + path.sep)) {
      throw new Error('Overflow file path escape rejected');
    }
    fs.writeFileSync(target, output, 'utf-8');
    savedPath = relPath;
  } catch {
    // ignore overflow persistence failure; still truncate safely
  }
  const headBytes = Math.min(10_240, Math.floor(maxBytes * 0.55));
  const tailBytes = Math.min(4_096, Math.floor(maxBytes * 0.25));
  const buf = Buffer.from(output, 'utf-8');
  const head = buf.subarray(0, headBytes).toString('utf-8');
  const tail = buf.subarray(Math.max(headBytes, buf.length - tailBytes)).toString('utf-8');
  const omittedBytes = Math.max(0, totalBytes - headBytes - tailBytes);
  const pointer = savedPath
    ? `Full output (${totalBytes.toLocaleString()} bytes) saved to \`${savedPath}\` — inspect with workspace_read_file (startLine/endLine or byteOffset).`
    : `Output truncated from ${totalBytes.toLocaleString()} bytes.`;
  return {
    output: `${head}\n\n... [OUTPUT_ELIDED: ${omittedBytes.toLocaleString()} bytes omitted — ${pointer} Re-verify before claiming success.] ...\n\n${tail}`,
    overflowPath: savedPath,
  };
}

export class ToolRegistry {
  private defaultInboxWakeHandler?: InboxWakeHandler;
  private routineScheduler?: RoutineScheduler;
  private teachRecorder?: TeachRecorder;
  private sitesManager?: BuiltInExecutionContext['sitesManager'];
  private eventWaitRegistry?: BuiltInExecutionContext['eventWaitRegistry'];

  constructor(
    private readonly store: CommandCenterStore,
    private readonly workspaces: WorkspaceManager,
    private readonly mcpHub: McpHub,
    private readonly approvalGate: ApprovalGate,
    private readonly eventBus: EventBus,
    private readonly browserManager?: BrowserManager,
    private readonly redactor?: SecretRedactor,
    private readonly environmentRuntime?: EnvironmentRuntime,
    private readonly vaultService?: VaultService,
    private readonly dataDir?: string,
    private readonly desktopRuntime?: ContainerDesktopRuntime,
    private readonly router?: ModelRouter,
    private readonly sandboxRegistry?: SandboxRegistry,
    private readonly composioService?: ComposioService,
  ) {}

  setDefaultInboxWakeHandler(handler: InboxWakeHandler): void {
    this.defaultInboxWakeHandler = handler;
  }

  setRoutineScheduler(scheduler: RoutineScheduler): void {
    this.routineScheduler = scheduler;
  }

  setTeachRecorder(recorder: TeachRecorder): void {
    this.teachRecorder = recorder;
  }

  setSitesManager(sitesManager: BuiltInExecutionContext['sitesManager']): void {
    this.sitesManager = sitesManager;
  }

  setEventWaitRegistry(registry: BuiltInExecutionContext['eventWaitRegistry']): void {
    this.eventWaitRegistry = registry;
  }

  filterToolsForTurn(
    allAllowedTools: ToolDescriptor[],
    opts: {
      mode: 'lazy' | 'full';
      activatedTools?: ReadonlySet<string>;
      promptText?: string;
    },
  ): ToolDescriptor[] {
    if (opts.mode === 'full' || allAllowedTools.length <= 16) {
      return allAllowedTools;
    }
    const promptText = opts.promptText ?? '';
    const activePrefixes: string[] = [];
    if (promptText) {
      for (const group of LAZY_INTENT_GROUPS) {
        if (group.match.test(promptText)) {
          activePrefixes.push(...group.prefixes);
        }
      }
    }
    const activated = opts.activatedTools;
    return allAllowedTools.filter((t) => {
      if (CORE_LAZY_TOOLS.has(t.name)) return true;
      if (activated?.has(t.name)) return true;
      if (activePrefixes.some((p) => t.name.startsWith(p))) return true;
      return false;
    });
  }

  private scrub(text: string): string {
    return this.redactor ? this.redactor.redact(text) : redactSensitiveText(text);
  }

  private scrubValue<T>(value: T): T {
    const walk = (v: unknown, seen: WeakSet<object>): unknown => {
      if (typeof v === 'string') return this.scrub(v);
      if (v === null || v === undefined || typeof v !== 'object') return v;
      if (seen.has(v as object)) return '[Circular]';
      seen.add(v as object);
      if (Array.isArray(v)) {
        return v.map((item) => walk(item, seen));
      }
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        out[k] = walk(val, seen);
      }
      return out;
    };
    return walk(value, new WeakSet()) as T;
  }

  listAllowedToolsForAgent(
    agent: AgentRecord,
    ctx?: { channelKind?: 'dm' | 'room'; quietExitEnabled?: boolean },
  ): ToolDescriptor[] {
    const policy = normalizeAgentToolPolicy(agent.toolPolicy);
    const isIsolatedDesktop =
      normalizeAgentEnvironmentConfig(agent.environment ?? agent.toolPolicy?.environment).mode ===
      'isolated_desktop';
    const hasVaultHandles = this.vaultService
      ? this.vaultService.listHandlesForAgent(agent.id).length > 0
      : true;
    const descriptors: ToolDescriptor[] = [];

    const DESKTOP_TOOLS = new Set([
      'desktop_start_engine',
      'desktop_screenshot',
      'desktop_open_file',
      'desktop_exec',
      'desktop_click',
      'desktop_double_click',
      'desktop_right_click',
      'desktop_scroll',
      'desktop_drag',
      'desktop_type',
      'desktop_hotkey',
      'desktop_request_takeover',
      'desktop_list_windows',
      'desktop_focus_window',
      'desktop_clipboard_get',
      'desktop_clipboard_set',
      'desktop_launch_app',
      'desktop_get_screen_info',
      'desktop_copy_to_workspace',
      'desktop_copy_from_workspace',
    ]);
    const allowHostDesktop = agent.toolPolicy?.allowHostDesktopControl === true;
    const VAULT_FILL_TOOLS = new Set([
      'browser_vault_fill',
      'vault_fill_login',
      'vault_fill_totp',
      'vault_fill_card',
      'vault_fill_contact',
    ]);
    const COMPOSIO_TOOLS = new Set([
      'composio_list_toolkits',
      'composio_search_tools',
      'composio_get_connect_link',
      'composio_execute_tool',
    ]);
    const composioAvailable = Boolean(this.composioService?.isAvailableForAgent(agent));

    for (const meta of BUILTIN_TOOL_CATALOG) {
      if (HOST_DESKTOP_TOOLS.has(meta.name)) {
        if (!allowHostDesktop) continue;
      } else if (!policy.allowedBuiltInTools.includes(meta.name)) {
        continue;
      }
      if (DESKTOP_TOOLS.has(meta.name) && !isIsolatedDesktop) continue;
      if (COMPOSIO_TOOLS.has(meta.name) && !composioAvailable) continue;
      if (meta.name === 'delegate_task' && ctx?.channelKind === 'dm') continue;
      if (meta.name === 'report_quiet_exit' && ctx?.quietExitEnabled === false) continue;
      if (VAULT_FILL_TOOLS.has(meta.name) && !hasVaultHandles) continue;
      if (meta.name === 'terminal_exec') {
        const baseProps = (meta.inputSchema.properties ?? {}) as Record<string, unknown>;
        const baseCmd = (baseProps.command ?? {}) as Record<string, unknown>;
        descriptors.push({
          name: meta.name,
          description: isIsolatedDesktop
            ? "Execute a shell command inside /home/agent in this agent's isolated Linux desktop container (same container filesystem as desktop_exec; wakes container on demand; streamed live to the Terminal tab; respects Kill Switch and human Take Over). Note: this runs inside the Linux VM, not the host workspace files/ directory — use workspace_* and attachment_* tools to access host workspace files or chat attachments."
            : "Execute a shell command inside this agent's scoped host workspace files/ directory (streamed live to the Terminal tab; respects Kill Switch and human Take Over).",
          inputSchema: {
            ...meta.inputSchema,
            properties: {
              ...baseProps,
              command: {
                ...baseCmd,
                description: isIsolatedDesktop
                  ? 'Shell command to execute inside /home/agent in the isolated Linux desktop container'
                  : "Shell command to execute inside this agent's scoped host workspace files/ directory",
              },
            },
          },
        });
        continue;
      }
      descriptors.push({
        name: meta.name,
        description: meta.description,
        inputSchema: meta.inputSchema,
      });
    }

    for (const mcpTool of this.mcpHub.getQualifiedToolsForAgent(agent.id)) {
      descriptors.push({
        name: mcpTool.qualifiedName,
        description: mcpTool.description,
        inputSchema: mcpTool.inputSchema,
      });
    }

    return descriptors;
  }

  private emitActivity(ev: ToolActivityEvent): void {
    this.eventBus.emitEvent({ type: 'tool_activity', data: ev });
  }

  async executeToolCall(params: {
    agent: AgentRecord;
    jobId: string;
    channelId: string;
    callId: string;
    qualifiedName: string;
    args: Record<string, unknown>;
    turnTainted: boolean;
    signal: AbortSignal;
    onDelegateTask?: DelegateTaskHandler;
    onInboxMessageSent?: InboxWakeHandler;
    onActivateTools?: (toolNames: string[]) => void;
    channelKind?: 'dm' | 'room';
    quietExitEnabled?: boolean;
    wakeRoomMembers?: BuiltInExecutionContext['wakeRoomMembers'];
    onHtmlCard?: BuiltInExecutionContext['onHtmlCard'];
    onAwaitEvent?: BuiltInExecutionContext['onAwaitEvent'];
    activityCallbacks?: {
      onStart?: (info: { callId: string; toolName: string; source: 'builtin' | 'mcp'; args: Record<string, unknown> }) => void;
      onApprovalWait?: (info: {
        callId: string;
        toolName: string;
        scopeSummary: string;
        riskCategory?: RiskCategory | null;
        riskReason?: string | null;
      }) => void;
      onResume?: (info: { callId: string; toolName: string }) => void;
      onEnd?: (outcome: ToolExecutionOutcome & { callId: string; toolName: string; rawOutputRedacted: string }) => void;
    };
  }): Promise<ToolExecutionOutcome> {
    const startedAt = Date.now();
    const {
      agent,
      jobId,
      channelId,
      callId,
      qualifiedName,
      turnTainted,
      signal,
      onDelegateTask,
      onInboxMessageSent,
      onActivateTools,
      channelKind,
      quietExitEnabled: turnQuietExitEnabled,
      wakeRoomMembers,
      onHtmlCard,
      onAwaitEvent,
      activityCallbacks,
    } = params;
    const args = params.args && typeof params.args === 'object' && !Array.isArray(params.args) ? params.args : {};

    const builtIn = getBuiltInToolMeta(qualifiedName);
    const mcpResolved = !builtIn ? this.mcpHub.resolveQualifiedName(qualifiedName) : null;

    if (!builtIn && !mcpResolved) {
      const reason = `Unknown or disallowed tool "${qualifiedName}".`;
      activityCallbacks?.onStart?.({ callId, toolName: qualifiedName, source: 'builtin', args });
      this.emitActivity({
        jobId,
        channelId,
        agentId: agent.id,
        callId,
        toolName: qualifiedName,
        source: 'builtin',
        accountScope: null,
        riskTier: 'EXTERNAL_SIDE_EFFECT',
        phase: 'denied',
        summary: reason,
        durationMs: Date.now() - startedAt,
      });
      const audit = this.store.logAudit({
        jobId,
        agentId: agent.id,
        actionType: 'tool_call_denied',
        toolName: qualifiedName,
        inputSummary: this.scrub(JSON.stringify(args).slice(0, 400)),
        outputSummary: reason,
        decision: 'denied',
        durationMs: Date.now() - startedAt,
      });
      this.eventBus.emitEvent({ type: 'audit_logged', data: audit });
      const deniedOutcome: ToolExecutionOutcome = {
        output: JSON.stringify({ error: 'TOOL_DENIED', reason }),
        tainted: false,
        decision: 'denied',
        riskTier: 'EXTERNAL_SIDE_EFFECT',
        accountScope: null,
        source: 'builtin',
        executedArgs: args,
        mutatedBrain: false,
        durationMs: Date.now() - startedAt,
      };
      activityCallbacks?.onEnd?.({ ...deniedOutcome, callId, toolName: qualifiedName, rawOutputRedacted: this.scrub(reason) });
      return deniedOutcome;
    }

    const source: 'builtin' | 'mcp' = builtIn ? 'builtin' : 'mcp';
    activityCallbacks?.onStart?.({ callId, toolName: qualifiedName, source, args });
    const rawToolName = builtIn ? builtIn.name : mcpResolved!.rawToolName;
    const mcpServer = !builtIn ? this.store.getMcpServer(mcpResolved!.serverId) : null;
    const binding = mcpServer ? this.store.getAgentMcpBinding(agent.id, mcpServer.id) : null;
    let riskTier: RiskTier = builtIn
      ? classifyToolRisk(builtIn.name, builtIn.description)
      : mcpServer?.discoveredTools.find((t) => t.name === rawToolName)?.inferredRiskTier ??
        classifyToolRisk(rawToolName);
    let browserTargetBenign = false;
    let browserTargetIsCanvas = false;
    let browserInspectionReason: string | null = null;
    let currentHostname = '';
    if (source === 'builtin' && this.browserManager) {
      try {
        const profile = this.browserManager.resolveProfileForAgent(agent.id);
        currentHostname = this.browserManager.getCurrentHostname(profile.id);
        if (rawToolName === 'browser_click') {
          const inspection = await this.browserManager.inspectClickTarget(profile.id, {
            ref: typeof args.ref === 'string' ? args.ref : undefined,
            selector: typeof args.selector === 'string' ? args.selector : undefined,
            x: typeof args.x === 'number' ? args.x : undefined,
            y: typeof args.y === 'number' ? args.y : undefined,
          });
          browserTargetBenign = inspection.benignEligible;
          browserTargetIsCanvas = inspection.isCanvasOrMedia;
          browserInspectionReason = inspection.reason;
          if (inspection.riskTier === 'FINANCIAL' || inspection.riskTier === 'DESTRUCTIVE') {
            riskTier = inspection.riskTier;
          }
        } else if (rawToolName === 'browser_drag') {
          const inspection = await this.browserManager.inspectDragTarget(profile.id, {
            fromRef: typeof args.fromRef === 'string' ? args.fromRef : undefined,
            fromSelector: typeof args.fromSelector === 'string' ? args.fromSelector : undefined,
            fromX: typeof args.fromX === 'number' ? args.fromX : undefined,
            fromY: typeof args.fromY === 'number' ? args.fromY : undefined,
            toRef: typeof args.toRef === 'string' ? args.toRef : undefined,
            toSelector: typeof args.toSelector === 'string' ? args.toSelector : undefined,
            toX: typeof args.toX === 'number' ? args.toX : undefined,
            toY: typeof args.toY === 'number' ? args.toY : undefined,
          });
          browserTargetBenign = inspection.benignEligible;
          browserTargetIsCanvas = inspection.isCanvasOrMedia;
          browserInspectionReason = inspection.reason;
          if (inspection.riskTier === 'FINANCIAL' || inspection.riskTier === 'DESTRUCTIVE') {
            riskTier = inspection.riskTier;
          }
        } else if (
          (rawToolName === 'vault_fill_login' ||
            rawToolName === 'browser_vault_fill' ||
            rawToolName === 'vault_fill_totp') &&
          (typeof args.submitRef === 'string' || typeof args.submitSelector === 'string')
        ) {
          const submitInspection = await this.browserManager.inspectClickTarget(profile.id, {
            ref: typeof args.submitRef === 'string' ? args.submitRef : undefined,
            selector: typeof args.submitSelector === 'string' ? args.submitSelector : undefined,
          });
          if (submitInspection.riskTier === 'FINANCIAL' || submitInspection.riskTier === 'DESTRUCTIVE') {
            riskTier = submitInspection.riskTier;
            browserInspectionReason = submitInspection.reason;
          }
        }
      } catch {
        // leave default risk tier & fail closed (browserTargetBenign = false)
      }
    }
    const isVaultTool =
      source === 'builtin' &&
      (rawToolName === 'browser_vault_fill' ||
        rawToolName === 'vault_fill_login' ||
        rawToolName === 'vault_fill_totp' ||
        rawToolName === 'vault_fill_card' ||
        rawToolName === 'vault_fill_contact');
    const isComposioExec = source === 'builtin' && rawToolName === 'composio_execute_tool';
    let composioToolSlug = '';
    let composioToolkitSlug = '';
    if (isComposioExec) {
      composioToolSlug = typeof args.toolSlug === 'string' ? args.toolSlug.trim() : '';
      const toolkitHint = typeof args.toolkitSlug === 'string' ? args.toolkitSlug.trim() : undefined;
      if (!this.composioService) {
        const reason = 'Composio connector is not available on this server.';
        const durationMs = Date.now() - startedAt;
        this.emitActivity({
          jobId,
          channelId,
          agentId: agent.id,
          callId,
          toolName: qualifiedName,
          source,
          accountScope: null,
          riskTier,
          phase: 'denied',
          summary: reason,
          durationMs,
        });
        const deniedOutcome: ToolExecutionOutcome = {
          output: JSON.stringify({ error: 'POLICY_DENIED', reason }),
          tainted: false,
          decision: 'denied',
          riskTier,
          accountScope: null,
          source,
          executedArgs: args,
          mutatedBrain: false,
          durationMs,
        };
        activityCallbacks?.onEnd?.({ ...deniedOutcome, callId, toolName: qualifiedName, rawOutputRedacted: this.scrub(reason) });
        return deniedOutcome;
      }
      const access = this.composioService.checkAgentToolAccess(agent, composioToolSlug, toolkitHint);
      composioToolkitSlug = access.toolkitSlug;
      if (!access.allowed) {
        const reason = access.reason ?? `Composio tool "${composioToolSlug}" is denied for ${agent.name}.`;
        const durationMs = Date.now() - startedAt;
        const scope = `composio:${composioToolkitSlug}:${this.composioService.getSettings().userId}`;
        this.emitActivity({
          jobId,
          channelId,
          agentId: agent.id,
          callId,
          toolName: qualifiedName,
          source,
          accountScope: scope,
          riskTier,
          phase: 'denied',
          summary: reason,
          durationMs,
        });
        const audit = this.store.logAudit({
          jobId,
          agentId: agent.id,
          actionType: 'tool_call_denied',
          toolName: qualifiedName,
          accountScope: scope,
          inputSummary: this.scrub(JSON.stringify(args).slice(0, 400)),
          outputSummary: reason,
          decision: 'denied',
          durationMs,
        });
        this.eventBus.emitEvent({ type: 'audit_logged', data: audit });
        const deniedOutcome: ToolExecutionOutcome = {
          output: JSON.stringify({ error: 'POLICY_DENIED', reason }),
          tainted: false,
          decision: 'denied',
          riskTier,
          accountScope: scope,
          source,
          executedArgs: args,
          mutatedBrain: false,
          durationMs,
        };
        activityCallbacks?.onEnd?.({ ...deniedOutcome, callId, toolName: qualifiedName, rawOutputRedacted: this.scrub(reason) });
        return deniedOutcome;
      }
      const cachedMeta = this.composioService.getCachedToolMeta(composioToolSlug);
      riskTier = classifyToolRisk(composioToolSlug, cachedMeta?.description ?? '');
    }
    const accountScope: string | null = isComposioExec && this.composioService
      ? `composio:${composioToolkitSlug}:${this.composioService.getSettings().userId}`
      : source === 'mcp'
        ? mcpServer?.accountLabel ?? null
        : isVaultTool && typeof args.handle === 'string' && args.handle.trim()
          ? `vault://${args.handle.replace(/^vault:\/\//i, '').trim().toLowerCase()}`
          : null;

    this.emitActivity({
      jobId,
      channelId,
      agentId: agent.id,
      callId,
      toolName: qualifiedName,
      source,
      accountScope,
      riskTier,
      phase: 'requested',
    });

    const globalSettings = this.store.getGlobalSettings();
    const policyDecision = evaluateToolCall({
      agent,
      qualifiedToolName: qualifiedName,
      rawToolName,
      source,
      riskTier,
      mcpServerId: mcpServer?.id,
      serverAccountLabel: mcpServer?.accountLabel,
      binding,
      args,
      turnTainted,
      browserTargetBenign,
      security: globalSettings.security,
      feedbackSubmitMode: globalSettings.advanced.feedbackGithubSubmitMode,
      sharedRoot: this.dataDir ? path.join(this.dataDir, 'shared') : null,
    });

    if (policyDecision.action === 'deny') {
      const durationMs = Date.now() - startedAt;
      this.emitActivity({
        jobId,
        channelId,
        agentId: agent.id,
        callId,
        toolName: qualifiedName,
        source,
        accountScope,
        riskTier,
        phase: 'denied',
        summary: policyDecision.reason,
        durationMs,
      });
      const audit = this.store.logAudit({
        jobId,
        agentId: agent.id,
        actionType: 'tool_call_denied',
        toolName: qualifiedName,
        accountScope,
        inputSummary: this.scrub(JSON.stringify(args).slice(0, 400)),
        outputSummary: policyDecision.reason,
        decision: 'denied',
        durationMs,
      });
      this.eventBus.emitEvent({ type: 'audit_logged', data: audit });
      const deniedOutcome: ToolExecutionOutcome = {
        output: JSON.stringify({ error: 'POLICY_DENIED', reason: policyDecision.reason }),
        tainted: false,
        decision: 'denied',
        riskTier,
        accountScope,
        source,
        executedArgs: args,
        mutatedBrain: false,
        durationMs,
      };
      activityCallbacks?.onEnd?.({
        ...deniedOutcome,
        callId,
        toolName: qualifiedName,
        rawOutputRedacted: this.scrub(policyDecision.reason),
      });
      return deniedOutcome;
    }

    let executedArgs = args;
    let finalDecision: ToolExecutionOutcome['decision'] =
      policyDecision.action === 'allow' && policyDecision.autoApproved ? 'auto_approved' : 'allowed';
    let appliedRiskCategory: RiskCategory | null =
      policyDecision.action === 'require_approval'
        ? policyDecision.riskCategory
        : policyDecision.riskCategory ?? null;
    let appliedRiskReason: string | null =
      policyDecision.action === 'require_approval'
        ? policyDecision.riskReason
        : policyDecision.riskReason ?? null;

    if (policyDecision.action === 'require_approval') {
      const vaultHandle =
        source === 'builtin' &&
        VAULT_LOGIN_GRANT_TOOLS.has(rawToolName) &&
        typeof args.handle === 'string' &&
        args.handle.trim()
          ? args.handle.replace(/^vault:\/\//i, '').trim().toLowerCase()
          : null;
      const isVaultLoginTool = source === 'builtin' && VAULT_LOGIN_GRANT_TOOLS.has(rawToolName);
      const isBrowserTool = source === 'builtin' && BROWSER_INTERACTION_GRANT_TOOLS.has(rawToolName);
      const eligibleByPolicy =
        isStandingGrantEligible(rawToolName, riskTier) &&
        !browserTargetIsCanvas &&
        !policyDecision.neverPermanentBypass;

      // Check scoped, revocable standing approval grants (strictly enforced in backend code)
      let matchedGrant = null;
      if (eligibleByPolicy) {
        matchedGrant = this.store.findMatchingApprovalGrant({
          agentId: agent.id,
          toolName: qualifiedName,
          vaultHandle,
          hostname: currentHostname,
          accountScope,
          requireVaultHandle: isVaultLoginTool,
          requireDomainScope: isVaultLoginTool || isBrowserTool,
        });
      }

      if (matchedGrant) {
        this.store.recordApprovalGrantUse(matchedGrant.id);
        finalDecision = 'grant_approved';
      } else {
        let approvalPayload: Record<string, unknown> = args;
        let scopeSummary = buildScopeSummary({
          source,
          rawToolName,
          riskTier,
          accountScope,
          args,
          reason: browserInspectionReason ? `${policyDecision.reason} (${browserInspectionReason})` : policyDecision.reason,
        });

        if (source === 'builtin' && rawToolName === 'vault_fill_card') {
          const handle = typeof args.handle === 'string' ? args.handle : '';
          const meta = handle ? this.vaultService?.getSafeMetadata(handle) : null;
          let domain = '';
          try {
            const prof = this.browserManager?.resolveProfileForAgent(agent.id);
            if (prof?.currentUrl) domain = new URL(prof.currentUrl).hostname;
          } catch {
            domain = '';
          }
          approvalPayload = {
            ...args,
            merchant: typeof args.merchant === 'string' && args.merchant ? args.merchant : domain || 'Unknown merchant',
            domain: domain || meta?.domainScope || 'unknown',
            item: typeof args.item === 'string' ? args.item : 'Checkout payment autofill',
            total: typeof args.total === 'string' ? args.total : 'See checkout page',
            cardBrand: meta?.cardBrand ?? 'Card',
            cardLast4: meta?.cardLast4 ?? '****',
            cardExp: meta?.cardExp ?? null,
          };
          scopeSummary = `PAYMENT APPROVAL: ${approvalPayload.cardBrand} •••• ${approvalPayload.cardLast4} on ${approvalPayload.merchant} (${approvalPayload.total})`;
        } else if (isComposioExec && riskTier === 'FINANCIAL') {
          scopeSummary = `PAYMENT / FINANCIAL APPROVAL: Composio ${composioToolSlug} (${composioToolkitSlug}) on ${accountScope ?? 'composio'}`;
        } else if (source === 'builtin' && rawToolName === 'table_delete') {
          const slug = typeof args.tableSlug === 'string' ? args.tableSlug.trim() : '';
          const targetTable = slug ? this.store.getSharedTable(slug) : null;
          if (targetTable) {
            approvalPayload = {
              ...args,
              tableName: targetTable.name,
              tableSlug: targetTable.slug,
              rowCount: targetTable.rowCount,
              warning:
                'Irreversible: permanently deletes this shared table and all of its rows across all agents, users, and bound dashboard widgets.',
            };
            scopeSummary = `IRREVERSIBLE TABLE DELETE: "${targetTable.name}" (slug: ${targetTable.slug}, ${targetTable.rowCount} row${targetTable.rowCount === 1 ? '' : 's'}) — permanently destroys table across all agents and bound dashboards.`;
          }
        }

        const effectiveDomain =
          currentHostname ||
          (vaultHandle ? this.vaultService?.getSafeMetadata(vaultHandle)?.domainScope ?? null : null);
        const canRemember =
          eligibleByPolicy &&
          ((!isVaultLoginTool && !isBrowserTool) ||
            Boolean(effectiveDomain && (!isVaultLoginTool || vaultHandle)));
        const grantHint: ApprovalGrantHint | null = canRemember
          ? {
              eligible: true,
              toolName: qualifiedName,
              vaultHandle,
              domainScope: effectiveDomain,
              accountScope,
              reason: browserInspectionReason ?? undefined,
            }
          : {
              eligible: false,
              toolName: qualifiedName,
              vaultHandle,
              domainScope: effectiveDomain,
              accountScope,
              reason: browserTargetIsCanvas
                ? 'Uninspectable canvas/media target cannot use standing approvals.'
                : policyDecision.neverPermanentBypass
                  ? `Unsafe category (${policyDecision.riskCategory}) requires approval every time — no permanent bypass.`
                  : !isStandingGrantEligible(rawToolName, riskTier)
                    ? `Hard safety floor: ${riskTier} operations can never use standing approvals.`
                    : 'Domain scope is required to create a standing approval.',
            };

        const safeApprovalPayload = this.scrubValue(approvalPayload);
        const safeScopeSummary = this.scrub(scopeSummary);

        this.emitActivity({
          jobId,
          channelId,
          agentId: agent.id,
          callId,
          toolName: qualifiedName,
          source,
          accountScope,
          riskTier,
          phase: 'awaiting_approval',
          summary: safeScopeSummary,
        });
        activityCallbacks?.onApprovalWait?.({
          callId,
          toolName: qualifiedName,
          scopeSummary: safeScopeSummary,
          riskCategory: policyDecision.riskCategory,
          riskReason: policyDecision.riskReason,
        });

        const gate = await this.approvalGate.requestApproval({
          jobId,
          channelId,
          agentId: agent.id,
          toolName: qualifiedName,
          riskTier,
          accountScope,
          scopeSummary: safeScopeSummary,
          payload: safeApprovalPayload,
          grantHint,
          riskCategory: policyDecision.riskCategory,
          riskReason: policyDecision.riskReason,
          signal,
        });

        if (!gate.approved) {
          const durationMs = Date.now() - startedAt;
          const reason = gate.note
            ? `Operator denied via operator approval: ${gate.note}`
            : 'Operator denied via operator approval.';
          this.emitActivity({
            jobId,
            channelId,
            agentId: agent.id,
            callId,
            toolName: qualifiedName,
            source,
            accountScope,
            riskTier,
            phase: 'denied',
            summary: reason,
            durationMs,
          });
          this.environmentRuntime?.recordActivity({
            agentId: agent.id,
            category: rawToolName.startsWith('browser_')
              ? 'browser'
              : rawToolName.startsWith('vault_')
                ? 'vault'
                : rawToolName === 'terminal_exec'
                  ? 'terminal'
                  : 'tool',
            title: `${qualifiedName} (user_denied)`,
            detail: policyDecision.riskReason || reason,
            status: 'warning',
            decision: 'user_denied',
            riskCategory: policyDecision.riskCategory,
            riskReason: policyDecision.riskReason,
          });
          const deniedOutcome: ToolExecutionOutcome = {
            output: JSON.stringify({ error: 'APPROVAL_DENIED', reason }),
            tainted: false,
            decision: 'denied',
            riskTier,
            riskCategory: policyDecision.riskCategory,
            riskReason: policyDecision.riskReason,
            accountScope,
            source,
            executedArgs: args,
            mutatedBrain: false,
            durationMs,
          };
          activityCallbacks?.onEnd?.({
            ...deniedOutcome,
            callId,
            toolName: qualifiedName,
            rawOutputRedacted: this.scrub(reason),
          });
          return deniedOutcome;
        }

        executedArgs = gate.edited ? gate.executedPayload : args;
        finalDecision = gate.edited ? 'edited_approved' : 'approved';
        activityCallbacks?.onResume?.({ callId, toolName: qualifiedName });
      }
    }

    this.emitActivity({
      jobId,
      channelId,
      agentId: agent.id,
      callId,
      toolName: qualifiedName,
      source,
      accountScope,
      riskTier,
      phase: 'executing',
    });

    try {
      let rawOutput = '';
      let isTainted = false;
      let mutatedBrain = false;
      let quietExitReason: string | undefined;

      if (source === 'builtin') {
        const execCtx: BuiltInExecutionContext & { teachRecorder?: TeachRecorder } = {
          agent,
          store: this.store,
          workspaces: this.workspaces,
          browserManager: this.browserManager,
          environmentRuntime: this.environmentRuntime,
          approvalGate: this.approvalGate,
          eventBus: this.eventBus,
          channelId,
          jobId,
          signal,
          onDelegateTask,
          dataDir: this.dataDir,
          desktopRuntime: this.desktopRuntime,
          sandboxRegistry: this.sandboxRegistry,
          vaultService: this.vaultService,
          redactor: this.redactor,
          router: this.router,
          composioService: this.composioService,
          routineScheduler: this.routineScheduler,
          teachRecorder: this.teachRecorder,
          availableToolsForSearch: this.listAllowedToolsForAgent(agent, {
            channelKind,
            quietExitEnabled: turnQuietExitEnabled,
          }),
          onActivateTools,
          onInboxMessageSent: onInboxMessageSent ?? this.defaultInboxWakeHandler,
          channelKind,
          quietExitEnabled: turnQuietExitEnabled,
          sitesManager: this.sitesManager,
          eventWaitRegistry: this.eventWaitRegistry,
          wakeRoomMembers,
          onHtmlCard,
          onAwaitEvent,
        };
        const res = await executeBuiltInTool(rawToolName, executedArgs, execCtx);
        rawOutput = res.output;
        isTainted = res.tainted;
        mutatedBrain = res.mutatedBrain;
        quietExitReason = res.quietExitReason;
      } else {
        rawOutput = await this.mcpHub.callMcpTool(mcpServer!.id, rawToolName, executedArgs);
        isTainted = true;
      }

      const isExplicitRangeRead =
        source === 'builtin' &&
        rawToolName === 'workspace_read_file' &&
        (executedArgs.startLine !== undefined ||
          executedArgs.endLine !== undefined ||
          executedArgs.byteOffset !== undefined ||
          executedArgs.maxBytes !== undefined);
      const redactedRaw = this.scrub(rawOutput);
      const capped = isExplicitRangeRead
        ? { output: redactedRaw }
        : capToolOutputWithOverflow(redactedRaw, {
            toolName: qualifiedName,
            callId,
            workspaceDir: agent.workspacePath,
            workspaces: this.workspaces,
          });
      const redactedOutput = capped.output;
      const finalOutput = isTainted
        ? wrapUntrustedOutput({
            toolName: qualifiedName,
            source: source === 'mcp' ? `mcp:${mcpServer?.name ?? mcpServer?.id}` : 'external_data',
            accountScope,
            output: redactedOutput,
          })
        : redactedOutput;

      const durationMs = Date.now() - startedAt;
      this.emitActivity({
        jobId,
        channelId,
        agentId: agent.id,
        callId,
        toolName: qualifiedName,
        source,
        accountScope,
        riskTier,
        phase: 'completed',
        summary: isTainted ? 'Completed (untrusted output fenced)' : 'Completed',
        tainted: isTainted,
        durationMs,
      });

      const audit = this.store.logAudit({
        jobId,
        agentId: agent.id,
        actionType: source === 'mcp' ? 'mcp_tool_call' : 'builtin_tool_call',
        toolName: qualifiedName,
        accountScope,
        inputSummary: this.scrub(JSON.stringify(executedArgs).slice(0, 400)),
        outputSummary: this.scrub(finalOutput.slice(0, 300)),
        decision: finalDecision,
        riskCategory: appliedRiskCategory,
        riskReason: appliedRiskReason,
        durationMs,
      });
      this.eventBus.emitEvent({ type: 'audit_logged', data: audit });
      const envDecision: 'auto_approved' | 'user_approved' | null =
        finalDecision === 'auto_approved'
          ? 'auto_approved'
          : finalDecision === 'approved' || finalDecision === 'edited_approved'
            ? 'user_approved'
            : null;
      this.environmentRuntime?.recordActivity({
        agentId: agent.id,
        category: rawToolName.startsWith('browser_')
          ? 'browser'
          : rawToolName.startsWith('vault_')
            ? 'vault'
            : rawToolName === 'terminal_exec'
              ? 'terminal'
              : 'tool',
        title: `${qualifiedName} (${finalDecision})`,
        detail: `${durationMs}ms${appliedRiskReason ? ` · ${appliedRiskReason}` : ''}${isTainted ? ' · untrusted fenced' : ''}`,
        status: 'ok',
        decision: envDecision,
        riskCategory: appliedRiskCategory,
        riskReason: appliedRiskReason,
      });

      const okOutcome: ToolExecutionOutcome = {
        output: finalOutput,
        tainted: isTainted,
        decision: finalDecision,
        riskTier,
        riskCategory: appliedRiskCategory,
        riskReason: appliedRiskReason,
        accountScope,
        source,
        executedArgs,
        mutatedBrain,
        quietExitReason,
        durationMs,
      };
      activityCallbacks?.onEnd?.({
        ...okOutcome,
        callId,
        toolName: qualifiedName,
        rawOutputRedacted: redactedOutput,
      });
      return okOutcome;
    } catch (err) {
      const msg = this.scrub(err instanceof Error ? err.message : String(err));
      const durationMs = Date.now() - startedAt;
      this.emitActivity({
        jobId,
        channelId,
        agentId: agent.id,
        callId,
        toolName: qualifiedName,
        source,
        accountScope,
        riskTier,
        phase: 'error',
        summary: msg,
        durationMs,
      });
      const audit = this.store.logAudit({
        jobId,
        agentId: agent.id,
        actionType: source === 'mcp' ? 'mcp_tool_call' : 'builtin_tool_call',
        toolName: qualifiedName,
        accountScope,
        inputSummary: this.scrub(JSON.stringify(executedArgs).slice(0, 400)),
        outputSummary: msg.slice(0, 400),
        decision: 'error',
        durationMs,
      });
      this.eventBus.emitEvent({ type: 'audit_logged', data: audit });
      const errOutcome: ToolExecutionOutcome = {
        output: JSON.stringify({ error: 'TOOL_ERROR', message: msg }),
        tainted: false,
        decision: 'error',
        riskTier,
        accountScope,
        source,
        executedArgs,
        mutatedBrain: false,
        durationMs,
      };
      activityCallbacks?.onEnd?.({
        ...errOutcome,
        callId,
        toolName: qualifiedName,
        rawOutputRedacted: msg,
      });
      return errOutcome;
    }
  }
}

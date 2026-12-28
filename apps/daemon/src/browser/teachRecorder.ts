import type { BrowserContext, Frame, Page } from 'playwright-core';
import {
  normalizeAgentEnvironmentConfig,
  normalizeTaughtSkillSteps,
  parseTaughtSkillWorkflowBlock,
  recordedStepsToTaughtSkillSteps,
  renderTaughtSkillMarkdown,
  serializeTaughtSkillWorkflowBlock,
  TAUGHT_WORKFLOW_BLOCK_END,
  TAUGHT_WORKFLOW_BLOCK_START,
  teachTargetToWorkflowTargetKind,
  type RecordedStep,
  type ReplayTaughtSkillInput,
  type ReplayTaughtSkillResult,
  type ReplayTaughtSkillStepResult,
  type SaveTeachSkillInput,
  type SkillFile,
  type TaughtSkillLastRun,
  type TaughtSkillStep,
  type TaughtSkillTargetKind,
  type TaughtSkillWorkflow,
  type TeachDraftCardPayload,
  type TeachRecordingRecord,
  type TeachTarget,
  type UpdateTaughtSkillWorkflowInput,
} from '@command-center/shared';
import type { CommandCenterStore } from '../db/database.js';
import type { ContainerDesktopRuntime } from '../env/containerDesktopRuntime.js';
import type { EventBus } from '../runtime/eventBus.js';
import type { WorkspaceManager } from '../runtime/workspaceManager.js';
import { computeNextRun, parseCronExpression } from '../automation/cronParser.js';
import type { BrowserManager } from './browserManager.js';

const MAX_STEP_DELAY_MS = 30_000;
const SAFE_SKILL_FILENAME_RE = /^[a-zA-Z0-9._-]{1,80}$/;

function slugifySkillName(raw: string, maxLen = 56): string {
  const lower = raw.toLowerCase();
  let out = '';
  let prevDash = true;
  for (let i = 0; i < lower.length; i += 1) {
    const ch = lower[i];
    const isAlnum = (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9');
    if (isAlnum) {
      out += ch;
      prevDash = false;
    } else if (!prevDash) {
      out += '-';
      prevDash = true;
    }
  }
  let end = Math.min(out.length, maxLen);
  while (end > 0 && out.charCodeAt(end - 1) === 45) end -= 1;
  return out.slice(0, end);
}

function clampStepDelayMs(raw: number | undefined, fallback = 0): number {
  const val = typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw) : fallback;
  return Math.min(Math.max(val, 0), MAX_STEP_DELAY_MS);
}

function sleepClamped(ms: number): Promise<void> {
  const bounded = clampStepDelayMs(ms, 0);
  if (bounded <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, bounded));
}

function inferTargetKindFromRecording(
  target: TeachTarget | undefined,
  steps: readonly RecordedStep[],
): TaughtSkillTargetKind {
  if (target) return teachTargetToWorkflowTargetKind(target);
  return steps.some((s) => s.url.startsWith('desktop://')) ? 'isolated_desktop' : 'browser';
}

function replaceOrAppendWorkflowBlock(markdown: string, workflow: TaughtSkillWorkflow): string {
  const block = serializeTaughtSkillWorkflowBlock(workflow);
  const startIdx = markdown.indexOf(TAUGHT_WORKFLOW_BLOCK_START);
  const endIdx =
    startIdx !== -1
      ? markdown.indexOf(TAUGHT_WORKFLOW_BLOCK_END, startIdx + TAUGHT_WORKFLOW_BLOCK_START.length)
      : -1;
  if (startIdx !== -1 && endIdx !== -1) {
    return `${markdown.slice(0, startIdx)}${block}${markdown.slice(endIdx + TAUGHT_WORKFLOW_BLOCK_END.length)}`;
  }
  const trimmed = markdown.trimEnd();
  return `${trimmed}\n\n## Structured Replay Workflow\n\n${block}\n`;
}

function normalizeSkillFilename(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) {
    const err = new Error(`Invalid skill filename: "${raw}"`) as Error & { statusCode?: number };
    err.statusCode = 400;
    throw err;
  }
  const withExt = trimmed.toLowerCase().endsWith('.md') ? trimmed : `${trimmed}.md`;
  if (!SAFE_SKILL_FILENAME_RE.test(withExt)) {
    const err = new Error(`Invalid skill filename: "${raw}"`) as Error & { statusCode?: number };
    err.statusCode = 400;
    throw err;
  }
  return withExt;
}

function buildWorkflowFromRecording(params: {
  recordingId: string;
  agentId: string;
  name: string;
  target?: TeachTarget;
  targetKind?: TaughtSkillTargetKind;
  description?: string;
  filename?: string;
  steps?: readonly TaughtSkillStep[];
  recordedSteps?: readonly RecordedStep[];
  createdAt?: string;
}): TaughtSkillWorkflow {
  const now = new Date().toISOString();
  const targetKind =
    params.targetKind ?? inferTargetKindFromRecording(params.target, params.recordedSteps ?? []);
  const steps = normalizeTaughtSkillSteps(
    params.steps ?? recordedStepsToTaughtSkillSteps(params.recordedSteps ?? []),
  );
  const slug = slugifySkillName(params.name, 56) || 'recorded-task';
  const filename = params.filename ?? `${slug}.md`;
  const description =
    params.description?.trim() ||
    `Recorded workflow (${steps.length} step${steps.length === 1 ? '' : 's'}) captured via Teach a Task (${targetKind}).`;

  return {
    id: `wf-${params.recordingId}`,
    name: params.name.trim() || 'Recorded Workflow',
    description,
    targetKind,
    filename,
    agentId: params.agentId,
    recordingId: params.recordingId,
    steps,
    lastRun: null,
    createdAt: params.createdAt ?? now,
    updatedAt: now,
  };
}

type ActiveRecording =
  | {
      target: 'browser';
      recordingId: string;
      agentId: string;
      profileId: string;
      context: BrowserContext;
      page: Page;
      steps: RecordedStep[];
      onNavigate: (frame: Frame) => void;
    }
  | {
      target: 'desktop_vm';
      recordingId: string;
      agentId: string;
      profileId: string;
      steps: RecordedStep[];
    };

function buildSkillDraftMarkdown(
  name: string,
  steps: RecordedStep[],
  opts?: { recordingId?: string; agentId?: string; target?: TeachTarget; createdAt?: string },
): { markdown: string; workflow: TaughtSkillWorkflow } {
  const workflow = buildWorkflowFromRecording({
    recordingId: opts?.recordingId ?? 'draft',
    agentId: opts?.agentId ?? '',
    name,
    target: opts?.target,
    recordedSteps: steps,
    createdAt: opts?.createdAt,
  });
  return {
    markdown: renderTaughtSkillMarkdown(workflow),
    workflow,
  };
}

export class TeachRecorder {
  private activeByProfile = new Map<string, string>();
  private activeSessions = new Map<string, ActiveRecording>();
  private boundContexts = new WeakSet<BrowserContext>();
  private desktopRuntime: ContainerDesktopRuntime | null = null;
  private desktopUnsub: (() => void) | null = null;

  constructor(
    private readonly store: CommandCenterStore,
    private readonly workspaces: WorkspaceManager,
    private readonly browserManager: BrowserManager,
    private readonly eventBus: EventBus,
  ) {}

  public attachDesktopRuntime(desktopRuntime: ContainerDesktopRuntime): void {
    this.desktopUnsub?.();
    this.desktopRuntime = desktopRuntime;
    this.desktopUnsub = desktopRuntime.addDesktopStepListener((agentId, step) => {
      for (const rec of this.activeSessions.values()) {
        if (rec.agentId === agentId) {
          this.pushStep(rec.recordingId, step);
        }
      }
    });
  }

  private pushStep(recordingId: string, stepInput: Omit<RecordedStep, 'index' | 'timestamp'>): void {
    const rec = this.activeSessions.get(recordingId);
    if (!rec) return;

    // Deduplicate rapid duplicate navigate events
    const prev = rec.steps[rec.steps.length - 1];
    if (prev && stepInput.action === 'navigate' && prev.action === 'navigate' && prev.url === stepInput.url) {
      return;
    }

    const step: RecordedStep = {
      index: rec.steps.length,
      timestamp: new Date().toISOString(),
      ...stepInput,
    };
    rec.steps.push(step);
    this.store.updateTeachRecording(recordingId, { steps: rec.steps });
    this.eventBus.emitEvent({
      type: 'teach_step_recorded',
      data: { recordingId, step, stepCount: rec.steps.length },
    });
  }

  async startRecording(params: {
    agentId: string;
    channelId?: string;
    name?: string;
    startUrl?: string;
    headless?: boolean;
    target?: TeachTarget;
  }): Promise<TeachRecordingRecord> {
    const target: TeachTarget = params.target === 'desktop_vm' ? 'desktop_vm' : 'browser';
    const defaultName =
      params.name?.trim() ||
      `Workflow ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;

    if (target === 'desktop_vm') {
      const agent = this.store.getAgent(params.agentId);
      if (!agent) {
        const err = new Error(`Agent not found: ${params.agentId}`) as Error & { statusCode?: number };
        err.statusCode = 404;
        throw err;
      }
      const envCfg = normalizeAgentEnvironmentConfig(agent.environment ?? agent.toolPolicy?.environment);
      if (envCfg.mode !== 'isolated_desktop') {
        const err = new Error(
          `Agent "${agent.name}" is in native mode; Desktop VM Teach recording requires isolated_desktop mode.`,
        ) as Error & { statusCode?: number };
        err.statusCode = 400;
        throw err;
      }
      if (!this.desktopRuntime) {
        const err = new Error('ContainerDesktopRuntime unavailable for desktop_vm Teach recording.') as Error & {
          statusCode?: number;
        };
        err.statusCode = 503;
        throw err;
      }

      await this.desktopRuntime.wakeDesktop(agent);
      await this.desktopRuntime.takeOverDesktop(agent, 'Teach a Task desktop VM recording active');

      const profileId = agent.browserProfileId ?? 'desktop-vm';
      const createInput: { agentId: string; profileId: string; name: string; target?: TeachTarget } = {
        agentId: params.agentId,
        profileId,
        name: defaultName,
        target: 'desktop_vm',
      };
      const recording = this.store.createTeachRecording(createInput);
      const session: ActiveRecording = {
        target: 'desktop_vm',
        recordingId: recording.id,
        agentId: params.agentId,
        profileId,
        steps: [],
      };
      this.activeSessions.set(recording.id, session);

      const initialRec: TeachRecordingRecord = {
        ...(this.store.getTeachRecording(recording.id) ?? recording),
        target: 'desktop_vm',
      };
      this.eventBus.emitEvent({ type: 'teach_recording_updated', data: initialRec });
      return initialRec;
    }

    const profile = this.browserManager.ensureProfileForAgent(params.agentId);
    const createInput: { agentId: string; profileId: string; name: string; target?: TeachTarget } = {
      agentId: params.agentId,
      profileId: profile.id,
      name: defaultName,
      target: 'browser',
    };
    const recording = this.store.createTeachRecording(createInput);

    const forceHeadless = process.env.CC_TEACH_FORCE_HEADLESS === '1';
    // Default to embedded Live Browser (headless Chromium + Take Over mode) with zero desktop popup window
    const useHeadless = forceHeadless ? true : (params.headless ?? true);
    const { context, page } = await this.browserManager.getOrLaunchSession(profile.id, useHeadless);
    if (useHeadless) {
      await this.browserManager.takeOver(profile.id, 'Teach a Task recording active').catch(() => {});
    }
    this.activeByProfile.set(profile.id, recording.id);

    if (!this.boundContexts.has(context)) {
      this.boundContexts.add(context);
      await context.exposeBinding('__ccRecordStep', (_source, payload: unknown) => {
        const activeId = this.activeByProfile.get(profile.id);
        if (!activeId || !payload || typeof payload !== 'object') return;
        const p = payload as Record<string, unknown>;
        const action = p.action;
        if (action !== 'click' && action !== 'fill' && action !== 'submit' && action !== 'press') return;
        this.pushStep(activeId, {
          action,
          url: String(p.url ?? ''),
          selector: typeof p.selector === 'string' ? p.selector : undefined,
          label: typeof p.label === 'string' ? p.label.slice(0, 80) : undefined,
          value: typeof p.value === 'string' ? p.value.slice(0, 200) : undefined,
          isSecretPlaceholder: Boolean(p.isSecretPlaceholder),
        });
      });

      // Use a raw JS string so esbuild/tsx never injects `__name(...)` helpers into browser context!
      await context.addInitScript(`(() => {
        if (window.__ccRecorderInstalled) return;
        window.__ccRecorderInstalled = true;
        const pickSelector = (el) => {
          if (el.id) return '#' + el.id;
          const aria = el.getAttribute('aria-label');
          if (aria) return '[aria-label="' + aria.replace(/\\\\/g, '\\\\\\\\').replace(/"/g, '\\\\"') + '"]';
          const tid = el.getAttribute('data-testid');
          if (tid) return '[data-testid="' + tid + '"]';
          if (el.name) return el.tagName.toLowerCase() + '[name="' + el.name + '"]';
          return el.tagName.toLowerCase();
        };
        const isSecretField = (el) => {
          const t = (el.type || '').toLowerCase();
          if (t === 'password') return true;
          const sig = (el.name || '') + ' ' + (el.id || '') + ' ' + (el.placeholder || '') + ' ' + (el.autocomplete || '');
          return /(password|passwd|secret|token|otp|totp|2fa|mfa|passcode)/i.test(sig);
        };
        const send = (obj) => {
          try {
            if (typeof window.__ccRecordStep === 'function') {
              window.__ccRecordStep(Object.assign({}, obj, { url: window.location.href }));
            }
          } catch {}
        };
        document.addEventListener('click', (ev) => {
          const target = ev.target && ev.target.closest ? ev.target.closest('button, a, input[type="submit"], [role="button"]') : null;
          if (!target) return;
          send({
            action: 'click',
            selector: pickSelector(target),
            label: (target.textContent || target.value || '').replace(/\\s+/g, ' ').trim(),
          });
        }, true);
        document.addEventListener('change', (ev) => {
          const el = ev.target;
          if (!el || (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA' && el.tagName !== 'SELECT')) return;
          const secret = el.tagName === 'INPUT' && isSecretField(el);
          const handleHint = (el.name || el.id || 'secret').toLowerCase().replace(/[^a-z0-9_-]/g, '-');
          send({
            action: 'fill',
            selector: pickSelector(el),
            label: el.getAttribute('placeholder') || el.name || el.id || el.tagName.toLowerCase(),
            value: secret ? ('vault://' + handleHint) : el.value,
            isSecretPlaceholder: secret,
          });
        }, true);
        document.addEventListener('submit', (ev) => {
          const form = ev.target;
          if (!form || !form.tagName) return;
          send({ action: 'submit', selector: pickSelector(form), label: 'form submit' });
        }, true);
      })();`);
    }

    const onNavigate = (frame: Frame) => {
      if (frame !== page.mainFrame()) return;
      const u = frame.url();
      if (!u || u === 'about:blank') return;
      this.pushStep(recording.id, { action: 'navigate', url: u, label: u });
    };

    const session: ActiveRecording = {
      target: 'browser',
      recordingId: recording.id,
      agentId: params.agentId,
      profileId: profile.id,
      context,
      page,
      steps: [],
      onNavigate,
    };
    this.activeSessions.set(recording.id, session);
    page.on('framenavigated', onNavigate);

    if (params.startUrl) {
      await page.goto(params.startUrl, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      this.pushStep(recording.id, { action: 'navigate', url: page.url(), label: page.url() });
    }

    const initialRec: TeachRecordingRecord = {
      ...(this.store.getTeachRecording(recording.id) ?? recording),
      target: 'browser',
    };
    this.eventBus.emitEvent({ type: 'teach_recording_updated', data: initialRec });
    return initialRec;
  }

  async cancelRecording(recordingId: string): Promise<boolean> {
    const existing = this.store.getTeachRecording(recordingId);
    if (!existing) return false;
    const session = this.activeSessions.get(recordingId);
    if (session) {
      this.activeSessions.delete(recordingId);
      if (session.target === 'browser') {
        session.page.off('framenavigated', session.onNavigate);
        if (this.activeByProfile.get(session.profileId) === recordingId) {
          this.activeByProfile.delete(session.profileId);
        }
        await this.browserManager.handBack(session.profileId).catch(() => {});
      } else {
        const agent = this.store.getAgent(session.agentId);
        if (agent) {
          await this.desktopRuntime?.handBackDesktop(agent).catch(() => {});
        }
      }
    }
    const deleted = this.store.deleteTeachRecording(recordingId);
    if (deleted) {
      this.eventBus.emitEvent({
        type: 'teach_recording_removed',
        data: { recordingId, agentId: existing.agentId },
      });
    }
    return deleted;
  }

  private findDraftMessage(channelId: string, recordingId: string) {
    const msgs = this.store.listMessages(channelId, 200);
    return [...msgs].reverse().find((m) => {
      const td = m.metadata?.teachDraft as TeachDraftCardPayload | undefined;
      return td?.recordingId === recordingId;
    });
  }

  async stopAndDraft(
    recordingId: string,
    opts?: { channelId?: string; postToChat?: boolean; name?: string },
  ): Promise<TeachRecordingRecord> {
    const existing = this.store.getTeachRecording(recordingId);
    if (!existing) {
      const err = new Error(`Recording not found: ${recordingId}`) as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }
    const session = this.activeSessions.get(recordingId);
    const steps = session ? [...session.steps] : existing.steps;

    if (session) {
      this.activeSessions.delete(recordingId);
      if (session.target === 'browser') {
        session.page.off('framenavigated', session.onNavigate);
        if (this.activeByProfile.get(session.profileId) === recordingId) {
          this.activeByProfile.delete(session.profileId);
        }
        await this.browserManager.handBack(session.profileId).catch(() => {});
      } else {
        const agent = this.store.getAgent(session.agentId);
        if (agent) {
          await this.desktopRuntime?.handBackDesktop(agent).catch(() => {});
        }
      }
    }

    const finalName = opts?.name?.trim() || existing.name;
    const { markdown: draftSkillMd, workflow } = buildSkillDraftMarkdown(finalName, steps, {
      recordingId: existing.id,
      agentId: existing.agentId,
      target: existing.target,
      createdAt: existing.createdAt,
    });
    const updatedBase = this.store.updateTeachRecording(recordingId, {
      name: finalName,
      status: 'drafted',
      steps,
      draftSkillMd,
    })!;
    const updated: TeachRecordingRecord = { ...updatedBase, workflow };
    this.eventBus.emitEvent({ type: 'teach_recording_updated', data: updated });

    if (opts?.postToChat) {
      const agent = this.store.getAgent(existing.agentId);
      const targetChannelId = opts.channelId || agent?.dmChannelId;
      if (targetChannelId) {
        const suggestedFilename = `${slugifySkillName(finalName, 56) || 'workflow'}.md`;
        const cardPayload: TeachDraftCardPayload = {
          recordingId: updated.id,
          agentId: updated.agentId,
          name: finalName,
          stepsCount: steps.length,
          status: 'drafted',
          draftSkillMd,
          suggestedFilename,
        };
        const msg = this.store.createMessage({
          channelId: targetChannelId,
          senderType: 'system',
          senderAgentId: updated.agentId,
          contentMd: `**Teach a Task draft ready:** ${finalName} (${steps.length} step${steps.length === 1 ? '' : 's'}). Review, edit, or save it below as a skill or routine.`,
          metadata: { teachDraft: cardPayload },
        });
        this.eventBus.emitEvent({ type: 'message_created', data: msg });
      }
    }

    return updated;
  }

  dismissDraft(recordingId: string, channelId?: string): boolean {
    const existing = this.store.getTeachRecording(recordingId);
    if (!existing) return false;
    const agent = this.store.getAgent(existing.agentId);
    const targetChannelId = channelId || agent?.dmChannelId;
    if (targetChannelId) {
      const draftMsg = this.findDraftMessage(targetChannelId, recordingId);
      if (draftMsg) {
        const prev = draftMsg.metadata.teachDraft as TeachDraftCardPayload;
        const nextMsg = this.store.updateMessageMetadata(draftMsg.id, {
          ...draftMsg.metadata,
          teachDraft: { ...prev, status: 'dismissed' } satisfies TeachDraftCardPayload,
        });
        if (nextMsg) this.eventBus.emitEvent({ type: 'message_updated', data: nextMsg });
      }
    }
    this.eventBus.emitEvent({
      type: 'teach_recording_removed',
      data: { recordingId, agentId: existing.agentId },
    });
    return true;
  }

  saveSkill(
    recordingId: string,
    input: SaveTeachSkillInput,
  ): {
    recording: TeachRecordingRecord;
    skillFilename: string;
    workflow: TaughtSkillWorkflow;
    routineId?: string;
  } {
    const existing = this.store.getTeachRecording(recordingId);
    if (!existing) {
      const err = new Error(`Recording not found: ${recordingId}`) as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }
    const agent = this.store.getAgent(existing.agentId);
    if (!agent) throw new Error(`Agent not found: ${existing.agentId}`);

    const cleanName = normalizeSkillFilename(input.filename);
    const parsedEmbedded = parseTaughtSkillWorkflowBlock(input.content);
    const now = new Date().toISOString();

    let workflow: TaughtSkillWorkflow;
    let finalContent: string;

    if (input.steps) {
      workflow = buildWorkflowFromRecording({
        recordingId: existing.id,
        agentId: agent.id,
        name: parsedEmbedded?.name ?? existing.name,
        target: existing.target,
        targetKind: input.targetKind ?? parsedEmbedded?.targetKind,
        description: input.description ?? parsedEmbedded?.description,
        filename: cleanName,
        steps: input.steps,
        createdAt: parsedEmbedded?.createdAt ?? existing.createdAt,
      });
      finalContent = renderTaughtSkillMarkdown(workflow);
    } else if (parsedEmbedded) {
      workflow = {
        ...parsedEmbedded,
        filename: cleanName,
        agentId: agent.id,
        recordingId: existing.id,
        ...(input.targetKind ? { targetKind: input.targetKind } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        steps: normalizeTaughtSkillSteps(parsedEmbedded.steps),
        updatedAt: now,
      };
      finalContent = replaceOrAppendWorkflowBlock(input.content, workflow);
    } else {
      workflow = buildWorkflowFromRecording({
        recordingId: existing.id,
        agentId: agent.id,
        name: existing.name,
        target: existing.target,
        targetKind: input.targetKind,
        description: input.description,
        filename: cleanName,
        recordedSteps: existing.steps,
        createdAt: existing.createdAt,
      });
      finalContent = replaceOrAppendWorkflowBlock(input.content, workflow);
    }

    const saved = this.workspaces.writeSkill(agent.workspacePath, cleanName, finalContent);
    workflow = { ...workflow, filename: saved.filename };

    let routineId: string | undefined;
    if (input.createRoutine && agent.dmChannelId) {
      parseCronExpression(input.createRoutine.cronExpr);
      const nextRunAt = computeNextRun(input.createRoutine.cronExpr, new Date(), input.createRoutine.timezone);
      const routine = this.store.createRoutine({
        name: input.createRoutine.name,
        agentId: agent.id,
        channelId: agent.dmChannelId,
        cronExpr: input.createRoutine.cronExpr,
        timezone: input.createRoutine.timezone,
        promptMd: `Follow skill \`${saved.filename}\`:\n\n${finalContent}`,
        quietExitEnabled: true,
        enabled: true,
        nextRunAt,
      });
      routineId = routine.id;
      this.eventBus.emitEvent({ type: 'routine_updated', data: routine });
    }

    const updatedBase = this.store.updateTeachRecording(recordingId, {
      status: 'saved',
      draftSkillMd: finalContent,
      savedSkillFilename: saved.filename,
    })!;
    const updated: TeachRecordingRecord = { ...updatedBase, workflow };
    this.eventBus.emitEvent({ type: 'teach_recording_updated', data: updated });

    if (agent.dmChannelId) {
      const draftMsg = this.findDraftMessage(agent.dmChannelId, recordingId);
      if (draftMsg) {
        const prev = draftMsg.metadata.teachDraft as TeachDraftCardPayload;
        const nextMsg = this.store.updateMessageMetadata(draftMsg.id, {
          ...draftMsg.metadata,
          teachDraft: {
            ...prev,
            status: 'saved',
            draftSkillMd: finalContent,
            savedSkillFilename: saved.filename,
            routineId: routineId ?? null,
          } satisfies TeachDraftCardPayload,
        });
        if (nextMsg) this.eventBus.emitEvent({ type: 'message_updated', data: nextMsg });
      }
    }

    this.store.logAudit({
      agentId: agent.id,
      actionType: 'teach_skill_saved',
      decision: 'ok',
      outputSummary: `Saved taught workflow skill "${saved.filename}" (${workflow.steps.length} steps, target=${workflow.targetKind})`,
    });

    return { recording: updated, skillFilename: saved.filename, workflow, routineId };
  }

  enrichRecording(recording: TeachRecordingRecord): TeachRecordingRecord {
    const parsed = recording.draftSkillMd
      ? parseTaughtSkillWorkflowBlock(recording.draftSkillMd)
      : null;
    if (parsed) {
      return { ...recording, workflow: parsed };
    }
    if (recording.steps.length > 0 || recording.status !== 'recording') {
      const workflow = buildWorkflowFromRecording({
        recordingId: recording.id,
        agentId: recording.agentId,
        name: recording.name,
        target: recording.target,
        filename: recording.savedSkillFilename ?? undefined,
        recordedSteps: recording.steps,
        createdAt: recording.createdAt,
      });
      return { ...recording, workflow };
    }
    return { ...recording, workflow: null };
  }

  listTaughtSkills(agentId: string): TaughtSkillWorkflow[] {
    const agent = this.store.getAgent(agentId);
    if (!agent) {
      const err = new Error(`Agent not found: ${agentId}`) as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }
    const skills = this.workspaces.listSkills(agent.workspacePath);
    const out: TaughtSkillWorkflow[] = [];
    for (const skill of skills) {
      const parsed = parseTaughtSkillWorkflowBlock(skill.content);
      if (parsed) {
        out.push({
          ...parsed,
          filename: skill.filename,
          agentId: agent.id,
          steps: normalizeTaughtSkillSteps(parsed.steps),
        });
      } else if (skill.provenance === 'taught') {
        const slug = slugifySkillName(skill.filename.replace(/\.md$/i, ''), 56) || 'taught-skill';
        out.push({
          id: `wf-${slug}`,
          name: skill.name,
          description: skill.description || '',
          targetKind: skill.content.includes('desktop_click') ? 'isolated_desktop' : 'browser',
          filename: skill.filename,
          agentId: agent.id,
          recordingId: null,
          steps: [],
          lastRun: null,
          createdAt: skill.updatedAt,
          updatedAt: skill.updatedAt,
        });
      }
    }
    return out;
  }

  private resolveTaughtSkillEntry(
    agentId: string,
    skillName: string,
  ): { agent: NonNullable<ReturnType<CommandCenterStore['getAgent']>>; skill: SkillFile; workflow: TaughtSkillWorkflow } {
    const agent = this.store.getAgent(agentId);
    if (!agent) {
      const err = new Error(`Agent not found: ${agentId}`) as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }
    const trimmed = skillName.trim();
    if (!trimmed || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) {
      const err = new Error(`Invalid taught skill identifier: "${skillName}"`) as Error & { statusCode?: number };
      err.statusCode = 400;
      throw err;
    }
    const candidateFilename = trimmed.toLowerCase().endsWith('.md') ? trimmed : `${trimmed}.md`;
    const skills = this.workspaces.listSkills(agent.workspacePath);
    for (const skill of skills) {
      const parsed = parseTaughtSkillWorkflowBlock(skill.content);
      const matchesFilename =
        skill.filename.toLowerCase() === candidateFilename.toLowerCase() ||
        skill.filename.toLowerCase() === trimmed.toLowerCase();
      const matchesWorkflowId = parsed?.id === trimmed;
      if (!matchesFilename && !matchesWorkflowId) continue;

      const workflow: TaughtSkillWorkflow = parsed
        ? {
            ...parsed,
            filename: skill.filename,
            agentId: agent.id,
            steps: normalizeTaughtSkillSteps(parsed.steps),
          }
        : {
            id: `wf-${slugifySkillName(skill.filename.replace(/\.md$/i, ''), 56) || 'taught-skill'}`,
            name: skill.name,
            description: skill.description || '',
            targetKind: skill.content.includes('desktop_click') ? 'isolated_desktop' : 'browser',
            filename: skill.filename,
            agentId: agent.id,
            recordingId: null,
            steps: [],
            lastRun: null,
            createdAt: skill.updatedAt,
            updatedAt: skill.updatedAt,
          };
      return { agent, skill, workflow };
    }

    const err = new Error(`Taught skill not found: ${skillName}`) as Error & { statusCode?: number };
    err.statusCode = 404;
    throw err;
  }

  updateTaughtSkill(
    agentId: string,
    skillName: string,
    input: UpdateTaughtSkillWorkflowInput,
  ): { skill: SkillFile; workflow: TaughtSkillWorkflow } {
    const { agent, skill, workflow } = this.resolveTaughtSkillEntry(agentId, skillName);
    const now = new Date().toISOString();
    const nextWorkflow: TaughtSkillWorkflow = {
      ...workflow,
      name: input.name !== undefined ? input.name.trim() : workflow.name,
      description: input.description !== undefined ? input.description : workflow.description,
      targetKind: input.targetKind !== undefined ? input.targetKind : workflow.targetKind,
      steps: input.steps !== undefined ? normalizeTaughtSkillSteps(input.steps) : workflow.steps,
      filename: skill.filename,
      agentId: agent.id,
      updatedAt: now,
    };

    const rendered = renderTaughtSkillMarkdown(nextWorkflow);
    const savedSkill = this.workspaces.writeSkill(agent.workspacePath, skill.filename, rendered);
    const finalWorkflow: TaughtSkillWorkflow = { ...nextWorkflow, filename: savedSkill.filename };

    this.store.logAudit({
      agentId: agent.id,
      actionType: 'teach_skill_updated',
      decision: 'ok',
      outputSummary: `Updated taught workflow "${savedSkill.filename}" (${finalWorkflow.steps.length} steps, target=${finalWorkflow.targetKind})`,
    });

    return {
      skill: { ...savedSkill, workflow: finalWorkflow },
      workflow: finalWorkflow,
    };
  }

  private async executeBrowserStep(
    agentId: string,
    profileId: string,
    step: TaughtSkillStep,
  ): Promise<string> {
    switch (step.action) {
      case 'navigate': {
        const rawUrl = (step.url ?? step.target ?? '').trim();
        if (!rawUrl) throw new Error('Navigate step requires a URL.');
        const res = await this.browserManager.navigate(profileId, rawUrl, { agentId });
        return `Navigated to ${res.url}`;
      }
      case 'click':
      case 'double_click':
      case 'right_click': {
        const button: 'left' | 'right' = step.action === 'right_click' ? 'right' : 'left';
        const clickCount = step.action === 'double_click' ? 2 : 1;
        const target = step.selector?.trim()
          ? { selector: step.selector.trim(), button, clickCount }
          : typeof step.x === 'number' && typeof step.y === 'number'
            ? { x: step.x, y: step.y, button, clickCount }
            : step.target?.trim()
              ? { selector: step.target.trim(), button, clickCount }
              : null;
        if (!target) throw new Error(`${step.action} step requires selector, target, or (x, y) coordinates.`);
        const res = await this.browserManager.click(profileId, target, { agentId });
        return `Clicked ${res.label}`;
      }
      case 'fill':
      case 'type': {
        const selector = step.selector?.trim() || step.target?.trim();
        if (!selector) throw new Error(`${step.action} step requires a selector or target.`);
        const res = await this.browserManager.typeText(
          profileId,
          { selector, text: step.value ?? '', clear: step.action === 'fill' },
          { agentId },
        );
        return `Filled ${res.label}`;
      }
      case 'press':
      case 'hotkey': {
        const key = (step.key ?? step.value ?? '').trim();
        if (!key) throw new Error(`${step.action} step requires a key.`);
        const res = await this.browserManager.pressKey(profileId, key, { agentId });
        return `Pressed ${res.key}`;
      }
      case 'submit': {
        const selector = step.selector?.trim() || step.target?.trim();
        if (selector) {
          const res = await this.browserManager.click(profileId, { selector }, { agentId });
          return `Submitted via ${res.label}`;
        }
        const res = await this.browserManager.pressKey(profileId, 'Enter', { agentId });
        return `Submitted with ${res.key}`;
      }
      case 'select': {
        const selector = step.selector?.trim() || step.target?.trim();
        if (!selector) throw new Error('Select step requires a selector or target.');
        const res = await this.browserManager.selectOption(
          profileId,
          { selector, value: step.value ?? '' },
          { agentId },
        );
        return `Selected ${res.selected.join(', ') || step.value || ''}`;
      }
      case 'scroll': {
        const rawDir = (step.target ?? step.value ?? 'down').toLowerCase();
        const direction: 'up' | 'down' | 'top' | 'bottom' =
          rawDir === 'up' || rawDir === 'top' || rawDir === 'bottom' ? rawDir : 'down';
        const res = await this.browserManager.scrollPage(profileId, { direction }, { agentId });
        return `Scrolled ${direction} (y=${res.scrollY})`;
      }
      case 'wait': {
        const ms = clampStepDelayMs(step.delayMs, 1000);
        await this.browserManager.waitForCondition(profileId, {
          selector: step.selector?.trim() || undefined,
          ms: ms || 1000,
        });
        return step.selector ? `Waited for ${step.selector}` : `Waited ${ms || 1000}ms`;
      }
      case 'screenshot': {
        const buf = await this.browserManager.captureScreenshot(profileId);
        return `Captured screenshot (${buf.length} bytes)`;
      }
      case 'vault_fill': {
        const rawHandle = (step.value ?? '').trim();
        const stripped = rawHandle.toLowerCase().startsWith('vault://') ? rawHandle.slice(8).trim() : rawHandle;
        if (!stripped || stripped.includes('<') || stripped.includes('>') || stripped === 'handle') {
          throw new Error('vault_fill step still has an unbound placeholder; bind a Vault login handle before replay.');
        }
        if (stripped.includes('card')) {
          throw new Error('Payment card Vault autofill requires explicit manual approval and cannot be replayed automatically.');
        }
        const selector = step.selector?.trim() || step.target?.trim();
        if (!selector) throw new Error('vault_fill step requires a target input selector.');
        const res = await this.browserManager.vaultFill(profileId, {
          agentId,
          handle: stripped,
          passwordSelector: selector,
        });
        return `Autofilled vault://${res.handle} (${res.filled.join(', ')})`;
      }
      case 'note':
        return step.note ?? step.value ?? step.target ?? 'Note';
    }
  }

  private async executeDesktopStep(
    agent: NonNullable<ReturnType<CommandCenterStore['getAgent']>>,
    step: TaughtSkillStep,
  ): Promise<string> {
    if (!this.desktopRuntime) {
      const err = new Error('ContainerDesktopRuntime unavailable for isolated_desktop replay.') as Error & {
        statusCode?: number;
      };
      err.statusCode = 503;
      throw err;
    }
    switch (step.action) {
      case 'click':
      case 'double_click':
      case 'right_click': {
        if (typeof step.x !== 'number' || typeof step.y !== 'number') {
          throw new Error(`Desktop ${step.action} step requires finite (x, y) coordinates.`);
        }
        const button = step.action === 'right_click' ? 'right' : 'left';
        const clickCount = step.action === 'double_click' ? 2 : 1;
        await this.desktopRuntime.desktopClick(agent, { x: step.x, y: step.y, button, clickCount });
        return `Desktop ${step.action} at (${step.x}, ${step.y})`;
      }
      case 'fill':
      case 'type': {
        const text = step.value ?? '';
        await this.desktopRuntime.desktopType(agent, text);
        return `Desktop typed ${text.length} char(s)`;
      }
      case 'hotkey':
      case 'press': {
        const keys = (step.key ?? step.value ?? '').trim();
        if (!keys) throw new Error(`Desktop ${step.action} step requires a key/hotkey.`);
        await this.desktopRuntime.desktopHotkey(agent, keys);
        return `Desktop hotkey ${keys}`;
      }
      case 'submit': {
        await this.desktopRuntime.desktopHotkey(agent, 'Return');
        return 'Desktop submitted (Return)';
      }
      case 'scroll': {
        const rawDir = (step.target ?? step.value ?? 'down').toLowerCase();
        const direction: 'up' | 'down' | 'left' | 'right' =
          rawDir === 'up' || rawDir === 'left' || rawDir === 'right' ? rawDir : 'down';
        await this.desktopRuntime.desktopScroll(agent, {
          x: typeof step.x === 'number' ? step.x : 640,
          y: typeof step.y === 'number' ? step.y : 400,
          direction,
        });
        return `Desktop scrolled ${direction}`;
      }
      case 'wait': {
        const ms = clampStepDelayMs(step.delayMs, 1000) || 1000;
        await sleepClamped(ms);
        return `Waited ${ms}ms`;
      }
      case 'screenshot': {
        const buf = await this.desktopRuntime.desktopScreenshot(agent);
        return `Captured desktop screenshot (${buf.length} bytes)`;
      }
      case 'navigate': {
        const rawUrl = (step.url ?? step.target ?? '').trim();
        if (!rawUrl) throw new Error('Navigate step requires a URL.');
        const profile = this.browserManager.resolveProfileForAgent(agent.id);
        const res = await this.browserManager.navigate(profile.id, rawUrl, { agentId: agent.id });
        return `Navigated isolated desktop browser to ${res.url}`;
      }
      case 'select': {
        throw new Error('Desktop VM replay does not support HTML <select> steps directly; use click/type steps.');
      }
      case 'vault_fill': {
        throw new Error('vault_fill cannot be replayed directly into a desktop VM surface; use a browser skill with a bound Vault handle.');
      }
      case 'note':
        return step.note ?? step.value ?? step.target ?? 'Note';
    }
  }

  async replayTaughtSkill(
    agentId: string,
    skillName: string,
    input?: ReplayTaughtSkillInput,
  ): Promise<ReplayTaughtSkillResult> {
    const { agent, skill, workflow } = this.resolveTaughtSkillEntry(agentId, skillName);
    const dryRun = Boolean(input?.dryRun);
    const startStepOrder = typeof input?.startStepOrder === 'number' ? Math.max(0, input.startStepOrder) : 0;
    const stopOnError = input?.stopOnError !== false;
    const stepsToRun = normalizeTaughtSkillSteps(workflow.steps).filter((s) => s.order >= startStepOrder);

    const startedMs = Date.now();
    const stepResults: ReplayTaughtSkillStepResult[] = [];
    let succeeded = 0;
    let failed = 0;
    let firstError: string | null = null;

    if (!dryRun && workflow.targetKind === 'isolated_desktop') {
      const envCfg = normalizeAgentEnvironmentConfig(agent.environment ?? agent.toolPolicy?.environment);
      if (envCfg.mode !== 'isolated_desktop') {
        const err = new Error(
          `Skill "${workflow.name}" targets isolated_desktop, but agent "${agent.name}" is in ${envCfg.mode} mode.`,
        ) as Error & { statusCode?: number };
        err.statusCode = 400;
        throw err;
      }
      if (!this.desktopRuntime) {
        const err = new Error('ContainerDesktopRuntime unavailable for isolated_desktop replay.') as Error & {
          statusCode?: number;
        };
        err.statusCode = 503;
        throw err;
      }
      await this.desktopRuntime.wakeDesktop(agent);
    }

    const browserProfileId =
      !dryRun && workflow.targetKind === 'browser'
        ? this.browserManager.resolveProfileForAgent(agent.id).id
        : null;

    for (const step of stepsToRun) {
      const stepStart = Date.now();
      if (step.action === 'note') {
        stepResults.push({
          stepId: step.id,
          order: step.order,
          action: step.action,
          status: 'skipped',
          detail: step.note ?? step.value ?? step.target ?? 'Note',
          error: null,
          durationMs: 0,
        });
        continue;
      }

      if (dryRun) {
        let dryErr: string | null = null;
        if (step.action === 'navigate' && !(step.url ?? step.target)?.trim()) {
          dryErr = 'Navigate step is missing a URL.';
        } else if (
          workflow.targetKind === 'isolated_desktop' &&
          (step.action === 'click' || step.action === 'double_click' || step.action === 'right_click') &&
          (typeof step.x !== 'number' || typeof step.y !== 'number')
        ) {
          dryErr = `Desktop ${step.action} step is missing (x, y) coordinates.`;
        } else if (step.action === 'vault_fill' && (!step.value || step.value.includes('<'))) {
          dryErr = 'vault_fill step still uses an unbound placeholder handle.';
        }

        if (dryErr) {
          failed += 1;
          if (!firstError) firstError = dryErr;
          stepResults.push({
            stepId: step.id,
            order: step.order,
            action: step.action,
            status: 'failed',
            detail: 'Dry-run validation failed',
            error: dryErr,
            durationMs: Date.now() - stepStart,
          });
          if (stopOnError) break;
        } else {
          succeeded += 1;
          stepResults.push({
            stepId: step.id,
            order: step.order,
            action: step.action,
            status: 'success',
            detail: `Dry-run validated (${step.action})`,
            error: null,
            durationMs: Date.now() - stepStart,
          });
        }
        continue;
      }

      try {
        const detail =
          workflow.targetKind === 'isolated_desktop'
            ? await this.executeDesktopStep(agent, step)
            : await this.executeBrowserStep(agent.id, browserProfileId!, step);
        if (step.action !== 'wait' && step.delayMs && step.delayMs > 0) {
          await sleepClamped(step.delayMs);
        }
        succeeded += 1;
        stepResults.push({
          stepId: step.id,
          order: step.order,
          action: step.action,
          status: 'success',
          detail,
          error: null,
          durationMs: Date.now() - stepStart,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        failed += 1;
        if (!firstError) firstError = msg;
        stepResults.push({
          stepId: step.id,
          order: step.order,
          action: step.action,
          status: 'failed',
          detail: undefined,
          error: msg.slice(0, 1000),
          durationMs: Date.now() - stepStart,
        });
        if (stopOnError) break;
      }
    }

    const durationMs = Math.max(0, Date.now() - startedMs);
    const status: TaughtSkillLastRun['status'] =
      failed === 0 ? 'success' : succeeded > 0 ? 'partial' : 'failed';
    const executedCount = succeeded + failed;
    const summaryPrefix = dryRun ? 'Dry run' : 'Replay';
    const summary =
      failed === 0
        ? `${summaryPrefix} succeeded (${succeeded}/${stepsToRun.length} step${stepsToRun.length === 1 ? '' : 's'} in ${durationMs}ms)`
        : `${summaryPrefix} ${status} (${succeeded} ok, ${failed} failed of ${stepsToRun.length} step${stepsToRun.length === 1 ? '' : 's'}): ${firstError ?? 'step error'}`;

    const lastRun: TaughtSkillLastRun = {
      runAt: new Date().toISOString(),
      status,
      summary: summary.slice(0, 2000),
      stepsExecuted: executedCount,
      totalSteps: stepsToRun.length,
      durationMs,
      error: firstError ? firstError.slice(0, 2000) : null,
    };

    const updatedWorkflow: TaughtSkillWorkflow = {
      ...workflow,
      filename: skill.filename,
      agentId: agent.id,
      lastRun,
      updatedAt: lastRun.runAt,
    };
    const rendered = renderTaughtSkillMarkdown(updatedWorkflow);
    this.workspaces.writeSkill(agent.workspacePath, skill.filename, rendered);

    this.store.logAudit({
      agentId: agent.id,
      actionType: 'teach_skill_replayed',
      decision: status === 'success' ? 'ok' : 'error',
      outputSummary: `${skill.filename}: ${lastRun.summary}`,
    });

    return {
      workflowId: updatedWorkflow.id,
      filename: skill.filename,
      targetKind: updatedWorkflow.targetKind,
      lastRun,
      stepResults,
    };
  }

  dispose(): void {
    this.desktopUnsub?.();
    this.desktopUnsub = null;
    for (const session of this.activeSessions.values()) {
      if (session.target === 'browser') {
        session.page.off('framenavigated', session.onNavigate);
      }
    }
    this.activeSessions.clear();
    this.activeByProfile.clear();
  }
}

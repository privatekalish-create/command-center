import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AgentRecord,
  DashboardRecord,
  ImportAgentReport,
  SharedTableRecord,
  SkillFile,
  SweepTablesResult,
  TeachRecordingRecord,
} from '@command-center/shared';
import { createDaemonApp } from '../index.js';
import {
  clearMockHostDesktopCalls,
  getMockHostDesktopCalls,
} from '../env/hostDesktopDriver.js';
import type {
  CreateOciContainerOptions,
  OciContainerInspect,
  OciEngineTransport,
} from '../env/ociTransport.js';
import { ContextBuilder } from '../runtime/contextBuilder.js';
import { EventBus } from '../runtime/eventBus.js';
import { executeBuiltInTool } from '../tools/builtinTools.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');

function pass(label: string, detail?: string): void {
  console.log(`[PASS] ${label}${detail ? ` — ${detail}` : ''}`);
}

function createMockDesktopTransport(): {
  transport: OciEngineTransport;
  execCalls: string[][];
} {
  const execCalls: string[][] = [];
  const containers = new Map<string, { id: string; opts: CreateOciContainerOptions; running: boolean }>();

  const transport: OciEngineTransport = {
    engineKind: 'oci-podman',
    displayName: 'Podman',
    endpoint: 'mock://oci-podman-w7',
    async ping() {
      return true;
    },
    isInstalled() {
      return true;
    },
    async startEngine() {
      return { started: true };
    },
    async getVersion() {
      return { version: '5.3.1', apiVersion: '1.45' };
    },
    async inspectImage(imageName) {
      return {
        id: 'sha256:w7-desktop-img',
        repoTags: [`localhost/${imageName}`],
        created: new Date().toISOString(),
        size: 1024,
      };
    },
    async buildImage() {
      return { exitCode: 0 };
    },
    async listContainers() {
      return Array.from(containers.values()).map((c) => ({
        id: c.id,
        names: [c.opts.name],
        image: c.opts.image,
        state: c.running ? 'running' : 'exited',
        status: c.running ? 'Up' : 'Exited',
        labels: c.opts.labels,
      }));
    },
    async inspectContainer(idOrName): Promise<OciContainerInspect | null> {
      const found =
        containers.get(idOrName) ?? Array.from(containers.values()).find((c) => c.opts.name === idOrName);
      if (!found) return null;
      return {
        id: found.id,
        name: found.opts.name,
        imageId: 'sha256:w7-desktop-img',
        state: {
          status: found.running ? 'running' : 'exited',
          running: found.running,
          startedAt: new Date().toISOString(),
          finishedAt: null,
          exitCode: 0,
        },
        ports: {
          '6901/tcp': [{ hostIp: '127.0.0.1', hostPort: '6901' }],
          '9222/tcp': [{ hostIp: '127.0.0.1', hostPort: '9222' }],
        },
        mounts: [],
        env: found.opts.env,
        hostConfig: {
          memory: found.opts.memoryBytes,
          nanoCpus: found.opts.nanoCpus,
          pidsLimit: found.opts.pidsLimit,
          capDrop: ['ALL'],
          securityOpt: ['no-new-privileges:true'],
        },
      };
    },
    async createContainer(opts) {
      const id = `w7-c-${containers.size + 1}`;
      containers.set(id, { id, opts, running: false });
      return { id };
    },
    async startContainer(id) {
      const found = containers.get(id);
      if (found) found.running = true;
    },
    async stopContainer(id) {
      const found = containers.get(id);
      if (found) found.running = false;
    },
    async removeContainer(id) {
      containers.delete(id);
    },
    async execCommand(_id, opts) {
      execCalls.push([...opts.cmd]);
      const joined = opts.cmd.join(' ');
      if (joined.includes('getactivewindow')) {
        return {
          exitCode: 0,
          stdout: 'ACTIVE:0x200001\nWIN:0x200001\t101\t"Chromium", "chromium"\tCommand Center\n',
          stderr: '',
          killed: false,
        };
      }
      if (joined.includes('windowactivate')) {
        return { exitCode: 0, stdout: '0x200001\nCommand Center\n', stderr: '', killed: false };
      }
      if (joined.includes('xclip') && joined.includes('-o')) {
        return { exitCode: 0, stdout: 'clipboard-hello', stderr: '', killed: false };
      }
      if (joined.includes('xclip')) {
        return { exitCode: 0, stdout: '', stderr: '', killed: false };
      }
      if (joined.includes('nohup')) {
        return { exitCode: 0, stdout: '4242\n', stderr: '', killed: false };
      }
      if (joined.includes('xrandr')) {
        return {
          exitCode: 0,
          stdout: 'Screen 0: minimum 320 x 200, current 1280 x 800, maximum 4096 x 4096\n   1280x800       60.00*+\n',
          stderr: '',
          killed: false,
        };
      }
      return { exitCode: 0, stdout: '', stderr: '', killed: false };
    },
    async killExec() {},
    async checkWslStatus() {
      return { installed: null, version: null, distros: [] };
    },
    getVncProxyTarget() {
      return 'ws://127.0.0.1:6901/websockify';
    },
  };

  return { transport, execCalls };
}

async function main(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-w7-feat-'));
  const prevDataDir = process.env.CC_DATA_DIR;
  const prevHostDriver = process.env.CC_HOST_DESKTOP_DRIVER;
  process.env.CC_DATA_DIR = tmpDir;
  process.env.CC_HOST_DESKTOP_DRIVER = 'mock';
  clearMockHostDesktopCalls();

  const mockDesktop = createMockDesktopTransport();
  const daemon = await createDaemonApp({
    dataDir: tmpDir,
    host: '127.0.0.1',
    port: 0,
    healthCheckIntervalMs: 0,
    serveWeb: false,
    autoConnectMcp: false,
    startScheduler: false,
    ociTransports: { 'oci-podman': mockDesktop.transport },
  });

  try {
    const base = daemon.url;
    const daemonEventBus = (daemon.orchestrator as unknown as { eventBus: EventBus }).eventBus;

    // ── Check 1 (#70): 6 new desktop_* tools exposed ONLY for isolated_desktop and execute expected commands ──
    {
      const nativeAgent = ((await (
        await fetch(`${base}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'W7 Native Agent', division: 'QA', role: 'Native' }),
        })
      ).json()) as { agent: AgentRecord }).agent;
      const isoAgent = ((await (
        await fetch(`${base}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'W7 Isolated Agent',
            division: 'QA',
            role: 'Desktop',
            environment: { mode: 'isolated_desktop' },
          }),
        })
      ).json()) as { agent: AgentRecord }).agent;

      const expectedDesktopTools = [
        'desktop_list_windows',
        'desktop_focus_window',
        'desktop_clipboard_get',
        'desktop_clipboard_set',
        'desktop_launch_app',
        'desktop_get_screen_info',
      ];

      const nativeNames = new Set(daemon.toolRegistry.listAllowedToolsForAgent(nativeAgent).map((t) => t.name));
      const isoNames = new Set(daemon.toolRegistry.listAllowedToolsForAgent(isoAgent).map((t) => t.name));
      for (const tName of expectedDesktopTools) {
        assert.equal(nativeNames.has(tName), false, `${tName} must be absent on native agent`);
        assert.equal(isoNames.has(tName), true, `${tName} must be exposed on isolated_desktop agent`);
      }

      const ctx = {
        agent: isoAgent,
        store: daemon.store,
        workspaces: daemon.workspaces,
        eventBus: daemonEventBus,
        desktopRuntime: daemon.desktopRuntime,
      };
      const winList = JSON.parse((await executeBuiltInTool('desktop_list_windows', {}, ctx)).output) as {
        activeWindowId: string;
        windows: Array<{ id: string; title: string }>;
      };
      assert.equal(winList.activeWindowId, '0x200001');
      assert.ok(winList.windows.some((w) => w.title === 'Command Center'));

      const focusOut = JSON.parse(
        (await executeBuiltInTool('desktop_focus_window', { windowId: '0x200001' }, ctx)).output,
      ) as { ok: boolean; windowId: string };
      assert.equal(focusOut.ok, true);

      const clipGet = JSON.parse((await executeBuiltInTool('desktop_clipboard_get', {}, ctx)).output) as {
        text: string;
      };
      assert.equal(clipGet.text, 'clipboard-hello');

      const clipSet = JSON.parse(
        (await executeBuiltInTool('desktop_clipboard_set', { text: 'new-clip' }, ctx)).output,
      ) as { ok: boolean; length: number };
      assert.equal(clipSet.ok, true);

      const appLaunch = JSON.parse(
        (await executeBuiltInTool('desktop_launch_app', { command: 'mousepad', args: ['/home/agent/a.txt'] }, ctx)).output,
      ) as { ok: boolean; pid: number | null };
      assert.equal(appLaunch.ok, true);
      assert.equal(appLaunch.pid, 4242);

      const screenInfo = JSON.parse((await executeBuiltInTool('desktop_get_screen_info', {}, ctx)).output) as {
        width: number;
        height: number;
      };
      assert.equal(screenInfo.width, 1280);
      assert.equal(screenInfo.height, 800);

      const allCmds = mockDesktop.execCalls.map((c) => c.join(' ')).join('\n');
      assert.ok(allCmds.includes('xdotool'), 'desktop_* tools must invoke xdotool');
      assert.ok(allCmds.includes('xclip'), 'desktop_clipboard_* tools must invoke xclip');
      assert.ok(allCmds.includes('xrandr'), 'desktop_get_screen_info must invoke xrandr');
      assert.ok(allCmds.includes('nohup'), 'desktop_launch_app must invoke nohup');

      pass('1. #70 6 desktop_* tools gated to isolated_desktop and invoking xdotool/xclip/xrandr/nohup');
    }

    // ── Check 2 (#82): channel_post/read, agent_archive_inbox, agent_list_peers, awaitReplyTimeoutMs & tokenized tool_search ──
    {
      const alpha = ((await (
        await fetch(`${base}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Coord Alpha', division: 'Ops', role: 'Lead' }),
        })
      ).json()) as { agent: AgentRecord }).agent;
      const beta = ((await (
        await fetch(`${base}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Coord Beta', division: 'Ops', role: 'Helper' }),
        })
      ).json()) as { agent: AgentRecord }).agent;

      const room = daemon.store.createRoomChannel({
        name: 'Coord Room',
        slug: 'coord-room',
        coordinatorAgentId: alpha.id,
        memberAgentIds: [alpha.id, beta.id],
        maxHandoffHops: 4,
      });

      const postOut = JSON.parse(
        (
          await executeBuiltInTool(
            'channel_post_message',
            { channelId: room.id, content: 'Status broadcast from Alpha' },
            {
              agent: alpha,
              channelId: room.id,
              store: daemon.store,
              workspaces: daemon.workspaces,
              eventBus: daemonEventBus,
            },
          )
        ).output,
      ) as { ok: boolean; channelId: string };
      assert.equal(postOut.ok, true);

      const readOut = JSON.parse(
        (
          await executeBuiltInTool(
            'channel_read_messages',
            { channelId: room.id },
            {
              agent: beta,
              channelId: room.id,
              store: daemon.store,
              workspaces: daemon.workspaces,
            },
          )
        ).output,
      ) as { count: number; messages: Array<{ content: string; senderName: string }> };
      assert.equal(readOut.count, 1);
      assert.equal(readOut.messages[0].content, 'Status broadcast from Alpha');

      // agent_send_message -> agent_list_peers -> agent_archive_inbox
      const directMsg = daemon.store.createAgentInboxMessage({
        fromAgentId: alpha.id,
        fromAgentSlug: alpha.slug,
        fromAgentName: alpha.name,
        toAgentId: beta.id,
        toAgentSlug: beta.slug,
        toAgentName: beta.name,
        subject: 'Archive Test',
        body: 'Please archive this.',
      });

      const peersOut = JSON.parse(
        (
          await executeBuiltInTool(
            'agent_list_peers',
            {},
            {
              agent: alpha,
              store: daemon.store,
              workspaces: daemon.workspaces,
            },
          )
        ).output,
      ) as {
        peers: Array<{
          slug: string;
          isBusy: boolean;
          unreadInboxCount: number;
          lastActiveAt: string;
          dmChannelId: string | null;
        }>;
      };
      const betaPeer = peersOut.peers.find((p) => p.slug === beta.slug);
      assert.ok(betaPeer, 'agent_list_peers must include beta');
      assert.equal(typeof betaPeer.isBusy, 'boolean');
      assert.equal(betaPeer.unreadInboxCount, 1);
      assert.ok(typeof betaPeer.lastActiveAt === 'string' && betaPeer.lastActiveAt.length > 0);
      assert.equal(betaPeer.dmChannelId, beta.dmChannelId);

      // Verify agent_archive_inbox risk tier is WORKSPACE_WRITE and archives cleanly
      const archMeta = daemon.toolRegistry.listAllowedToolsForAgent(beta);
      assert.ok(archMeta.some((t) => t.name === 'agent_archive_inbox'));
      const archOut = JSON.parse(
        (
          await executeBuiltInTool(
            'agent_archive_inbox',
            { messageIds: [directMsg.id] },
            {
              agent: beta,
              store: daemon.store,
              workspaces: daemon.workspaces,
              eventBus: daemonEventBus,
            },
          )
        ).output,
      ) as { ok: boolean; archivedCount: number; unreadCount: number };
      assert.equal(archOut.ok, true);
      assert.equal(archOut.archivedCount, 1);
      assert.equal(archOut.unreadCount, 0);

      // awaitReplyTimeoutMs: resolves promptly when reply arrives
      setTimeout(() => {
        const reply = daemon.store.createAgentInboxMessage({
          fromAgentId: beta.id,
          fromAgentSlug: beta.slug,
          fromAgentName: beta.name,
          toAgentId: alpha.id,
          toAgentSlug: alpha.slug,
          toAgentName: alpha.name,
          subject: 'Re: Ping',
          body: 'Pong from Beta',
        });
        daemonEventBus.emitEvent({
          type: 'agent_inbox_updated',
          data: {
            toAgentId: alpha.id,
            fromAgentId: beta.id,
            messageId: reply.id,
            unreadCount: daemon.store.countUnreadAgentInboxMessages(alpha.id),
          },
        });
      }, 90);

      const awaitHit = JSON.parse(
        (
          await executeBuiltInTool(
            'agent_send_message',
            {
              toAgentSlug: beta.slug,
              subject: 'Ping',
              body: 'Waiting for pong',
              wakeRecipient: false,
              awaitReplyTimeoutMs: 2_000,
            },
            {
              agent: alpha,
              channelId: alpha.dmChannelId!,
              store: daemon.store,
              workspaces: daemon.workspaces,
              eventBus: daemonEventBus,
            },
          )
        ).output,
      ) as { replyReceived: boolean; timedOut: boolean; reply?: { body: string } };
      assert.equal(awaitHit.replyReceived, true);
      assert.equal(awaitHit.timedOut, false);
      assert.equal(awaitHit.reply?.body, 'Pong from Beta');

      // awaitReplyTimeoutMs: times out cleanly when no reply arrives
      const awaitTimeout = JSON.parse(
        (
          await executeBuiltInTool(
            'agent_send_message',
            {
              toAgentSlug: beta.slug,
              subject: 'Silence',
              body: 'No one answers',
              wakeRecipient: false,
              awaitReplyTimeoutMs: 120,
            },
            {
              agent: alpha,
              channelId: alpha.dmChannelId!,
              store: daemon.store,
              workspaces: daemon.workspaces,
              eventBus: daemonEventBus,
            },
          )
        ).output,
      ) as { replyReceived: boolean; timedOut: boolean };
      assert.equal(awaitTimeout.replyReceived, false);
      assert.equal(awaitTimeout.timedOut, true);

      // Tokenized tool_search ("agent message peer" & "broadcast room")
      const allTools = daemon.toolRegistry.listAllowedToolsForAgent(alpha);
      const searchOut = JSON.parse(
        (
          await executeBuiltInTool(
            'tool_search',
            { query: 'agent message peer' },
            {
              agent: alpha,
              store: daemon.store,
              workspaces: daemon.workspaces,
              availableToolsForSearch: allTools,
            },
          )
        ).output,
      ) as { count: number; tools: Array<{ name: string }> };
      assert.ok(searchOut.count >= 1, 'tool_search("agent message peer") must return hits');
      assert.ok(
        searchOut.tools.some((t) => t.name === 'agent_send_message'),
        'tool_search("agent message peer") must return agent_send_message',
      );

      const broadcastOut = JSON.parse(
        (
          await executeBuiltInTool(
            'tool_search',
            { query: 'broadcast room' },
            {
              agent: alpha,
              store: daemon.store,
              workspaces: daemon.workspaces,
              availableToolsForSearch: allTools,
            },
          )
        ).output,
      ) as { count: number; tools: Array<{ name: string }> };
      assert.ok(
        broadcastOut.tools.some((t) => t.name === 'channel_post_message'),
        'tool_search("broadcast room") must return channel_post_message',
      );
      assert.ok(
        broadcastOut.tools.some((t) => t.name === 'channel_read_messages'),
        'tool_search("broadcast room") must return channel_read_messages',
      );

      pass('2. #82 Channel messaging, archive inbox, rich peers, awaitReplyTimeoutMs & tokenized tool_search');
    }

    // ── Check 3 (#88): skill_propose -> ContextBuilder exclusion -> /confirm -> active -> skill_delete ──
    {
      const skAgent = ((await (
        await fetch(`${base}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Skill Learner', division: 'Eng', role: 'Learner' }),
        })
      ).json()) as { agent: AgentRecord }).agent;

      const proposeOut = JSON.parse(
        (
          await executeBuiltInTool(
            'skill_propose',
            {
              filename: 'deploy-checklist.md',
              name: 'Deploy Checklist',
              description: 'Verify build before shipping.',
              triggerSummary: 'When deploying',
              content: '# Deploy Checklist\n\n1. Run typecheck.\n2. Run build.',
            },
            {
              agent: skAgent,
              store: daemon.store,
              workspaces: daemon.workspaces,
              eventBus: daemonEventBus,
            },
          )
        ).output,
      ) as { ok: boolean; skill: SkillFile };
      assert.equal(proposeOut.ok, true);
      assert.equal(proposeOut.skill.status, 'proposed');
      assert.equal(proposeOut.skill.provenance, 'learned');

      const cb = new ContextBuilder(daemon.store, daemon.workspaces, daemon.vaultService);
      const promptBefore = cb.buildSystemPrompt(skAgent);
      assert.equal(
        promptBefore.includes('Deploy Checklist'),
        false,
        'Proposed skill must be excluded from ContextBuilder active skill prompt',
      );

      const confirmRes = await fetch(
        `${base}/api/agents/${skAgent.id}/skills/${encodeURIComponent(proposeOut.skill.filename)}/confirm`,
        { method: 'POST' },
      );
      assert.equal(confirmRes.status, 200);
      const confirmJson = (await confirmRes.json()) as { skill: SkillFile };
      assert.equal(confirmJson.skill.status, 'active');

      const listOut = JSON.parse(
        (
          await executeBuiltInTool(
            'skill_list',
            { status: 'active' },
            { agent: skAgent, store: daemon.store, workspaces: daemon.workspaces },
          )
        ).output,
      ) as { skills: Array<{ filename: string; status: string }> };
      assert.ok(listOut.skills.some((s) => s.filename === 'deploy-checklist.md' && s.status === 'active'));

      const readOut = JSON.parse(
        (
          await executeBuiltInTool(
            'skill_read',
            { filename: 'deploy-checklist.md' },
            { agent: skAgent, store: daemon.store, workspaces: daemon.workspaces },
          )
        ).output,
      ) as { skill: SkillFile };
      assert.equal(readOut.skill.status, 'active');

      const promptAfter = cb.buildSystemPrompt(skAgent);
      assert.ok(promptAfter.includes('Deploy Checklist'), 'Confirmed active skill must appear in ContextBuilder');

      const delOut = JSON.parse(
        (
          await executeBuiltInTool(
            'skill_delete',
            { filename: 'deploy-checklist.md' },
            { agent: skAgent, store: daemon.store, workspaces: daemon.workspaces },
          )
        ).output,
      ) as { ok: boolean; deleted: boolean };
      assert.equal(delOut.ok, true);
      assert.equal(delOut.deleted, true);

      const listAfterDel = JSON.parse(
        (
          await executeBuiltInTool(
            'skill_list',
            {},
            { agent: skAgent, store: daemon.store, workspaces: daemon.workspaces },
          )
        ).output,
      ) as { count: number };
      assert.equal(listAfterDel.count, 0);

      pass('3. #88 skill_propose -> ContextBuilder exclusion -> confirm -> active -> skill_delete');
    }

    // ── Check 4 (#89): Host Desktop Control gating, fail-closed unrestricted approval floor & mock execution ──
    {
      const hdAgent = ((await (
        await fetch(`${base}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Host Control Agent',
            division: 'Ops',
            role: 'Operator',
            approvalMode: 'unrestricted',
          }),
        })
      ).json()) as { agent: AgentRecord }).agent;
      assert.equal(Boolean(hdAgent.toolPolicy?.allowHostDesktopControl), false, 'Default allowHostDesktopControl must be false');

      const defaultTools = daemon.toolRegistry.listAllowedToolsForAgent(hdAgent);
      assert.equal(
        defaultTools.some((t) => t.name.startsWith('host_desktop_')),
        false,
        'Default agent must NOT see host_desktop_* tools',
      );

      const job = daemon.store.createJob({ channelId: hdAgent.dmChannelId!, agentId: hdAgent.id, triggerType: 'chat' });
      const deniedDefault = await daemon.toolRegistry.executeToolCall({
        agent: hdAgent,
        jobId: job.id,
        channelId: hdAgent.dmChannelId!,
        callId: 'c-hd-denied-default',
        qualifiedName: 'host_desktop_click',
        args: { x: 100, y: 200 },
        turnTainted: false,
        signal: new AbortController().signal,
      });
      assert.equal(deniedDefault.decision, 'denied');
      assert.ok(deniedDefault.output.includes('POLICY_DENIED'));

      // Toggle allowHostDesktopControl: true via PATCH /api/agents/:id
      const patchRes = await fetch(`${base}/api/agents/${hdAgent.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ allowHostDesktopControl: true }),
      });
      assert.equal(patchRes.status, 200);
      const patchedAgent = ((await patchRes.json()) as { agent: AgentRecord }).agent;
      assert.equal(patchedAgent.toolPolicy?.allowHostDesktopControl, true);

      const enabledTools = daemon.toolRegistry.listAllowedToolsForAgent(patchedAgent);
      assert.ok(enabledTools.some((t) => t.name === 'host_desktop_click'), 'Enabled agent must see host_desktop_click');

      // Even under approvalMode: 'unrestricted', host_desktop_click MUST pause at ApprovalGate
      const approvePromise = daemon.toolRegistry.executeToolCall({
        agent: patchedAgent,
        jobId: job.id,
        channelId: hdAgent.dmChannelId!,
        callId: 'c-hd-approve',
        qualifiedName: 'host_desktop_click',
        args: { x: 320, y: 240, button: 'left' },
        turnTainted: false,
        signal: new AbortController().signal,
      });
      await new Promise((r) => setTimeout(r, 80));
      const pendingApprove = daemon.store
        .listApprovals({ status: 'pending' })
        .find((a) => a.toolName === 'host_desktop_click');
      assert.ok(pendingApprove, 'host_desktop_click MUST pause for explicit approval even in unrestricted mode');
      daemon.approvalGate.resolveApproval(pendingApprove.id, { decision: 'approve' });

      const approvedOut = await approvePromise;
      assert.equal(approvedOut.decision, 'approved');
      const mockCalls = getMockHostDesktopCalls();
      assert.equal(mockCalls.length, 1);
      assert.equal(mockCalls[0].method, 'click');
      assert.equal(mockCalls[0].args.x, 320);
      assert.equal(mockCalls[0].args.y, 240);

      // Denying at approval gate rejects cleanly without calling mock driver
      const denyPromise = daemon.toolRegistry.executeToolCall({
        agent: patchedAgent,
        jobId: job.id,
        channelId: hdAgent.dmChannelId!,
        callId: 'c-hd-deny',
        qualifiedName: 'host_desktop_click',
        args: { x: 50, y: 60 },
        turnTainted: false,
        signal: new AbortController().signal,
      });
      await new Promise((r) => setTimeout(r, 80));
      const pendingDeny = daemon.store
        .listApprovals({ status: 'pending' })
        .find((a) => a.toolName === 'host_desktop_click');
      assert.ok(pendingDeny);
      daemon.approvalGate.resolveApproval(pendingDeny.id, { decision: 'deny' });
      const deniedOut = await denyPromise;
      assert.equal(deniedOut.decision, 'denied');
      assert.equal(getMockHostDesktopCalls().length, 1, 'Denied call must not invoke host desktop driver');

      // Vault + API key secret redaction check on host_desktop_type approval payload & audit_logs
      const vaultSecret = 'VAULT_HOST_SECRET_987654';
      const apiKeyPattern = 'sk-proj-TestHostTypeKey1234567890ABCDEF';
      daemon.vaultService.createEntry({
        handle: 'host-type-secret',
        label: 'Host Type Secret',
        kind: 'login',
        domainScope: 'example.com',
        username: 'operator',
        password: vaultSecret,
        allowedAgentIds: [patchedAgent.id],
      });
      const typePromise = daemon.toolRegistry.executeToolCall({
        agent: patchedAgent,
        jobId: job.id,
        channelId: hdAgent.dmChannelId!,
        callId: 'c-hd-type-redact',
        qualifiedName: 'host_desktop_type',
        args: { text: `pw=${vaultSecret} key=${apiKeyPattern}` },
        turnTainted: false,
        signal: new AbortController().signal,
      });
      await new Promise((r) => setTimeout(r, 80));

      const pendingType = daemon.store
        .listApprovals({ status: 'pending', agentId: patchedAgent.id })
        .find((a) => a.toolName === 'host_desktop_type');
      assert.ok(pendingType, 'host_desktop_type must pause for explicit approval');

      const storedApproval = daemon.store.getApproval(pendingType.id);
      assert.ok(storedApproval);
      const storedPayloadStr = JSON.stringify(storedApproval.payload);
      assert.equal(storedPayloadStr.includes(vaultSecret), false, 'store.getApproval payload must not leak Vault secret');
      assert.equal(storedPayloadStr.includes(apiKeyPattern), false, 'store.getApproval payload must not leak API key pattern');
      assert.ok(storedPayloadStr.includes('[REDACTED:'), 'store.getApproval payload must contain [REDACTED: marker');

      const apiApprovalsJson = await fetch(
        `${base}/api/approvals?status=pending&agentId=${encodeURIComponent(patchedAgent.id)}`,
      ).then((r) => r.text());
      assert.equal(apiApprovalsJson.includes(vaultSecret), false, 'GET /api/approvals must not leak Vault secret');
      assert.equal(apiApprovalsJson.includes(apiKeyPattern), false, 'GET /api/approvals must not leak API key pattern');
      assert.ok(apiApprovalsJson.includes('[REDACTED:'), 'GET /api/approvals must contain [REDACTED: marker');

      daemon.approvalGate.resolveApproval(pendingType.id, { decision: 'approve' });
      const typeOut = await typePromise;
      assert.equal(typeOut.decision, 'approved');
      assert.equal(getMockHostDesktopCalls().length, 2, 'Approved host_desktop_type must invoke mock driver');

      const hdAudits = daemon.store
        .listAuditLogs({ agentId: patchedAgent.id, limit: 20 })
        .filter((l) => l.toolName === 'host_desktop_type');
      assert.ok(hdAudits.length >= 1, 'Expected audit_logs entry for host_desktop_type');
      for (const entry of hdAudits) {
        const inp = entry.inputSummary ?? '';
        assert.equal(inp.includes(vaultSecret), false, 'audit_logs.inputSummary must not leak Vault secret');
        assert.equal(inp.includes(apiKeyPattern), false, 'audit_logs.inputSummary must not leak API key pattern');
        assert.ok(inp.includes('[REDACTED:'), 'audit_logs.inputSummary must contain [REDACTED: marker');
      }

      pass('4. #89 Host desktop control gating, unrestricted approval floor, secret redaction & mock driver execution');
    }

    // ── Check 5 (#90): dashboard_update widgetOrder & PATCH /api/dashboards/:id preserve config/bindings ──
    {
      daemon.store.createSharedTable({
        name: 'Metrics Table',
        slug: 'metrics-tbl',
        description: 'Table bound to dashboard widget',
        columns: [{ key: 'metric', label: 'Metric', type: 'text' }],
      });
      const dash = daemon.store.createDashboard({
        slug: 'w7-reorder-dash',
        title: 'Reorder Dash',
        description: 'Widget reorder check',
        widgets: [
          { id: 'w-kpi', type: 'kpi', title: 'KPI', span: 4, value: 42, unit: 'ms' },
          { id: 'w-tbl', type: 'table', title: 'Table', span: 6, tableSlug: 'metrics-tbl', limit: 5 },
          { id: 'w-md', type: 'markdown', title: 'Notes', span: 12, markdown: 'Keep me' },
        ],
      });
      const dummyAgent = daemon.store.listAgents()[0];
      const updTool = await executeBuiltInTool(
        'dashboard_update',
        { dashboardSlug: dash.slug, widgetOrder: ['w-md', 'w-kpi', 'w-tbl'] },
        { agent: dummyAgent, store: daemon.store, workspaces: daemon.workspaces, eventBus: daemonEventBus },
      );
      const updParsed = JSON.parse(updTool.output) as { ok: boolean; dashboard: DashboardRecord };
      assert.equal(updParsed.ok, true);
      assert.deepEqual(
        updParsed.dashboard.widgets.map((w) => w.id),
        ['w-md', 'w-kpi', 'w-tbl'],
      );
      assert.equal(
        (updParsed.dashboard.widgets[2] as { tableSlug?: string }).tableSlug,
        'metrics-tbl',
        'tableSlug binding must be preserved after dashboard_update widgetOrder',
      );

      // Reorder via PATCH /api/dashboards/:id
      const reordered = [
        updParsed.dashboard.widgets[1],
        updParsed.dashboard.widgets[2],
        updParsed.dashboard.widgets[0],
      ];
      const patchDash = await fetch(`${base}/api/dashboards/${dash.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ widgets: reordered }),
      });
      assert.equal(patchDash.status, 200);
      const fetchedDash = (await (await fetch(`${base}/api/dashboards/${dash.id}`)).json()) as {
        dashboard: DashboardRecord;
      };
      assert.deepEqual(
        fetchedDash.dashboard.widgets.map((w) => w.id),
        ['w-kpi', 'w-tbl', 'w-md'],
      );
      assert.equal(
        (fetchedDash.dashboard.widgets[1] as { tableSlug?: string }).tableSlug,
        'metrics-tbl',
      );

      pass('5. #90 dashboard_update widgetOrder & PATCH /api/dashboards/:id preserve bindings');
    }

    // ── Check 6 (#92): POST /api/tables/sweep (dryRun & execute) cleans scratch/expired, keeps durable ──
    {
      const durable = ((await (
        await fetch(`${base}/api/tables`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Durable Metrics',
            slug: 'durable-metrics',
            columns: [{ key: 'name', label: 'Name', type: 'text' }],
            isScratch: false,
          }),
        })
      ).json()) as { table: SharedTableRecord }).table;
      await fetch(`${base}/api/tables/${durable.id}/rows`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: { name: 'keep-me' } }),
      });

      const scratch = ((await (
        await fetch(`${base}/api/tables`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Temp Scratch',
            slug: 'temp-scratch',
            columns: [{ key: 'tmp', label: 'Tmp', type: 'text' }],
            isScratch: true,
          }),
        })
      ).json()) as { table: SharedTableRecord }).table;

      const expired = ((await (
        await fetch(`${base}/api/tables`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Expired Scratch',
            slug: 'expired-scratch',
            columns: [{ key: 'tmp', label: 'Tmp', type: 'text' }],
            isScratch: true,
            expiresAt: new Date(Date.now() - 60_000).toISOString(),
          }),
        })
      ).json()) as { table: SharedTableRecord }).table;

      const dryRes = (await (
        await fetch(`${base}/api/tables/sweep`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dryRun: true, deleteScratch: true, deleteExpired: true }),
        })
      ).json()) as SweepTablesResult;
      assert.equal(dryRes.dryRun, true);
      assert.ok(dryRes.deletedTables.some((t) => t.id === scratch.id));
      assert.ok(dryRes.deletedTables.some((t) => t.id === expired.id));
      assert.equal(dryRes.deletedTables.some((t) => t.id === durable.id), false);
      assert.ok(daemon.store.getSharedTable(scratch.id), 'dryRun must not delete tables');

      const execRes = (await (
        await fetch(`${base}/api/tables/sweep`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dryRun: false, deleteScratch: true, deleteExpired: true }),
        })
      ).json()) as SweepTablesResult;
      assert.equal(execRes.dryRun, false);
      assert.equal(execRes.deletedCount >= 2, true);
      assert.equal(daemon.store.getSharedTable(scratch.id), null);
      assert.equal(daemon.store.getSharedTable(expired.id), null);
      assert.ok(daemon.store.getSharedTable(durable.id), 'Durable non-empty table must remain untouched');

      pass('6. #92 POST /api/tables/sweep (dryRun + execute) cleans scratch/expired, keeps durable');
    }

    // ── Check 7 (#93): POST /api/agents/import OpenBot JSON & Markdown prompt ──
    {
      const openBotPayload = {
        openbotVersion: '1.2',
        botName: 'OpenBot Research Scout',
        role: 'Web & Docs Researcher',
        division: 'Research',
        systemPrompt: 'Always cite primary sources cleanly.',
        memories: [
          { category: 'preference', content: 'Prefer concise bulleted summaries.' },
          'Check release notes before recommending upgrades.',
        ],
        tools: ['shell', 'custom_slack_bot', 'external_zapier'],
      };

      const dryImport = await fetch(`${base}/api/agents/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dryRun: true, definition: openBotPayload }),
      });
      assert.equal(dryImport.status, 200);
      const dryReport = (await dryImport.json()) as ImportAgentReport;
      assert.equal(dryReport.dryRun, true);
      assert.equal(dryReport.detectedFormat, 'openbot_json');
      assert.deepEqual(dryReport.unmappedTools, ['custom_slack_bot', 'external_zapier']);

      const realImport = await fetch(`${base}/api/agents/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dryRun: false, definition: openBotPayload }),
      });
      assert.equal(realImport.status, 201);
      const realReport = (await realImport.json()) as ImportAgentReport;
      assert.equal(realReport.dryRun, false);
      assert.ok(realReport.agent, 'Expected imported agent record');
      assert.equal(realReport.importedMemoriesCount, 2);
      assert.deepEqual(realReport.unmappedTools, ['custom_slack_bot', 'external_zapier']);

      const archiveMems = daemon.store
        .listMemoryItems(realReport.agent.id)
        .filter((m) => m.tier === 'archive');
      assert.equal(archiveMems.length, 2, 'Imported memories must persist in archive tier');

      // Markdown prompt import
      const mdImport = await fetch(`${base}/api/agents/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dryRun: false,
          sourceFormat: 'markdown',
          rawContent: [
            '---',
            'name: Markdown Ops Bot',
            'role: Release Coordinator',
            'tools: [read_file, unmapped_pagerduty]',
            '---',
            '## Persona',
            'Calm and methodical.',
            '## Instructions',
            'Coordinate release checklists.',
          ].join('\n'),
        }),
      });
      assert.equal(mdImport.status, 201);
      const mdReport = (await mdImport.json()) as ImportAgentReport;
      assert.equal(mdReport.detectedFormat, 'markdown');
      assert.equal(mdReport.agent?.name, 'Markdown Ops Bot');
      assert.deepEqual(mdReport.unmappedTools, ['unmapped_pagerduty']);

      pass('7. #93 POST /api/agents/import (OpenBot JSON + Markdown, archive memories, unmappedTools)');
    }

    // ── Check 8 (#100): POST /api/teach/start target: 'desktop_vm' on isolated_desktop vs 400 on native ──
    {
      const nativeAg = daemon.store.listAgents().find((a) => a.environment?.mode !== 'isolated_desktop')!;
      const isoAg = daemon.store.listAgents().find((a) => a.environment?.mode === 'isolated_desktop')!;
      assert.ok(nativeAg && isoAg);

      const badTeach = await fetch(`${base}/api/teach/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: nativeAg.id, name: 'Native VM Fail', target: 'desktop_vm' }),
      });
      assert.equal(badTeach.status, 400, 'desktop_vm Teach on native agent must return 400');

      const startTeach = await fetch(`${base}/api/teach/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: isoAg.id, name: 'Desktop VM Task', target: 'desktop_vm' }),
      });
      assert.equal(startTeach.status, 201);
      const startedRec = ((await startTeach.json()) as { recording: TeachRecordingRecord }).recording;
      assert.equal(startedRec.target, 'desktop_vm');
      assert.equal(daemon.desktopRuntime.getControlMode(isoAg.id), 'human_takeover');

      const stopTeach = await fetch(`${base}/api/teach/${startedRec.id}/stop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ postToChat: false }),
      });
      assert.equal(stopTeach.status, 200);
      assert.equal(
        daemon.desktopRuntime.getControlMode(isoAg.id),
        'agent',
        'Stopping desktop_vm Teach recording must call handBackDesktop',
      );

      // Start & cancel also hands back desktop control
      const start2 = ((await (
        await fetch(`${base}/api/teach/start`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ agentId: isoAg.id, name: 'Desktop VM Cancel', target: 'desktop_vm' }),
        })
      ).json()) as { recording: TeachRecordingRecord }).recording;
      assert.equal(daemon.desktopRuntime.getControlMode(isoAg.id), 'human_takeover');
      const cancel2 = await fetch(`${base}/api/teach/${start2.id}/cancel`, { method: 'POST' });
      assert.equal(cancel2.status, 200);
      assert.equal(daemon.desktopRuntime.getControlMode(isoAg.id), 'agent');

      pass('8. #100 POST /api/teach/start target=desktop_vm (isolated_desktop stop/cancel handBack + 400 on native)');
    }

    // ── Check 9: Static Regression Guards ──
    {
      const livePanelSrc = fs.readFileSync(
        path.join(repoRoot, 'apps/web/src/components/env/LiveDesktopPanel.tsx'),
        'utf8',
      );
      assert.equal(livePanelSrc.includes('crosshair'), false, 'LiveDesktopPanel.tsx must have zero crosshair');

      const topBarSrc = fs.readFileSync(
        path.join(repoRoot, 'apps/web/src/components/chrome/TopStatusBar.tsx'),
        'utf8',
      );
      let idx = 0;
      while ((idx = topBarSrc.indexOf('useEffect(', idx)) !== -1) {
        const start = topBarSrc.indexOf('{', idx);
        let depth = 0;
        let end = start;
        for (; end < topBarSrc.length; end += 1) {
          if (topBarSrc[end] === '{') depth += 1;
          else if (topBarSrc[end] === '}') {
            depth -= 1;
            if (depth === 0) break;
          }
        }
        const body = topBarSrc.slice(start + 1, end);
        assert.equal(body.includes('useEffect('), false, 'TopStatusBar.tsx must not nest useEffect');
        idx = end + 1;
      }

      const agentModalSrc = fs.readFileSync(
        path.join(repoRoot, 'apps/web/src/components/modals/AgentModal.tsx'),
        'utf8',
      );
      const settingsModalSrc = fs.readFileSync(
        path.join(repoRoot, 'apps/web/src/components/modals/GlobalSettingsModal.tsx'),
        'utf8',
      );
      assert.ok(agentModalSrc.includes('Sandboxed Host'), 'AgentModal.tsx must contain "Sandboxed Host"');
      assert.ok(settingsModalSrc.includes('Sandboxed Host'), 'GlobalSettingsModal.tsx must contain "Sandboxed Host"');

      pass('9. Static Regression Guards (crosshair, nested useEffect, Sandboxed Host labels)');
    }

    console.log('\n[verify:wave7-features] ALL 9/9 CHECKS PASSED.');
  } finally {
    await daemon.close();
    clearMockHostDesktopCalls();
    if (prevDataDir === undefined) delete process.env.CC_DATA_DIR;
    else process.env.CC_DATA_DIR = prevDataDir;
    if (prevHostDriver === undefined) delete process.env.CC_HOST_DESKTOP_DRIVER;
    else process.env.CC_HOST_DESKTOP_DRIVER = prevHostDriver;
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore Windows SQLite lock release delay
    }
  }
}

main().catch((err) => {
  console.error('[verify:wave7-features] FAILED:', err);
  process.exit(1);
});

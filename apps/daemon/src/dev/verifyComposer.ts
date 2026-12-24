import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentRecord,
  JobRecord,
  MessageAttachmentRecord,
  MessageRecord,
  TeachDraftCardPayload,
  TeachRecordingRecord,
} from '@command-center/shared';
import { createDaemonApp } from '../index.js';
import { startMockOpenAIServer } from './mockOpenAIServer.js';

// 1x1 valid PNG pixel
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=';

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<{ status: number; data: T }> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

async function waitForJobDone(baseUrl: string, jobId: string, timeoutMs = 15_000): Promise<JobRecord> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { data } = await jsonFetch<{ jobs: JobRecord[] }>(`${baseUrl}/api/jobs`);
    const job = data.jobs.find((j) => j.id === jobId);
    if (job && ['completed', 'failed', 'cancelled', 'quiet_exit'].includes(job.status)) {
      return job;
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for job ${jobId}`);
}

function pass(name: string, detail?: string): void {
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function main(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-composer-verify-'));
  const prevForce = process.env.CC_TEACH_FORCE_HEADLESS;
  process.env.CC_TEACH_FORCE_HEADLESS = '1';

  const mock = await startMockOpenAIServer({ port: 0, delayMs: 20 });
  const daemon = await createDaemonApp({
    dataDir: tempDir,
    host: '127.0.0.1',
    port: 0,
    healthCheckIntervalMs: 0,
    serveWeb: false,
    autoConnectMcp: false,
    startScheduler: false,
  });

  try {
    const { data: agentsData } = await jsonFetch<{ agents: AgentRecord[] }>(`${daemon.url}/api/agents`);
    const engineer = agentsData.agents.find((a) => a.slug === 'engineer')!;
    assert.ok(engineer.dmChannelId);

    // 1. Image upload, workspace storage, serving, pending delete & >10MB rejection
    const imgUp = await jsonFetch<{ attachment: MessageAttachmentRecord }>(`${daemon.url}/api/attachments`, {
      method: 'POST',
      body: JSON.stringify({
        agentId: engineer.id,
        channelId: engineer.dmChannelId,
        filename: '../evil path/pixel test.png',
        mimeType: 'image/png',
        dataBase64: TINY_PNG_BASE64,
      }),
    });
    assert.equal(imgUp.status, 201);
    const imgAtt = imgUp.data.attachment;
    assert.equal(imgAtt.kind, 'image');
    assert.ok(imgAtt.workspaceRelPath.startsWith('attachments/'));
    assert.ok(!imgAtt.storedName.includes('..'));
    const diskImgPath = daemon.workspaces.resolveAttachmentPath(engineer.workspacePath, imgAtt.workspaceRelPath);
    assert.ok(fs.existsSync(diskImgPath));

    const contentRes = await fetch(`${daemon.url}/api/attachments/${imgAtt.id}/content`);
    assert.equal(contentRes.status, 200);
    assert.equal(contentRes.headers.get('content-type'), 'image/png');
    assert.equal(contentRes.headers.get('x-content-type-options'), 'nosniff');

    // Pending attachment remove works
    const tempUp = await jsonFetch<{ attachment: MessageAttachmentRecord }>(`${daemon.url}/api/attachments`, {
      method: 'POST',
      body: JSON.stringify({
        agentId: engineer.id,
        channelId: engineer.dmChannelId,
        filename: 'remove-me.png',
        mimeType: 'image/png',
        dataBase64: TINY_PNG_BASE64,
      }),
    });
    assert.equal(tempUp.status, 201);
    const delRes = await jsonFetch<{ ok: boolean }>(`${daemon.url}/api/attachments/${tempUp.data.attachment.id}`, {
      method: 'DELETE',
    });
    assert.equal(delRes.status, 200);
    assert.equal(daemon.store.getAttachment(tempUp.data.attachment.id), null);

    // Reject oversized image (>10MB)
    const oversizedBytes = Buffer.alloc(10 * 1024 * 1024 + 1024, 1);
    const bigRes = await jsonFetch<{ error: string }>(`${daemon.url}/api/attachments`, {
      method: 'POST',
      body: JSON.stringify({
        agentId: engineer.id,
        channelId: engineer.dmChannelId,
        filename: 'too-big.png',
        mimeType: 'image/png',
        dataBase64: oversizedBytes.toString('base64'),
      }),
    });
    assert.equal(bigRes.status, 413);
    assert.match(bigRes.data.error, /10 MB/i);
    pass('1. Image upload, sanitize, serve, delete & 10MB cap', imgAtt.workspaceRelPath);

    // 2. File upload with preview + readable by workspace_read_file + XSS-safe HTML serving
    const csvContent = 'name,score\nAlpha,99\nBeta,87\n';
    const fileUp = await jsonFetch<{ attachment: MessageAttachmentRecord }>(`${daemon.url}/api/attachments`, {
      method: 'POST',
      body: JSON.stringify({
        agentId: engineer.id,
        channelId: engineer.dmChannelId,
        filename: 'scores.csv',
        mimeType: 'text/csv',
        dataBase64: Buffer.from(csvContent, 'utf-8').toString('base64'),
      }),
    });
    assert.equal(fileUp.status, 201);
    assert.equal(fileUp.data.attachment.kind, 'file');
    assert.ok(fileUp.data.attachment.textPreview?.includes('Alpha,99'));
    const readBack = daemon.workspaces.readWorkspaceFile(engineer.workspacePath, fileUp.data.attachment.workspaceRelPath);
    assert.equal(readBack.content, csvContent);

    const htmlUp = await jsonFetch<{ attachment: MessageAttachmentRecord }>(`${daemon.url}/api/attachments`, {
      method: 'POST',
      body: JSON.stringify({
        agentId: engineer.id,
        channelId: engineer.dmChannelId,
        filename: 'xss.html',
        mimeType: 'text/html',
        dataBase64: Buffer.from('<script>alert(1)</script>', 'utf-8').toString('base64'),
      }),
    });
    const htmlServe = await fetch(`${daemon.url}/api/attachments/${htmlUp.data.attachment.id}/content`);
    assert.equal(htmlServe.headers.get('content-type'), 'text/plain; charset=utf-8');
    pass('2. File upload, preview, workspace access & XSS header', fileUp.data.attachment.workspaceRelPath);

    // 3. Multimodal vision delivery + attachments-only send + non-vision fallback note
    await jsonFetch(`${daemon.url}/api/providers/local-openai-default`, {
      method: 'PATCH',
      body: JSON.stringify({
        config: { baseUrl: mock.baseUrl, model: 'local-vision-test', contextWindow: 32768, apiKey: '', supportsVision: true },
        maxSlots: 2,
        enabled: true,
      }),
    });
    await jsonFetch(`${daemon.url}/api/providers/local-openai-default/health`, { method: 'POST' });

    const imgTurn = await jsonFetch<{ userMessage: MessageRecord; job: JobRecord }>(
      `${daemon.url}/api/channels/${engineer.dmChannelId}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({ content: '', attachmentIds: [imgAtt.id, fileUp.data.attachment.id] }),
      },
    );
    assert.equal(imgTurn.status, 202);
    const doneVisionJob = await waitForJobDone(daemon.url, imgTurn.data.job.id);
    assert.equal(doneVisionJob.status, 'completed');
    const msgsAfter = (
      await jsonFetch<{ messages: MessageRecord[] }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`)
    ).data.messages;
    const visionReply = [...msgsAfter].reverse().find((m) => m.senderType === 'agent')!;
    assert.ok(visionReply.contentMd.includes('[VISION_RECEIVED:1]'), `Expected vision delivery, got: ${visionReply.contentMd}`);
    assert.ok(visionReply.contentMd.includes('attachments/'), 'Expected file workspace path in model context');

    // Switch to non-vision model and verify graceful path fallback
    await jsonFetch(`${daemon.url}/api/providers/local-openai-default`, {
      method: 'PATCH',
      body: JSON.stringify({
        config: { baseUrl: mock.baseUrl, model: 'local-text-only', contextWindow: 32768, apiKey: '', supportsVision: false },
        maxSlots: 2,
        enabled: true,
      }),
    });
    const imgUp2 = await jsonFetch<{ attachment: MessageAttachmentRecord }>(`${daemon.url}/api/attachments`, {
      method: 'POST',
      body: JSON.stringify({
        agentId: engineer.id,
        channelId: engineer.dmChannelId,
        filename: 'fallback.png',
        mimeType: 'image/png',
        dataBase64: TINY_PNG_BASE64,
      }),
    });
    const nonVisTurn = await jsonFetch<{ job: JobRecord }>(
      `${daemon.url}/api/channels/${engineer.dmChannelId}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({ content: 'Check image', attachmentIds: [imgUp2.data.attachment.id] }),
      },
    );
    await waitForJobDone(daemon.url, nonVisTurn.data.job.id);
    const msgsNonVis = (
      await jsonFetch<{ messages: MessageRecord[] }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`)
    ).data.messages;
    const nonVisReply = [...msgsNonVis].reverse().find((m) => m.senderType === 'agent')!;
    assert.ok(!nonVisReply.contentMd.includes('[VISION_RECEIVED:'), 'Non-vision model should not receive image_url block');
    assert.ok(nonVisReply.contentMd.includes('does not support direct vision input'));
    pass('3. Attachments-only send, vision delivery & non-vision fallback');

    // 4. Inline Teach a Task: cancel -> start -> stop(postToChat=true) -> save updates draft card
    const tCancel = await jsonFetch<{ recording: TeachRecordingRecord }>(`${daemon.url}/api/teach/start`, {
      method: 'POST',
      body: JSON.stringify({ agentId: engineer.id, channelId: engineer.dmChannelId, name: 'Cancelled Flow' }),
    });
    assert.equal(tCancel.status, 201);
    const cancelRes = await jsonFetch<{ ok: boolean }>(`${daemon.url}/api/teach/${tCancel.data.recording.id}/cancel`, {
      method: 'POST',
    });
    assert.equal(cancelRes.status, 200);

    const tLive = await jsonFetch<{ recording: TeachRecordingRecord }>(`${daemon.url}/api/teach/start`, {
      method: 'POST',
      body: JSON.stringify({ agentId: engineer.id, channelId: engineer.dmChannelId }),
    });
    assert.equal(tLive.status, 201);
    const stopRes = await jsonFetch<{ recording: TeachRecordingRecord }>(
      `${daemon.url}/api/teach/${tLive.data.recording.id}/stop`,
      {
        method: 'POST',
        body: JSON.stringify({ channelId: engineer.dmChannelId, postToChat: true, name: 'Inline Demo Flow' }),
      },
    );
    assert.equal(stopRes.status, 200);
    assert.equal(stopRes.data.recording.status, 'drafted');

    const msgsWithDraft = (
      await jsonFetch<{ messages: MessageRecord[] }>(`${daemon.url}/api/channels/${engineer.dmChannelId}/messages`)
    ).data.messages;
    const draftMsg = [...msgsWithDraft].reverse().find((m) => (m.metadata?.teachDraft as TeachDraftCardPayload | undefined)?.recordingId === tLive.data.recording.id);
    assert.ok(draftMsg, 'Expected inline teachDraft message in chat');
    assert.equal((draftMsg.metadata.teachDraft as TeachDraftCardPayload).status, 'drafted');

    const saveRes = await jsonFetch<{ skillFilename: string }>(`${daemon.url}/api/teach/${tLive.data.recording.id}/save`, {
      method: 'POST',
      body: JSON.stringify({
        filename: 'inline-demo-flow.md',
        content: stopRes.data.recording.draftSkillMd,
      }),
    });
    assert.equal(saveRes.status, 200);
    const updatedDraftMsg = daemon.store.getMessage(draftMsg.id)!;
    assert.equal((updatedDraftMsg.metadata.teachDraft as TeachDraftCardPayload).status, 'saved');
    assert.equal((updatedDraftMsg.metadata.teachDraft as TeachDraftCardPayload).savedSkillFilename, 'inline-demo-flow.md');
    pass('4. Inline Teach a Task cancel, draft card in chat & save transition');

    console.log('\nALL 4 COMPOSER & ATTACHMENT CHECKS PASSED.');
  } finally {
    await daemon.close().catch(() => {});
    await mock.close().catch(() => {});
    if (prevForce === undefined) delete process.env.CC_TEACH_FORCE_HEADLESS;
    else process.env.CC_TEACH_FORCE_HEADLESS = prevForce;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\nCOMPOSER VERIFICATION FAILED:', err);
  process.exit(1);
});

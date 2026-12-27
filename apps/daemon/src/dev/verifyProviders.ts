import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentRecord,
  JobRecord,
  MessageAttachmentRecord,
  MessageRecord,
  ProviderAuthSession,
  ProviderCliInstallSession,
  ProviderFamilyCatalogItem,
  ProviderRecord,
} from '@command-center/shared';
import { createDaemonApp } from '../index.js';
import { AnthropicApiAdapter } from '../providers/anthropicApiAdapter.js';
import { ClaudeCliAdapter } from '../providers/claudeCliAdapter.js';
import { CliInstallManager } from '../providers/cliInstallManager.js';
import { FireworksApiAdapter } from '../providers/fireworksApiAdapter.js';
import { buildGeminiThinkingConfig, GeminiApiAdapter } from '../providers/geminiApiAdapter.js';
import { GoogleAcpAdapter } from '../providers/googleAcpAdapter.js';
import { GrokCliAdapter } from '../providers/grokCliAdapter.js';
import { OpenAIApiAdapter } from '../providers/openaiApiAdapter.js';
import { OpenRouterApiAdapter } from '../providers/openRouterApiAdapter.js';
import { resolveNpmSpawnTarget } from '../providers/processUtils.js';
import { XaiApiAdapter } from '../providers/xaiApiAdapter.js';
import type { TurnEvent } from '../providers/types.js';
import { startMockOpenAIServer } from './mockOpenAIServer.js';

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

interface MockControl {
  anthropicStatus: number;
  openaiStatus: number;
  xaiStatus: number;
  fireworksStatus: number;
  openRouterStatus: number;
  capturedAnthropicBody: Record<string, unknown> | null;
  capturedOpenAIBody: Record<string, unknown> | null;
  capturedXaiBody: Record<string, unknown> | null;
  capturedFireworksBody: Record<string, unknown> | null;
  capturedFireworksAuth: string | null;
  capturedOpenRouterBody: Record<string, unknown> | null;
  capturedOpenRouterAuth: string | null;
  capturedOpenRouterTitle: string | null;
  openRouterKeyHits: number;
}

function startMultiApiMockServer(ctrl: MockControl): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      const urlPath = req.url ?? '/';
      const chunks: Buffer[] = [];
      for await (const ch of req) chunks.push(ch as Buffer);
      const rawBody = Buffer.concat(chunks).toString('utf-8');
      let body: Record<string, unknown> | null = null;
      if (rawBody) {
        try {
          body = JSON.parse(rawBody) as Record<string, unknown>;
        } catch {
          body = null;
        }
      }

      // Fireworks control-plane account & fine-tuned model discovery endpoints
      if (req.method === 'GET' && urlPath === '/fireworks/v1/accounts') {
        ctrl.capturedFireworksAuth = req.headers.authorization ?? null;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            accounts: [
              { name: 'accounts/sample-org', state: 'READY' },
              { name: 'accounts/fireworks', state: 'READY' },
            ],
          }),
        );
        return;
      }
      if (req.method === 'GET' && urlPath.split('?')[0] === '/fireworks/v1/accounts/sample-org/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            models: [
              {
                name: 'accounts/sample-org/models/finetuned-lora-r64',
                displayName: 'Finetuned LoRA r64',
                kind: 'HF_PEFT_ADDON',
                state: 'READY',
                peftDetails: { baseModel: 'accounts/fireworks/models/deepseek-v4p1-flash-1214' },
              },
              {
                name: 'accounts/sample-org/models/deleted-old-model',
                state: 'DELETED',
              },
              {
                name: 'accounts/sample-org/models/org-embed-v1',
                kind: 'EMBEDDING',
                state: 'READY',
              },
            ],
          }),
        );
        return;
      }

      // Model list endpoints
      if (req.method === 'GET' && urlPath.endsWith('/models')) {
        if (urlPath.startsWith('/anthropic')) {
          if (ctrl.anthropicStatus !== 200) {
            res.writeHead(ctrl.anthropicStatus, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { message: 'Invalid x-api-key' } }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [{ id: 'claude-sonnet-4-5', display_name: 'Claude Sonnet 4.5' }] }));
          return;
        }
        if (urlPath.startsWith('/openai')) {
          if (ctrl.openaiStatus !== 200) {
            res.writeHead(ctrl.openaiStatus, {
              'Content-Type': 'application/json',
              ...(ctrl.openaiStatus === 429 ? { 'Retry-After': '15' } : {}),
            });
            res.end(JSON.stringify({ error: { message: 'Rate limit exceeded' } }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [{ id: 'gpt-5' }, { id: 'gpt-5-mini' }] }));
          return;
        }
        if (urlPath.startsWith('/xai')) {
          if (ctrl.xaiStatus !== 200) {
            res.writeHead(ctrl.xaiStatus, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { message: 'xAI error' } }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [{ id: 'grok-4' }, { id: 'grok-3-mini' }] }));
          return;
        }
        if (urlPath.startsWith('/fireworks')) {
          ctrl.capturedFireworksAuth = req.headers.authorization ?? null;
          if (ctrl.fireworksStatus !== 200) {
            res.writeHead(ctrl.fireworksStatus, {
              'Content-Type': 'application/json',
              ...(ctrl.fireworksStatus === 429 ? { 'Retry-After': '12' } : {}),
            });
            res.end(
              JSON.stringify({
                error: {
                  message: ctrl.fireworksStatus === 429 ? 'Rate limit exceeded' : 'Invalid Fireworks API key',
                },
              }),
            );
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              data: [
                {
                  id: 'accounts/fireworks/models/deepseek-v4p1-flash',
                  context_length: 256000,
                  supports_image_input: false,
                  supports_tools: true,
                },
                {
                  id: 'accounts/fireworks/models/deepseek-v4p1-flash-1214',
                  context_length: 1000000,
                  supports_image_input: true,
                  supports_tools: true,
                },
                {
                  id: 'accounts/sample-org/models/inference-peft-chat',
                  kind: 'HF_PEFT_ADDON',
                  context_length: 256000,
                  supports_image_input: true,
                  supports_tools: true,
                },
                {
                  id: 'accounts/fireworks/models/custom-vl-model',
                  context_length: 128000,
                  supports_image_input: true,
                  supports_tools: true,
                },
                {
                  id: 'accounts/fireworks/models/flux-1-dev',
                },
                {
                  id: 'accounts/fireworks/models/nomic-embed-text-v1.5',
                },
                {
                  id: 'accounts/fireworks/models/some-non-chat-endpoint',
                  supports_chat: false,
                },
              ],
            }),
          );
          return;
        }
      }

      // Anthropic Messages API
      if (req.method === 'POST' && urlPath === '/anthropic/v1/messages') {
        ctrl.capturedAnthropicBody = body;
        if (ctrl.anthropicStatus !== 200) {
          res.writeHead(ctrl.anthropicStatus, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Unauthorized Anthropic token' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 21 } } })}\n\n`);
        res.write(`event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}\n\n`);
        res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Anthropic ' } })}\n\n`);
        res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'SSE OK' } })}\n\n`);
        res.write(`event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu_1', name: 'echo_tool', input: {} } })}\n\n`);
        res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"q":"test"}' } })}\n\n`);
        res.write(`event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 1 })}\n\n`);
        res.write(`event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 9 } })}\n\n`);
        res.write(`event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`);
        res.end();
        return;
      }

      // OpenAI Responses API
      if (req.method === 'POST' && urlPath === '/openai/v1/responses') {
        ctrl.capturedOpenAIBody = body;
        if (ctrl.openaiStatus !== 200) {
          res.writeHead(ctrl.openaiStatus, {
            'Content-Type': 'application/json',
            ...(ctrl.openaiStatus === 429 ? { 'Retry-After': '12' } : {}),
          });
          res.end(JSON.stringify({ error: { message: 'Quota rate limit hit' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'OpenAI ' })}\n\n`);
        res.write(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'Responses OK' })}\n\n`);
        res.write(`event: response.output_item.done\ndata: ${JSON.stringify({ type: 'response.output_item.done', item: { type: 'function_call', call_id: 'fc_1', name: 'echo_tool', arguments: '{"k":"v"}' } })}\n\n`);
        res.write(`event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: { model: 'gpt-5', usage: { input_tokens: 18, output_tokens: 7 } } })}\n\n`);
        res.end();
        return;
      }

      // xAI Chat Completions API
      if (req.method === 'POST' && urlPath === '/xai/v1/chat/completions') {
        ctrl.capturedXaiBody = body;
        if (ctrl.xaiStatus !== 200) {
          res.writeHead(ctrl.xaiStatus, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'xAI unauthorized' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'xAI Grok ' } }], model: 'grok-4' })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'API OK', tool_calls: [{ index: 0, id: 'xt_1', function: { name: 'echo_tool', arguments: '{"a":1}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 14, completion_tokens: 6 } })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      // OpenRouter key verification endpoint (validates key unlike public /models)
      if (req.method === 'GET' && urlPath === '/openrouter/api/v1/key') {
        ctrl.openRouterKeyHits += 1;
        ctrl.capturedOpenRouterAuth = req.headers.authorization ?? null;
        ctrl.capturedOpenRouterTitle = typeof req.headers['x-title'] === 'string' ? req.headers['x-title'] : null;
        if (ctrl.openRouterStatus !== 200) {
          res.writeHead(ctrl.openRouterStatus, {
            'Content-Type': 'application/json',
            ...(ctrl.openRouterStatus === 429 ? { 'Retry-After': '10' } : {}),
          });
          res.end(
            JSON.stringify({
              error: {
                message: ctrl.openRouterStatus === 429 ? 'Rate limit exceeded' : 'Invalid OpenRouter API key',
              },
            }),
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: { label: 'verify-key', limit: null } }));
        return;
      }

      // OpenRouter public models list endpoint
      if (req.method === 'GET' && urlPath === '/openrouter/api/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [
              {
                id: 'openrouter/auto',
                name: 'Auto Router',
                context_length: 200000,
                architecture: { modality: 'text+image->text', input_modalities: ['text', 'image'], output_modalities: ['text'] },
                supported_parameters: ['tools', 'reasoning'],
              },
              {
                id: 'mistralai/mistral-large-vision',
                name: 'Mistral Large Vision',
                context_length: 131072,
                architecture: { modality: 'text+image->text', input_modalities: ['text', 'image'], output_modalities: ['text'] },
                supported_parameters: ['tools', 'reasoning'],
              },
              {
                id: 'black-forest-labs/flux-pro',
                name: 'Flux Pro',
                architecture: { modality: 'text->image', input_modalities: ['text'], output_modalities: ['image'] },
              },
              {
                id: 'openai/text-embedding-3-large',
                name: 'Text Embedding 3 Large',
              },
            ],
          }),
        );
        return;
      }

      // Fireworks AI Chat Completions API (OpenAI-compatible SSE)
      if (req.method === 'POST' && urlPath.startsWith('/fireworks') && urlPath.endsWith('/chat/completions')) {
        ctrl.capturedFireworksBody = body;
        ctrl.capturedFireworksAuth = req.headers.authorization ?? null;
        if (ctrl.fireworksStatus !== 200) {
          res.writeHead(ctrl.fireworksStatus, {
            'Content-Type': 'application/json',
            ...(ctrl.fireworksStatus === 429 ? { 'Retry-After': '12' } : {}),
          });
          res.end(
            JSON.stringify({
              error: {
                message: ctrl.fireworksStatus === 429 ? 'Rate limit exceeded' : 'Invalid Fireworks API key',
              },
            }),
          );
          return;
        }
        const promptText = JSON.stringify(body?.messages ?? '');
        if (promptText.includes('__HANG__')) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'start ' } }] })}\n\n`);
          const timer = setInterval(() => {
            if (res.writableEnded || res.destroyed) {
              clearInterval(timer);
              return;
            }
            res.write(': keepalive\n\n');
          }, 50);
          req.on('close', () => clearInterval(timer));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'thinking step' } }], model: 'accounts/fireworks/models/deepseek-v4p1-flash' })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Fireworks ' } }], model: 'accounts/fireworks/models/deepseek-v4p1-flash' })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'API OK', tool_calls: [{ index: 0, id: 'fw_1', function: { name: 'echo_tool', arguments: '{"fw":1}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 18, completion_tokens: 7 } })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      // OpenRouter Chat Completions API (OpenAI-compatible SSE)
      if (req.method === 'POST' && urlPath === '/openrouter/api/v1/chat/completions') {
        ctrl.capturedOpenRouterBody = body;
        ctrl.capturedOpenRouterAuth = req.headers.authorization ?? null;
        ctrl.capturedOpenRouterTitle = typeof req.headers['x-title'] === 'string' ? req.headers['x-title'] : null;
        if (ctrl.openRouterStatus !== 200) {
          res.writeHead(ctrl.openRouterStatus, {
            'Content-Type': 'application/json',
            ...(ctrl.openRouterStatus === 429 ? { 'Retry-After': '10' } : {}),
          });
          res.end(
            JSON.stringify({
              error: {
                message: ctrl.openRouterStatus === 429 ? 'Rate limit exceeded' : 'Invalid OpenRouter API key',
              },
            }),
          );
          return;
        }
        const promptText = JSON.stringify(body?.messages ?? '');
        if (promptText.includes('__HANG__')) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'start ' } }] })}\n\n`);
          const timer = setInterval(() => {
            if (res.writableEnded || res.destroyed) {
              clearInterval(timer);
              return;
            }
            res.write(': keepalive\n\n');
          }, 50);
          req.on('close', () => clearInterval(timer));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning: 'or-thinking' } }], model: 'openrouter/auto' })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'OpenRouter ' } }], model: 'openrouter/auto' })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'API OK', tool_calls: [{ index: 0, id: 'or_1', function: { name: 'echo_tool', arguments: '{"or":1}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 22, completion_tokens: 9 } })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((resClose) => server.close(() => resClose())),
      });
    });
  });
}

function writeMockCliScripts(dir: string): {
  claudeScript: string;
  codexScript: string;
  grokScript: string;
  hangScript: string;
  pidFile: string;
  argsLogFile: string;
} {
  const argsLogFile = path.join(dir, 'cli-args.log');
  const claudeScript = path.join(dir, 'mock-claude.mjs');
  fs.writeFileSync(
    claudeScript,
    `
import fs from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('claude 1.9.0-mock'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'status') { console.log('{"loggedIn":true}'); process.exit(0); }
fs.appendFileSync(${JSON.stringify(argsLogFile)}, JSON.stringify({ cli: 'claude', args }) + '\\n');
let buf = '';
process.stdin.on('data', (c) => buf += c);
process.stdin.on('end', () => {
  console.log(JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'ClaudeCLI:' } }));
  console.log(JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'OK' } }));
  console.log(JSON.stringify({ type: 'result', usage: { input_tokens: 10, output_tokens: 4 } }));
});
`.trimStart(),
  );

  const codexScript = path.join(dir, 'mock-codex.mjs');
  fs.writeFileSync(
    codexScript,
    `
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('codex 0.42.0-mock'); process.exit(0); }
if (args[0] === 'login' && args[1] === 'status') { console.log('Logged in using ChatGPT'); process.exit(0); }
let buf = '';
process.stdin.on('data', (c) => buf += c);
process.stdin.on('end', () => {
  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'CodexCLI:OK' } }));
  console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 12, output_tokens: 5 } }));
});
`.trimStart(),
  );

  const grokScript = path.join(dir, 'mock-grok.mjs');
  fs.writeFileSync(
    grokScript,
    `
import fs from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('grok 0.8.0-mock'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'status') { console.log('Authenticated as user@x.ai'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'login') {
  console.log('To sign in, visit https://auth.x.ai/device and enter code: WXYZ-9876');
  setTimeout(() => { console.log('Authentication complete'); process.exit(0); }, 220);
} else {
  fs.appendFileSync(${JSON.stringify(argsLogFile)}, JSON.stringify({ cli: 'grok', args }) + '\\n');
  let buf = '';
  process.stdin.on('data', (c) => buf += c);
  process.stdin.on('end', () => {
    console.log(JSON.stringify({ type: 'text_delta', text: 'GrokCLI:' }));
    console.log(JSON.stringify({ type: 'text_delta', text: 'OK' }));
    console.log(JSON.stringify({ type: 'usage', input_tokens: 11, output_tokens: 3 }));
  });
}
`.trimStart(),
  );

  const pidFile = path.join(dir, 'hang-child.pid');
  const hangScript = path.join(dir, 'mock-hang.mjs');
  fs.writeFileSync(
    hangScript,
    `
import fs from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('hang-cli 1.0'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'status') { console.log('Authenticated'); process.exit(0); }
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
console.log(JSON.stringify({ type: 'text_delta', text: 'working...' }));
setInterval(() => {}, 1000);
`.trimStart(),
  );

  return { claudeScript, codexScript, grokScript, hangScript, pidFile, argsLogFile };
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-providers-verify-'));
  const ctrl: MockControl = {
    anthropicStatus: 200,
    openaiStatus: 200,
    xaiStatus: 200,
    fireworksStatus: 200,
    openRouterStatus: 200,
    capturedAnthropicBody: null,
    capturedOpenAIBody: null,
    capturedXaiBody: null,
    capturedFireworksBody: null,
    capturedFireworksAuth: null,
    capturedOpenRouterBody: null,
    capturedOpenRouterAuth: null,
    capturedOpenRouterTitle: null,
    openRouterKeyHits: 0,
  };
  const apiMock = await startMultiApiMockServer(ctrl);
  const localMock = await startMockOpenAIServer({ port: 0, delayMs: 10 });
  const cliScripts = writeMockCliScripts(tempDir);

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
    // ── Check 1: Official API adapters + Vault-only API key storage ─────────
    const fakeAnthropicKey = 'sk-ant-verify-secret-12345';
    const fakeOpenAIKey = 'sk-proj-verify-secret-67890';
    const fakeXaiKey = 'xai-verify-secret-abcde';

    const createAnth = await jsonFetch<{ provider: ProviderRecord }>(`${daemon.url}/api/providers`, {
      method: 'POST',
      body: JSON.stringify({
        id: 'claude-api-test',
        name: 'Claude API Test',
        kind: 'anthropic_api',
        config: {
          baseUrl: `${apiMock.url}/anthropic`,
          model: 'claude-sonnet-4-5',
          apiKey: fakeAnthropicKey,
        },
        maxSlots: 2,
        enabled: true,
      }),
    });
    assert.equal(createAnth.status, 201);
    assert.ok(createAnth.data.provider.config.vaultKeyHandle, 'API key should be migrated into Vault handle');
    assert.ok(!createAnth.data.provider.config.apiKey, 'API key must not be returned in provider config');

    const createOai = await jsonFetch<{ provider: ProviderRecord }>(`${daemon.url}/api/providers`, {
      method: 'POST',
      body: JSON.stringify({
        id: 'openai-api-test',
        name: 'OpenAI API Test',
        kind: 'openai_api',
        config: {
          baseUrl: `${apiMock.url}/openai/v1`,
          model: 'gpt-5',
          apiKey: fakeOpenAIKey,
        },
        maxSlots: 2,
        enabled: true,
      }),
    });
    assert.equal(createOai.status, 201);
    assert.ok(createOai.data.provider.config.vaultKeyHandle);
    assert.ok(!createOai.data.provider.config.apiKey, 'API key must not be returned in provider config');

    const createXai = await jsonFetch<{ provider: ProviderRecord }>(`${daemon.url}/api/providers`, {
      method: 'POST',
      body: JSON.stringify({
        id: 'xai-api-test',
        name: 'xAI API Test',
        kind: 'xai_api',
        config: {
          baseUrl: `${apiMock.url}/xai/v1`,
          model: 'grok-4',
          apiKey: fakeXaiKey,
        },
        maxSlots: 2,
        enabled: true,
      }),
    });
    assert.equal(createXai.status, 201);
    assert.ok(createXai.data.provider.config.vaultKeyHandle);
    assert.ok(!createXai.data.provider.config.apiKey, 'API key must not be returned in provider config');

    // Confirm zero plaintext API keys exist in SQLite providers table
    const rawDbText = fs.readFileSync(path.join(tempDir, 'command-center.db')).toString('latin1');
    assert.ok(!rawDbText.includes(fakeAnthropicKey), 'Anthropic key must never appear plaintext in SQLite');
    assert.ok(!rawDbText.includes(fakeOpenAIKey), 'OpenAI key must never appear plaintext in SQLite');
    assert.ok(!rawDbText.includes(fakeXaiKey), 'xAI key must never appear plaintext in SQLite');

    // Direct adapter stream checks for SSE text + image blocks + tool calls
    const imgAttachment = {
      attachmentId: 'att-verify-dot',
      localPath: path.join(tempDir, 'dot.png'),
      filename: 'dot.png',
      mimeType: 'image/png',
      dataBase64: TINY_PNG_BASE64,
    };
    const tools = [
      {
        name: 'echo_tool',
        description: 'Echoes back',
        inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
      },
    ];
    const noopAuth = async () => ({ allowed: true });

    const collectEvents = async (iter: AsyncIterable<TurnEvent>) => {
      const out: TurnEvent[] = [];
      for await (const ev of iter) out.push(ev);
      return out;
    };

    const anthAdapter = new AnthropicApiAdapter(
      'claude-api-test',
      'Claude API Test',
      createAnth.data.provider.config,
      2,
      undefined,
      daemon.vaultService,
    );
    const anthEvents = await collectEvents(
      anthAdapter.executeTurn({
        runId: 'j-anth',
        agentId: 'a1',
        channelId: 'c1',
        workspaceDir: tempDir,
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'Look at image', images: [imgAttachment] }],
        tools,
        reasoningEffort: 'medium',
        signal: new AbortController().signal,
        onToolAuthorization: noopAuth,
      }),
    );
    assert.equal(
      anthEvents.filter((e) => e.type === 'text_delta').map((e) => e.text).join(''),
      'Anthropic SSE OK',
    );
    assert.ok(anthEvents.some((e) => e.type === 'tool_call_requested' && e.name === 'echo_tool'));
    assert.ok(JSON.stringify(ctrl.capturedAnthropicBody).includes('"type":"image"'));
    assert.ok(JSON.stringify(ctrl.capturedAnthropicBody).includes('"thinking"'));

    const oaiAdapter = new OpenAIApiAdapter(
      'openai-api-test',
      'OpenAI API Test',
      createOai.data.provider.config,
      2,
      undefined,
      daemon.vaultService,
    );
    const oaiEvents = await collectEvents(
      oaiAdapter.executeTurn({
        runId: 'j-oai',
        agentId: 'a1',
        channelId: 'c1',
        workspaceDir: tempDir,
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'Look at image', images: [imgAttachment] }],
        tools,
        reasoningEffort: 'high',
        signal: new AbortController().signal,
        onToolAuthorization: noopAuth,
      }),
    );
    assert.equal(
      oaiEvents.filter((e) => e.type === 'text_delta').map((e) => e.text).join(''),
      'OpenAI Responses OK',
    );
    assert.ok(oaiEvents.some((e) => e.type === 'tool_call_requested' && e.name === 'echo_tool'));
    assert.ok(JSON.stringify(ctrl.capturedOpenAIBody).includes('input_image'));
    assert.ok(JSON.stringify(ctrl.capturedOpenAIBody).includes('"effort":"high"'));

    const xaiAdapter = new XaiApiAdapter(
      'xai-api-test',
      'xAI API Test',
      createXai.data.provider.config,
      2,
      undefined,
      daemon.vaultService,
    );
    const xaiEvents = await collectEvents(
      xaiAdapter.executeTurn({
        runId: 'j-xai',
        agentId: 'a1',
        channelId: 'c1',
        workspaceDir: tempDir,
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'Look at image', images: [imgAttachment] }],
        tools,
        reasoningEffort: 'low',
        signal: new AbortController().signal,
        onToolAuthorization: noopAuth,
      }),
    );
    assert.equal(
      xaiEvents.filter((e) => e.type === 'text_delta').map((e) => e.text).join(''),
      'xAI Grok API OK',
    );
    assert.ok(xaiEvents.some((e) => e.type === 'tool_call_requested' && e.name === 'echo_tool'));
    assert.ok(JSON.stringify(ctrl.capturedXaiBody).includes('image_url'));
    assert.ok(JSON.stringify(ctrl.capturedXaiBody).includes('"reasoning_effort":"low"'));

    pass('1. Official API adapters & Vault-only keys', 'Anthropic + OpenAI Responses + xAI SSE/vision/tools, zero plaintext in SQLite');

    // ── Check 2: Official CLI adapters & missing-CLI detection ───────────────
    const createClaudeCli = await jsonFetch<{ provider: ProviderRecord }>(`${daemon.url}/api/providers`, {
      method: 'POST',
      body: JSON.stringify({
        id: 'claude-cli-test',
        name: 'Claude CLI Test',
        kind: 'claude_cli',
        config: { command: cliScripts.claudeScript, model: 'claude-sonnet-4-5' },
        maxSlots: 2,
        enabled: true,
      }),
    });
    const createCodexCli = await jsonFetch<{ provider: ProviderRecord }>(`${daemon.url}/api/providers`, {
      method: 'POST',
      body: JSON.stringify({
        id: 'codex-cli-test',
        name: 'Codex CLI Test',
        kind: 'codex_cli',
        config: { command: cliScripts.codexScript, model: 'gpt-5' },
        maxSlots: 2,
        enabled: true,
      }),
    });
    const createGrokCli = await jsonFetch<{ provider: ProviderRecord }>(`${daemon.url}/api/providers`, {
      method: 'POST',
      body: JSON.stringify({
        id: 'grok-cli-test',
        name: 'Grok CLI Test',
        kind: 'grok_cli',
        config: { command: cliScripts.grokScript, model: 'grok-4' },
        maxSlots: 2,
        enabled: true,
      }),
    });
    const createMissingCli = await jsonFetch<{ provider: ProviderRecord }>(`${daemon.url}/api/providers`, {
      method: 'POST',
      body: JSON.stringify({
        id: 'missing-claude-cli',
        name: 'Missing Claude CLI',
        kind: 'claude_cli',
        config: { command: 'cc-nonexistent-claude-bin-99999', model: 'claude-sonnet-4-5' },
        maxSlots: 1,
        enabled: true,
      }),
    });
    assert.equal(createClaudeCli.status, 201);
    assert.equal(createCodexCli.status, 201);
    assert.equal(createGrokCli.status, 201);
    assert.equal(createMissingCli.status, 201);

    const missingHealth = await jsonFetch<{ telemetry: { healthStatus: string } }>(
      `${daemon.url}/api/providers/missing-claude-cli/health`,
      { method: 'POST' },
    );
    assert.equal(missingHealth.data.telemetry.healthStatus, 'not_configured');
    const missingProvList = await jsonFetch<{ providers: ProviderRecord[] }>(`${daemon.url}/api/providers`);
    const missingProv = missingProvList.data.providers.find((p) => p.id === 'missing-claude-cli');
    assert.ok(missingProv?.runtimeProbe?.installHint, 'Missing CLI should include install hint');

    const { data: catalogData } = await jsonFetch<{ families: ProviderFamilyCatalogItem[] }>(
      `${daemon.url}/api/providers/catalog`,
    );
    assert.equal(catalogData.families.length, 7);
    assert.deepEqual(
      catalogData.families.map((f) => f.family).sort(),
      ['chatgpt', 'claude', 'fireworks', 'google', 'grok', 'local', 'openrouter'],
    );

    // Run turns through each mock CLI via a test agent
    const testAgentRes = await jsonFetch<{ agent: AgentRecord }>(`${daemon.url}/api/agents`, {
      method: 'POST',
      body: JSON.stringify({
        name: 'Multi-Provider Tester',
        division: 'Operations',
        role: 'Verification',
        primaryProviderId: 'claude-cli-test',
        createIsolatedBrowser: false,
      }),
    });
    assert.equal(testAgentRes.status, 201);
    const agent = testAgentRes.data.agent;
    assert.equal(agent.fallbackProviderId, null, 'Default fallback provider must be null');

    const runPromptAndReadLast = async (prompt: string) => {
      const sent = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${agent.dmChannelId}/messages`, {
        method: 'POST',
        body: JSON.stringify({ content: prompt }),
      });
      assert.equal(sent.status, 202);
      const job = await waitForJobDone(daemon.url, sent.data.job.id);
      const msgs = await jsonFetch<{ messages: MessageRecord[] }>(`${daemon.url}/api/channels/${agent.dmChannelId}/messages`);
      const last = msgs.data.messages[msgs.data.messages.length - 1];
      return { job, last, count: msgs.data.messages.length };
    };

    const r1 = await runPromptAndReadLast('hi claude cli');
    assert.equal(r1.job.status, 'completed', `r1 failed: ${r1.job.errorText} | ${r1.last?.contentMd}`);
    assert.ok(r1.last.contentMd.includes('ClaudeCLI:OK'), `got: ${r1.last.contentMd}`);

    await jsonFetch(`${daemon.url}/api/agents/${agent.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ primaryProviderId: 'codex-cli-test', reasoningEffort: 'high' }),
    });
    const r2 = await runPromptAndReadLast('hi codex cli');
    assert.equal(r2.job.status, 'completed', `r2 failed: ${r2.job.errorText} | ${r2.last?.contentMd}`);
    assert.ok(r2.last.contentMd.includes('CodexCLI:OK'), `got: ${r2.last.contentMd}`);

    await jsonFetch(`${daemon.url}/api/agents/${agent.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ primaryProviderId: 'grok-cli-test', reasoningEffort: 'medium' }),
    });
    const r3 = await runPromptAndReadLast('hi grok cli');
    assert.equal(r3.job.status, 'completed', `r3 failed: ${r3.job.errorText} | ${r3.last?.contentMd}`);
    assert.ok(r3.last.contentMd.includes('GrokCLI:OK'), `got: ${r3.last.contentMd}`);

    pass('2. Official CLI adapters & missing-CLI detection', 'claude/codex/grok mock CLIs streamed + not_configured hint verified');

    // ── Check 3: AuthFlowManager device-code flow ───────────────────────────
    const authStart = await jsonFetch<{ session: ProviderAuthSession }>(
      `${daemon.url}/api/providers/grok-cli-test/auth/start`,
      { method: 'POST' },
    );
    assert.equal(authStart.status, 200);
    let finalAuth: ProviderAuthSession | null = null;
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const st = await jsonFetch<{ session: ProviderAuthSession | null }>(
        `${daemon.url}/api/providers/grok-cli-test/auth/status`,
      );
      if (st.data.session?.status === 'completed') {
        finalAuth = st.data.session;
        break;
      }
      await new Promise((r) => setTimeout(r, 60));
    }
    assert.ok(finalAuth, 'Device-code auth flow should complete');
    assert.equal(finalAuth.verificationUrl, 'https://auth.x.ai/device');
    assert.equal(finalAuth.userCode, 'WXYZ-9876');
    // Wait briefly for post-auth health check
    await new Promise((r) => setTimeout(r, 150));
    const grokAfterAuth = daemon.store.getProvider('grok-cli-test');
    assert.equal(grokAfterAuth?.healthStatus, 'healthy');
    pass('3. Device-code OAuth login flow', 'parsed https://auth.x.ai/device + WXYZ-9876 and refreshed healthy status');

    // ── Check 4: Independent quota / auth-expiry isolation ──────────────────
    const localProv = await jsonFetch<{ provider: ProviderRecord }>(`${daemon.url}/api/providers`, {
      method: 'POST',
      body: JSON.stringify({
        id: 'local-iso-test',
        name: 'Local Isolation Server',
        kind: 'openai_compat',
        config: { baseUrl: localMock.url, model: 'mock-local-7b', contextWindow: 16384 },
        maxSlots: 2,
        enabled: true,
      }),
    });
    assert.equal(localProv.status, 201);

    ctrl.anthropicStatus = 401;
    ctrl.openaiStatus = 429;
    ctrl.xaiStatus = 200;

    const anthTest = await jsonFetch<{ telemetry: { healthStatus: string } }>(`${daemon.url}/api/providers/claude-api-test/health`, {
      method: 'POST',
    });
    assert.equal(anthTest.data.telemetry.healthStatus, 'auth_expired');

    const oaiTest = await jsonFetch<{ telemetry: { healthStatus: string } }>(`${daemon.url}/api/providers/openai-api-test/health`, {
      method: 'POST',
    });
    assert.equal(oaiTest.data.telemetry.healthStatus, 'rate_limited');

    // Grok API & Local stay healthy and complete turns independently
    await jsonFetch(`${daemon.url}/api/agents/${agent.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ primaryProviderId: 'xai-api-test' }),
    });
    const rGrok = await runPromptAndReadLast('still works?');
    assert.equal(rGrok.job.status, 'completed');
    assert.ok(rGrok.last.contentMd.includes('xAI Grok API OK'));

    await jsonFetch(`${daemon.url}/api/agents/${agent.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ primaryProviderId: 'local-iso-test' }),
    });
    const rLocal = await runPromptAndReadLast('local still works?');
    assert.equal(rLocal.job.status, 'completed');

    pass('4. Independent quota & auth-expiry isolation', '401 Claude + 429 OpenAI did not affect Grok or Local');

    // ── Check 5: CLI subprocess kill-switch ─────────────────────────────────
    await jsonFetch(`${daemon.url}/api/providers`, {
      method: 'POST',
      body: JSON.stringify({
        id: 'hang-cli-test',
        name: 'Hang CLI Test',
        kind: 'grok_cli',
        config: { command: cliScripts.hangScript, model: 'grok-4' },
        maxSlots: 1,
        enabled: true,
      }),
    });
    await jsonFetch(`${daemon.url}/api/agents/${agent.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ primaryProviderId: 'hang-cli-test' }),
    });
    const hangSent = await jsonFetch<{ job: JobRecord }>(`${daemon.url}/api/channels/${agent.dmChannelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content: 'hang forever please' }),
    });
    assert.equal(hangSent.status, 202);
    // Wait until child PID file exists
    const pidDeadline = Date.now() + 5000;
    while (!fs.existsSync(cliScripts.pidFile) && Date.now() < pidDeadline) {
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.ok(fs.existsSync(cliScripts.pidFile), 'Hanging mock CLI should have written PID');
    const childPid = Number(fs.readFileSync(cliScripts.pidFile, 'utf-8').trim());
    assert.ok(childPid > 0 && isPidAlive(childPid));

    const cancelStart = Date.now();
    await jsonFetch(`${daemon.url}/api/jobs/${hangSent.data.job.id}/cancel`, { method: 'POST' });
    const cancelledJob = await waitForJobDone(daemon.url, hangSent.data.job.id, 5000);
    const elapsedMs = Date.now() - cancelStart;
    assert.equal(cancelledJob.status, 'cancelled');
    assert.ok(elapsedMs < 2500, `Kill took too long: ${elapsedMs}ms`);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(isPidAlive(childPid), false, `Child PID ${childPid} should be dead after kill-switch`);
    pass('5. CLI subprocess kill-switch', `terminated PID ${childPid} in ${elapsedMs}ms with zero zombie`);

    // ── Check 6: Live per-agent model switching + history preservation ──────
    const beforeMsgs = await jsonFetch<{ messages: MessageRecord[] }>(
      `${daemon.url}/api/channels/${agent.dmChannelId}/messages`,
    );
    const historyCountBefore = beforeMsgs.data.messages.length;
    assert.ok(historyCountBefore >= 6);

    const patch1 = await jsonFetch<{ agent: AgentRecord }>(`${daemon.url}/api/agents/${agent.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        primaryProviderId: 'claude-cli-test',
        modelOverride: 'claude-opus-4-5',
        reasoningEffort: 'high',
      }),
    });
    assert.equal(patch1.data.agent.modelOverride, 'claude-opus-4-5');
    assert.equal(patch1.data.agent.reasoningEffort, 'high');
    assert.equal(patch1.data.agent.fallbackProviderId, null);

    await jsonFetch(`${daemon.url}/api/agents/${agent.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        primaryProviderId: 'codex-cli-test',
        modelOverride: 'gpt-5-mini',
        reasoningEffort: 'low',
      }),
    });
    const afterSwitch1 = await runPromptAndReadLast('verify after switch');
    assert.equal(afterSwitch1.job.status, 'completed');
    assert.ok(afterSwitch1.count > historyCountBefore, 'History must be preserved across provider switches');

    // Quick API attachment sanity unused variable check
    void (null as unknown as MessageAttachmentRecord);

    pass('6. Live per-agent model switching', `preserved ${historyCountBefore} messages, default fallback=null, effort persisted`);

    // ── Check 7: Complete Reasoning Effort Matrix & Adapter Forwarding ──────
    const { data: fullCat } = await jsonFetch<{ families: ProviderFamilyCatalogItem[] }>(
      `${daemon.url}/api/providers/catalog`,
    );
    const findCatModel = (family: string, modelId: string) => {
      const fam = fullCat.families.find((f) => f.family === family);
      assert.ok(fam, `Missing family ${family}`);
      const m = fam.defaultModels.find((x) => x.id === modelId);
      assert.ok(m, `Missing model ${family}/${modelId}`);
      return m;
    };

    assert.deepEqual(findCatModel('google', 'gemini-helium').reasoningLevels, ['minimal', 'low', 'medium', 'high', 'xhigh']);
    assert.deepEqual(findCatModel('google', 'gemini-4-carbon').reasoningLevels, ['low', 'medium', 'high']);
    assert.deepEqual(findCatModel('google', 'gemini-4-neon').reasoningLevels, ['low', 'medium', 'high', 'xhigh']);
    assert.deepEqual(findCatModel('google', 'gemini-4-argon').reasoningLevels, ['low', 'medium', 'high']);
    assert.deepEqual(findCatModel('google', 'claude-opus-5-5').reasoningLevels, ['low', 'medium', 'high', 'max']);
    assert.deepEqual(findCatModel('google', 'claude-sonnet-5-5').reasoningLevels, ['low', 'medium', 'high', 'max']);

    // Google ACP exposes Google-hosted Claude 5.5 models; direct Gemini API excludes them
    const gAcpCatIds = new GoogleAcpAdapter('g-acp-cat', 'G ACP', { command: 'gemini', args: ['--acp'] }, 1)
      .getModelCatalog()
      .map((m) => m.id);
    assert.ok(gAcpCatIds.includes('claude-opus-5-5') && gAcpCatIds.includes('claude-sonnet-5-5'), 'GoogleAcpAdapter must include Google-hosted Claude 5.5 models');
    const gApiCatIds = new GeminiApiAdapter('g-api-cat', 'G API', { model: 'gemini-helium' }, 1)
      .getModelCatalog()
      .map((m) => m.id);
    assert.ok(gApiCatIds.includes('gemini-helium'), 'GeminiApiAdapter must include gemini-helium');
    assert.ok(!gApiCatIds.includes('claude-opus-5-5') && !gApiCatIds.includes('claude-sonnet-5-5'), 'GeminiApiAdapter must exclude partner Claude models');

    for (const cid of ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-fable-5-2']) {
      const cm = findCatModel('claude', cid);
      assert.equal(cm.supportsReasoningEffort, true, `${cid} must support reasoning effort`);
      assert.deepEqual(cm.reasoningLevels, ['low', 'medium', 'high', 'xhigh', 'max']);
    }

    assert.deepEqual(findCatModel('chatgpt', 'gpt-6.3-astra').reasoningLevels, ['low', 'medium', 'high', 'xhigh', 'max']);
    assert.deepEqual(findCatModel('chatgpt', 'gpt-6.2-sol').reasoningLevels, ['none', 'minimal', 'low', 'medium', 'high', 'xhigh']);
    assert.deepEqual(findCatModel('chatgpt', 'gpt-6.1-terra').reasoningLevels, ['none', 'minimal', 'low', 'medium', 'high', 'xhigh']);
    assert.deepEqual(findCatModel('chatgpt', 'gpt-6-luna').reasoningLevels, ['none', 'minimal', 'low', 'medium', 'high']);

    assert.deepEqual(findCatModel('grok', 'grok-4.7').reasoningLevels, ['low', 'medium', 'high', 'xhigh']);
    assert.deepEqual(findCatModel('grok', 'grok-build-0.1').reasoningLevels, ['low', 'medium', 'high', 'xhigh']);

    // Gemini thinkingConfig helper
    assert.deepEqual(buildGeminiThinkingConfig(undefined), undefined);
    assert.deepEqual(buildGeminiThinkingConfig('none'), { thinkingBudget: 0 });
    assert.deepEqual(buildGeminiThinkingConfig('minimal'), { thinkingLevel: 'MINIMAL' });
    assert.deepEqual(buildGeminiThinkingConfig('xhigh'), { thinkingLevel: 'XHIGH' });

    // Reset mock API statuses to 200 and verify adapter effort payloads
    ctrl.anthropicStatus = 200;
    ctrl.openaiStatus = 200;
    ctrl.xaiStatus = 200;

    // Anthropic max -> output_config.effort='max' + thinking.budget_tokens>=1024
    await collectEvents(
      anthAdapter.executeTurn({
        runId: 'j-anth-max',
        agentId: 'a1',
        channelId: 'c1',
        workspaceDir: tempDir,
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'deep think' }],
        tools: [],
        modelOverride: 'claude-opus-5-6',
        reasoningEffort: 'max',
        signal: new AbortController().signal,
        onToolAuthorization: noopAuth,
      }),
    );
    assert.deepEqual(ctrl.capturedAnthropicBody?.output_config, { effort: 'max' });
    assert.ok(Number((ctrl.capturedAnthropicBody?.thinking as { budget_tokens?: number })?.budget_tokens) >= 1024);

    // OpenAI gpt-6.2-sol + minimal, gpt-6.3-astra + max, gpt-6.3-astra + none -> clamps to low
    await collectEvents(
      oaiAdapter.executeTurn({
        runId: 'j-oai-min',
        agentId: 'a1',
        channelId: 'c1',
        workspaceDir: tempDir,
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'fast' }],
        tools: [],
        modelOverride: 'gpt-6.2-sol',
        reasoningEffort: 'minimal',
        signal: new AbortController().signal,
        onToolAuthorization: noopAuth,
      }),
    );
    assert.deepEqual(ctrl.capturedOpenAIBody?.reasoning, { effort: 'minimal' });

    await collectEvents(
      oaiAdapter.executeTurn({
        runId: 'j-oai-max',
        agentId: 'a1',
        channelId: 'c1',
        workspaceDir: tempDir,
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'max' }],
        tools: [],
        modelOverride: 'gpt-6.3-astra',
        reasoningEffort: 'max',
        signal: new AbortController().signal,
        onToolAuthorization: noopAuth,
      }),
    );
    assert.deepEqual(ctrl.capturedOpenAIBody?.reasoning, { effort: 'max' });

    await collectEvents(
      oaiAdapter.executeTurn({
        runId: 'j-oai-none-clamp',
        agentId: 'a1',
        channelId: 'c1',
        workspaceDir: tempDir,
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'clamp' }],
        tools: [],
        modelOverride: 'gpt-6.3-astra',
        reasoningEffort: 'none',
        signal: new AbortController().signal,
        onToolAuthorization: noopAuth,
      }),
    );
    assert.deepEqual(ctrl.capturedOpenAIBody?.reasoning, { effort: 'low' });

    // xAI grok-4.7 + xhigh, grok-build-0.1 + medium, grok-4.7 + none -> clamps to low
    await collectEvents(
      xaiAdapter.executeTurn({
        runId: 'j-xai-xhigh',
        agentId: 'a1',
        channelId: 'c1',
        workspaceDir: tempDir,
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'xhigh' }],
        tools: [],
        modelOverride: 'grok-4.7',
        reasoningEffort: 'xhigh',
        signal: new AbortController().signal,
        onToolAuthorization: noopAuth,
      }),
    );
    assert.equal(ctrl.capturedXaiBody?.reasoning_effort, 'xhigh');

    await collectEvents(
      xaiAdapter.executeTurn({
        runId: 'j-xai-build',
        agentId: 'a1',
        channelId: 'c1',
        workspaceDir: tempDir,
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'build' }],
        tools: [],
        modelOverride: 'grok-build-0.1',
        reasoningEffort: 'medium',
        signal: new AbortController().signal,
        onToolAuthorization: noopAuth,
      }),
    );
    assert.equal(ctrl.capturedXaiBody?.reasoning_effort, 'medium');

    await collectEvents(
      xaiAdapter.executeTurn({
        runId: 'j-xai-none-clamp',
        agentId: 'a1',
        channelId: 'c1',
        workspaceDir: tempDir,
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'clamp' }],
        tools: [],
        modelOverride: 'grok-4.7',
        reasoningEffort: 'none',
        signal: new AbortController().signal,
        onToolAuthorization: noopAuth,
      }),
    );
    assert.equal(ctrl.capturedXaiBody?.reasoning_effort, 'low');

    // CLI adapters: ClaudeCliAdapter passes --effort max / xhigh; GrokCliAdapter passes --effort xhigh
    if (fs.existsSync(cliScripts.argsLogFile)) fs.unlinkSync(cliScripts.argsLogFile);
    const claudeCliDirect = new ClaudeCliAdapter('cc-d', 'Claude Direct', { command: cliScripts.claudeScript, model: 'claude-opus-5-6' }, 1);
    await collectEvents(
      claudeCliDirect.executeTurn({
        runId: 'j-cc-max',
        agentId: 'a1',
        channelId: 'c1',
        workspaceDir: tempDir,
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
        reasoningEffort: 'max',
        signal: new AbortController().signal,
        onToolAuthorization: noopAuth,
      }),
    );
    await collectEvents(
      claudeCliDirect.executeTurn({
        runId: 'j-cc-xhigh',
        agentId: 'a1',
        channelId: 'c1',
        workspaceDir: tempDir,
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
        reasoningEffort: 'xhigh',
        signal: new AbortController().signal,
        onToolAuthorization: noopAuth,
      }),
    );
    const grokCliDirect = new GrokCliAdapter('gk-d', 'Grok Direct', { command: cliScripts.grokScript, model: 'grok-4.7' }, 1);
    await collectEvents(
      grokCliDirect.executeTurn({
        runId: 'j-gk-xhigh',
        agentId: 'a1',
        channelId: 'c1',
        workspaceDir: tempDir,
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
        reasoningEffort: 'xhigh',
        signal: new AbortController().signal,
        onToolAuthorization: noopAuth,
      }),
    );
    const cliLogs = fs
      .readFileSync(cliScripts.argsLogFile, 'utf-8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { cli: string; args: string[] });
    assert.ok(cliLogs.some((l) => l.cli === 'claude' && l.args.includes('--effort') && l.args[l.args.indexOf('--effort') + 1] === 'max'), 'Claude CLI must forward --effort max');
    assert.ok(cliLogs.some((l) => l.cli === 'claude' && l.args.includes('--effort') && l.args[l.args.indexOf('--effort') + 1] === 'xhigh'), 'Claude CLI must forward --effort xhigh');
    assert.ok(cliLogs.some((l) => l.cli === 'grok' && l.args.includes('--effort') && l.args[l.args.indexOf('--effort') + 1] === 'xhigh'), 'Grok CLI must forward --effort xhigh');

    // PATCH persistence for none, minimal, xhigh, max
    for (const effort of ['none', 'minimal', 'xhigh', 'max'] as const) {
      const p = await jsonFetch<{ agent: AgentRecord }>(`${daemon.url}/api/agents/${agent.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ reasoningEffort: effort }),
      });
      assert.equal(p.status, 200, `PATCH reasoningEffort=${effort} returned ${p.status}`);
      assert.equal(p.data.agent.reasoningEffort, effort);
    }

    pass('7. Complete reasoning effort matrix & forwarding', 'all 4 cloud families + Gemini/Anthropic/OpenAI/xAI/ClaudeCLI/GrokCLI + PATCH verified');

    // ── Check 8: Fireworks AI API key (Vault storage, filtering, streaming, vision, tools, errors & abort)
    const fakeFireworksKey = 'fw_verify_secret_998877';
    const createFw = await jsonFetch<{ provider: ProviderRecord }>(`${daemon.url}/api/providers`, {
      method: 'POST',
      body: JSON.stringify({
        id: 'fireworks-api-test',
        name: 'Fireworks AI Test',
        kind: 'fireworks_api',
        config: {
          baseUrl: `${apiMock.url}/fireworks/inference/v1`,
          model: 'accounts/fireworks/models/deepseek-v4p1-flash',
        },
        maxSlots: 2,
        enabled: true,
      }),
    });
    assert.equal(createFw.status, 201);
    assert.equal(createFw.data.provider.healthStatus, 'not_configured', 'Missing Fireworks key should report not_configured');

    const saveKeyRes = await jsonFetch<{ provider: ProviderRecord }>(
      `${daemon.url}/api/providers/fireworks-api-test/api-key`,
      { method: 'POST', body: JSON.stringify({ apiKey: fakeFireworksKey }) },
    );
    assert.equal(saveKeyRes.status, 200);
    assert.ok(saveKeyRes.data.provider.config.vaultKeyHandle, 'Fireworks API key must be stored in Vault');
    assert.ok(!saveKeyRes.data.provider.config.apiKey, 'Fireworks plaintext key must never be returned');
    assert.equal(saveKeyRes.data.provider.healthStatus, 'healthy');
    assert.equal(ctrl.capturedFireworksAuth, `Bearer ${fakeFireworksKey}`);

    const vaultEntry = daemon.vaultService.getSafeMetadata(String(saveKeyRes.data.provider.config.vaultKeyHandle));
    assert.equal(vaultEntry?.domainScope, 'api.fireworks.ai');

    const fwDbText = fs.readFileSync(path.join(tempDir, 'command-center.db')).toString('latin1');
    assert.ok(!fwDbText.includes(fakeFireworksKey), 'Fireworks API key must never appear plaintext in SQLite');

    const refreshRes = await jsonFetch<{
      models: Array<{
        id: string;
        label: string;
        supportsVision: boolean;
        supportsTools: boolean;
        supportsReasoningEffort: boolean;
        contextWindow: number;
      }>;
    }>(
      `${daemon.url}/api/providers/fireworks-api-test/refresh-models`,
      { method: 'POST' },
    );
    assert.equal(refreshRes.status, 200);
    const ids = refreshRes.data.models.map((m) => m.id);
    assert.ok(ids.includes('accounts/fireworks/models/deepseek-v4p1-flash'));
    assert.ok(ids.includes('accounts/fireworks/models/kimi-k3p1-pro'));
    assert.ok(ids.includes('accounts/fireworks/models/qwen3-coder-480b-a35b-instruct'));
    assert.ok(ids.includes('accounts/fireworks/models/llama4-maverick-instruct-basic'));
    assert.ok(ids.includes('accounts/fireworks/models/custom-vl-model'));
    assert.ok(ids.includes('accounts/sample-org/models/finetuned-lora-r64'), 'Auto-discovered account PEFT/LoRA model must be included');
    assert.ok(ids.includes('accounts/sample-org/models/inference-peft-chat'), 'HF_PEFT_ADDON chat model from /inference/v1/models must NOT be filtered out');
    assert.ok(!ids.includes('accounts/sample-org/models/deleted-old-model'), 'DELETED account model must be filtered out');
    assert.ok(!ids.includes('accounts/sample-org/models/org-embed-v1'), 'EMBEDDING account model must be filtered out');
    assert.ok(!ids.some((id) => /flux|embed|some-non-chat-endpoint/i.test(id)), 'Non-chat models (flux/embed/supports_chat=false) must be filtered out');

    const loraIdx = ids.indexOf('accounts/sample-org/models/finetuned-lora-r64');
    const infPeftIdx = ids.indexOf('accounts/sample-org/models/inference-peft-chat');
    const curatedFirstIdx = ids.indexOf('accounts/fireworks/models/deepseek-v4p1-flash');
    assert.ok(loraIdx < curatedFirstIdx && infPeftIdx < curatedFirstIdx, 'Account models must appear ahead of curated models');
    const loraEntry = refreshRes.data.models[loraIdx]!;
    assert.equal(loraEntry.label, 'Finetuned LoRA r64');
    assert.equal(loraEntry.contextWindow, 1_000_000, 'Account PEFT model must inherit 1M contextWindow from peftDetails.baseModel');
    assert.equal(loraEntry.supportsVision, true, 'Account PEFT model must inherit supportsVision from peftDetails.baseModel');
    assert.equal(loraEntry.supportsTools, true, 'Account PEFT model must inherit supportsTools from peftDetails.baseModel');
    assert.equal(loraEntry.supportsReasoningEffort, true, 'Account PEFT model must inherit supportsReasoningEffort from peftDetails.baseModel');

    const customIdx = ids.indexOf('accounts/fireworks/models/custom-vl-model');
    assert.ok(customIdx > curatedFirstIdx, 'Curated models must stay ahead of extra discovered models');
    assert.ok(customIdx > ids.indexOf('accounts/fireworks/models/llama4-maverick-instruct-basic'), 'All curated models must precede extra discovered models');
    const customVl = refreshRes.data.models[customIdx]!;
    assert.equal(customVl.label, 'custom-vl-model');
    assert.equal(customVl.supportsVision, true);
    assert.equal(customVl.contextWindow, 128000);

    // Updating default model via PATCH must preserve vaultKeyHandle AND live-refreshed catalog
    const patchDefault = await jsonFetch<{ provider: ProviderRecord }>(
      `${daemon.url}/api/providers/fireworks-api-test`,
      {
        method: 'PATCH',
        body: JSON.stringify({ config: { model: 'accounts/fireworks/models/kimi-k3p1-pro' } }),
      },
    );
    assert.equal(patchDefault.status, 200);
    assert.equal(patchDefault.data.provider.config.model, 'accounts/fireworks/models/kimi-k3p1-pro');
    assert.equal(patchDefault.data.provider.config.vaultKeyHandle, saveKeyRes.data.provider.config.vaultKeyHandle);
    assert.ok(
      (patchDefault.data.provider.modelCatalog ?? []).some((m) => m.id === 'accounts/fireworks/models/custom-vl-model'),
      'PATCH default model must preserve live-refreshed Fireworks catalog entries',
    );

    // Per-agent Fireworks model switching + accurate context window resolution
    const prevAgent = {
      primaryProviderId: agent.primaryProviderId,
      modelOverride: agent.modelOverride,
      reasoningEffort: agent.reasoningEffort,
    };
    const switchCoder = await jsonFetch<{ agent: AgentRecord }>(`${daemon.url}/api/agents/${agent.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        primaryProviderId: 'fireworks-api-test',
        modelOverride: 'accounts/fireworks/models/qwen3-coder-480b-a35b-instruct',
        reasoningEffort: null,
      }),
    });
    assert.equal(switchCoder.status, 200);
    assert.equal(switchCoder.data.agent.modelOverride, 'accounts/fireworks/models/qwen3-coder-480b-a35b-instruct');
    const coderSessions = await jsonFetch<{ contextUsage: { maxContextTokens: number } }>(
      `${daemon.url}/api/agents/${agent.id}/sessions`,
    );
    assert.equal(coderSessions.status, 200);
    assert.equal(coderSessions.data.contextUsage.maxContextTokens, 262_144, 'Qwen3 Coder context window must resolve from catalog');

    const switchKimi = await jsonFetch<{ agent: AgentRecord }>(`${daemon.url}/api/agents/${agent.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        modelOverride: 'accounts/fireworks/models/kimi-k3p1-pro',
        reasoningEffort: 'high',
      }),
    });
    assert.equal(switchKimi.status, 200);
    assert.equal(switchKimi.data.agent.modelOverride, 'accounts/fireworks/models/kimi-k3p1-pro');
    assert.equal(switchKimi.data.agent.reasoningEffort, 'high');

    // Auto-discovered account PEFT model resolves 1M context from live catalog
    const switchLora = await jsonFetch<{ agent: AgentRecord }>(`${daemon.url}/api/agents/${agent.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        primaryProviderId: 'fireworks-api-test',
        modelOverride: 'accounts/sample-org/models/finetuned-lora-r64',
        reasoningEffort: 'high',
      }),
    });
    assert.equal(switchLora.status, 200);
    const loraSessions = await jsonFetch<{ contextUsage: { maxContextTokens: number } }>(
      `${daemon.url}/api/agents/${agent.id}/sessions`,
    );
    assert.equal(loraSessions.status, 200);
    assert.equal(
      loraSessions.data.contextUsage.maxContextTokens,
      1_000_000,
      'Auto-discovered Fireworks account PEFT model must resolve 1,000,000 context window from live catalog',
    );

    await jsonFetch(`${daemon.url}/api/agents/${agent.id}`, {
      method: 'PATCH',
      body: JSON.stringify(prevAgent),
    });

    // Custom Fireworks model registration, persistence across /models refresh, 1M context resolution, vision/tools/reasoning & removal
    const customFwId = 'accounts/custom-org/models/custom-1m-vl-r1';
    const addCustomRes = await jsonFetch<{ provider: ProviderRecord }>(
      `${daemon.url}/api/providers/fireworks-api-test`,
      {
        method: 'PATCH',
        body: JSON.stringify({
          config: {
            customModels: [
              {
                id: customFwId,
                label: 'Custom 1M VL',
                contextWindow: 1_000_000,
                supportsVision: true,
                supportsTools: true,
                supportsReasoningEffort: true,
              },
            ],
          },
        }),
      },
    );
    assert.equal(addCustomRes.status, 200);
    const addedCatalog = addCustomRes.data.provider.modelCatalog ?? [];
    assert.equal(addedCatalog[0]?.id, customFwId, 'Custom Fireworks model must appear at index 0');
    assert.equal(addedCatalog[0]?.isCustom, true);
    assert.equal(addedCatalog[0]?.label, 'Custom 1M VL');
    assert.equal(addedCatalog[0]?.contextWindow, 1_000_000);
    assert.equal(addedCatalog[0]?.supportsVision, true);
    assert.equal(addedCatalog[0]?.supportsTools, true);
    assert.equal(addedCatalog[0]?.supportsReasoningEffort, true);

    const refreshWithCustom = await jsonFetch<{
      models: Array<{ id: string; isCustom?: boolean; contextWindow: number; supportsVision: boolean; supportsReasoningEffort: boolean }>;
    }>(`${daemon.url}/api/providers/fireworks-api-test/refresh-models`, { method: 'POST' });
    assert.equal(refreshWithCustom.status, 200);
    const refreshedIds = refreshWithCustom.data.models.map((m) => m.id);
    assert.equal(refreshedIds[0], customFwId, 'Custom model must survive live /models refresh at index 0');
    assert.equal(refreshWithCustom.data.models[0]?.isCustom, true);
    assert.equal(refreshWithCustom.data.models[0]?.contextWindow, 1_000_000);
    assert.equal(refreshWithCustom.data.models[0]?.supportsVision, true);
    assert.ok(
      refreshedIds.indexOf('accounts/fireworks/models/custom-vl-model') >
        refreshedIds.indexOf('accounts/fireworks/models/llama4-maverick-instruct-basic'),
      'Curated models must still precede extra live discovered models after adding a custom model',
    );

    const switchCustomFw = await jsonFetch<{ agent: AgentRecord }>(`${daemon.url}/api/agents/${agent.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        primaryProviderId: 'fireworks-api-test',
        modelOverride: customFwId,
        reasoningEffort: 'high',
      }),
    });
    assert.equal(switchCustomFw.status, 200);
    const customSessions = await jsonFetch<{ contextUsage: { maxContextTokens: number } }>(
      `${daemon.url}/api/agents/${agent.id}/sessions`,
    );
    assert.equal(customSessions.status, 200);
    assert.equal(customSessions.data.contextUsage.maxContextTokens, 1_000_000, 'Custom Fireworks 1M model must resolve 1,000,000 context window');

    const fwCustomAdapter = new FireworksApiAdapter(
      'fireworks-api-test',
      'Fireworks AI Test',
      addCustomRes.data.provider.config,
      2,
      undefined,
      daemon.vaultService,
    );
    ctrl.capturedFireworksBody = null;
    const fwCustomEvents = await collectEvents(
      fwCustomAdapter.executeTurn({
        runId: 'j-fw-custom',
        agentId: 'a1',
        channelId: 'c1',
        workspaceDir: tempDir,
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'Inspect image', images: [imgAttachment] }],
        tools,
        reasoningEffort: 'high',
        modelOverride: customFwId,
        signal: new AbortController().signal,
        onToolAuthorization: noopAuth,
      }),
    );
    assert.equal(fwCustomEvents.filter((e) => e.type === 'text_delta').map((e) => e.text).join(''), 'Fireworks API OK');
    const capturedCustom = ctrl.capturedFireworksBody as Record<string, unknown> | null;
    assert.ok(capturedCustom, 'Expected captured Fireworks request body for custom model');
    assert.equal(capturedCustom.model, customFwId);
    assert.ok(JSON.stringify(capturedCustom).includes('image_url'), 'Custom vision model must send image_url');
    assert.ok(Array.isArray(capturedCustom.tools) && capturedCustom.tools.length > 0, 'Custom tools model must send tools');
    assert.equal(capturedCustom.reasoning_effort, 'high', 'Custom reasoning model must send reasoning_effort');

    await jsonFetch(`${daemon.url}/api/agents/${agent.id}`, {
      method: 'PATCH',
      body: JSON.stringify(prevAgent),
    });

    const removeCustomRes = await jsonFetch<{ provider: ProviderRecord }>(
      `${daemon.url}/api/providers/fireworks-api-test`,
      {
        method: 'PATCH',
        body: JSON.stringify({ config: { customModels: [] } }),
      },
    );
    assert.equal(removeCustomRes.status, 200);
    const afterRemoveCatalog = removeCustomRes.data.provider.modelCatalog ?? [];
    assert.ok(!afterRemoveCatalog.some((m) => m.id === customFwId), 'Removed custom model must be cleared from modelCatalog');
    assert.ok(
      afterRemoveCatalog.some((m) => m.id === 'accounts/sample-org/models/finetuned-lora-r64'),
      'Removing custom model must preserve auto-discovered Fireworks account models',
    );
    assert.ok(
      afterRemoveCatalog.some((m) => m.id === 'accounts/fireworks/models/custom-vl-model'),
      'Removing custom model must preserve live-discovered Fireworks catalog entries',
    );

    const fwAdapter = new FireworksApiAdapter(
      'fireworks-api-test',
      'Fireworks AI Test',
      saveKeyRes.data.provider.config,
      2,
      undefined,
      daemon.vaultService,
    );
    const fwEvents = await collectEvents(
      fwAdapter.executeTurn({
        runId: 'j-fw',
        agentId: 'a1',
        channelId: 'c1',
        workspaceDir: tempDir,
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'Check image', images: [imgAttachment] }],
        tools,
        reasoningEffort: 'xhigh',
        signal: new AbortController().signal,
        onToolAuthorization: noopAuth,
      }),
    );
    assert.equal(fwEvents.filter((e) => e.type === 'reasoning_delta').map((e) => e.text).join(''), 'thinking step');
    assert.equal(fwEvents.filter((e) => e.type === 'text_delta').map((e) => e.text).join(''), 'Fireworks API OK');
    assert.ok(fwEvents.some((e) => e.type === 'tool_call_requested' && e.name === 'echo_tool'));
    assert.ok(fwEvents.some((e) => e.type === 'usage' && e.inputTokens === 18 && e.outputTokens === 7));
    assert.ok(JSON.stringify(ctrl.capturedFireworksBody).includes('image_url'));
    assert.ok(JSON.stringify(ctrl.capturedFireworksBody).includes('"reasoning_effort":"high"'), 'xhigh must clamp to high for Fireworks');

    // Error classification: 401 -> auth_expired, 429 -> rate_limited
    ctrl.fireworksStatus = 401;
    const fw401 = await jsonFetch<{ telemetry: { healthStatus: string } }>(
      `${daemon.url}/api/providers/fireworks-api-test/health`,
      { method: 'POST' },
    );
    assert.equal(fw401.data.telemetry.healthStatus, 'auth_expired');
    ctrl.fireworksStatus = 429;
    const fw429 = await jsonFetch<{ telemetry: { healthStatus: string } }>(
      `${daemon.url}/api/providers/fireworks-api-test/health`,
      { method: 'POST' },
    );
    assert.equal(fw429.data.telemetry.healthStatus, 'rate_limited');
    ctrl.fireworksStatus = 200;

    // Abort / kill-switch cancellation
    const fwAbort = new AbortController();
    const fwAbortTimer = setTimeout(() => fwAbort.abort(), 120);
    const fwHangEvents = await collectEvents(
      fwAdapter.executeTurn({
        runId: 'j-fw-abort',
        agentId: 'a1',
        channelId: 'c1',
        workspaceDir: tempDir,
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: '__HANG__' }],
        tools: [],
        signal: fwAbort.signal,
        onToolAuthorization: noopAuth,
      }),
    );
    clearTimeout(fwAbortTimer);
    assert.ok(fwHangEvents.some((e) => e.type === 'completed' && e.finishReason === 'cancelled'));

    pass('8. Fireworks AI API adapter & Vault integration', 'Vault scope, /models filtering, reasoning/vision/tools/usage, 401/429 & abort OK');

    // ── Check 9: OpenRouter API adapter & Vault integration ──────────────────
    const fakeOpenRouterKey = 'sk-or-v1-verify-secret-445566';
    const createOr = await jsonFetch<{ provider: ProviderRecord }>(`${daemon.url}/api/providers`, {
      method: 'POST',
      body: JSON.stringify({
        id: 'openrouter-api-test',
        name: 'OpenRouter Test',
        kind: 'openrouter_api',
        config: {
          baseUrl: `${apiMock.url}/openrouter/api/v1`,
          model: 'openrouter/auto',
        },
        maxSlots: 2,
        enabled: true,
      }),
    });
    assert.equal(createOr.status, 201);
    assert.equal(createOr.data.provider.healthStatus, 'not_configured', 'Missing OpenRouter key should report not_configured');

    const saveOrKeyRes = await jsonFetch<{ provider: ProviderRecord }>(
      `${daemon.url}/api/providers/openrouter-api-test/api-key`,
      { method: 'POST', body: JSON.stringify({ apiKey: fakeOpenRouterKey }) },
    );
    assert.equal(saveOrKeyRes.status, 200);
    assert.ok(saveOrKeyRes.data.provider.config.vaultKeyHandle, 'OpenRouter API key must be stored in Vault');
    assert.ok(!saveOrKeyRes.data.provider.config.apiKey, 'OpenRouter plaintext key must never be returned');
    assert.equal(saveOrKeyRes.data.provider.healthStatus, 'healthy');
    assert.ok(ctrl.openRouterKeyHits >= 1, 'OpenRouter health check must validate key via GET /key');
    assert.equal(ctrl.capturedOpenRouterAuth, `Bearer ${fakeOpenRouterKey}`);
    assert.equal(ctrl.capturedOpenRouterTitle, 'Command Center');

    const orVaultEntry = daemon.vaultService.getSafeMetadata(String(saveOrKeyRes.data.provider.config.vaultKeyHandle));
    assert.equal(orVaultEntry?.domainScope, 'openrouter.ai');

    const orDbText = fs.readFileSync(path.join(tempDir, 'command-center.db')).toString('latin1');
    assert.ok(!orDbText.includes(fakeOpenRouterKey), 'OpenRouter API key must never appear plaintext in SQLite');

    const orRefreshRes = await jsonFetch<{
      models: Array<{
        id: string;
        label: string;
        supportsVision: boolean;
        supportsReasoningEffort: boolean;
        contextWindow: number;
      }>;
    }>(`${daemon.url}/api/providers/openrouter-api-test/refresh-models`, { method: 'POST' });
    assert.equal(orRefreshRes.status, 200);
    const orIds = orRefreshRes.data.models.map((m) => m.id);
    assert.ok(orIds.includes('openrouter/auto'));
    assert.ok(orIds.includes('google/gemini-3.8-flash'));
    assert.ok(orIds.includes('mistralai/mistral-large-vision'));
    assert.ok(!orIds.some((id) => /flux-pro|text-embedding/i.test(id)), 'Image-only & embedding models must be filtered out');
    const mistralIdx = orIds.indexOf('mistralai/mistral-large-vision');
    assert.ok(mistralIdx > orIds.indexOf('openrouter/auto'), 'Curated OpenRouter models must precede discovered extras');
    const mistralModel = orRefreshRes.data.models[mistralIdx]!;
    assert.equal(mistralModel.supportsVision, true);
    assert.equal(mistralModel.supportsReasoningEffort, true);
    assert.equal(mistralModel.contextWindow, 131072);

    // Updating default model via PATCH must preserve vaultKeyHandle AND live-refreshed catalog
    const patchOrDefault = await jsonFetch<{ provider: ProviderRecord }>(
      `${daemon.url}/api/providers/openrouter-api-test`,
      {
        method: 'PATCH',
        body: JSON.stringify({ config: { model: 'anthropic/claude-sonnet-5.5' } }),
      },
    );
    assert.equal(patchOrDefault.status, 200);
    assert.equal(patchOrDefault.data.provider.config.model, 'anthropic/claude-sonnet-5.5');
    assert.equal(patchOrDefault.data.provider.config.vaultKeyHandle, saveOrKeyRes.data.provider.config.vaultKeyHandle);
    assert.ok(
      (patchOrDefault.data.provider.modelCatalog ?? []).some((m) => m.id === 'mistralai/mistral-large-vision'),
      'PATCH default model must preserve live-refreshed OpenRouter catalog entries',
    );

    // Per-agent OpenRouter model switching + accurate context window resolution
    const prevAgentOr = {
      primaryProviderId: agent.primaryProviderId,
      modelOverride: agent.modelOverride,
      reasoningEffort: agent.reasoningEffort,
    };
    const switchGeminiOr = await jsonFetch<{ agent: AgentRecord }>(`${daemon.url}/api/agents/${agent.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        primaryProviderId: 'openrouter-api-test',
        modelOverride: 'google/gemini-3.8-flash',
        reasoningEffort: 'high',
      }),
    });
    assert.equal(switchGeminiOr.status, 200);
    const geminiSessions = await jsonFetch<{ contextUsage: { maxContextTokens: number } }>(
      `${daemon.url}/api/agents/${agent.id}/sessions`,
    );
    assert.equal(geminiSessions.status, 200);
    assert.equal(geminiSessions.data.contextUsage.maxContextTokens, 1_000_000, 'Gemini 3.8 Flash context window must resolve from catalog');
    await jsonFetch(`${daemon.url}/api/agents/${agent.id}`, {
      method: 'PATCH',
      body: JSON.stringify(prevAgentOr),
    });

    const orAdapter = new OpenRouterApiAdapter(
      'openrouter-api-test',
      'OpenRouter Test',
      saveOrKeyRes.data.provider.config,
      2,
      undefined,
      daemon.vaultService,
    );
    const orEvents = await collectEvents(
      orAdapter.executeTurn({
        runId: 'j-or',
        agentId: 'a1',
        channelId: 'c1',
        workspaceDir: tempDir,
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'Check image', images: [imgAttachment] }],
        tools,
        reasoningEffort: 'max',
        signal: new AbortController().signal,
        onToolAuthorization: noopAuth,
      }),
    );
    assert.equal(orEvents.filter((e) => e.type === 'reasoning_delta').map((e) => e.text).join(''), 'or-thinking');
    assert.equal(orEvents.filter((e) => e.type === 'text_delta').map((e) => e.text).join(''), 'OpenRouter API OK');
    assert.ok(orEvents.some((e) => e.type === 'tool_call_requested' && e.name === 'echo_tool'));
    assert.ok(orEvents.some((e) => e.type === 'usage' && e.inputTokens === 22 && e.outputTokens === 9));
    assert.ok(JSON.stringify(ctrl.capturedOpenRouterBody).includes('image_url'));
    assert.deepEqual(ctrl.capturedOpenRouterBody?.reasoning, { effort: 'xhigh' }, 'max must clamp to xhigh in OpenRouter reasoning object');

    // Error classification via GET /key: 401 -> auth_expired, 429 -> rate_limited
    ctrl.openRouterStatus = 401;
    const or401 = await jsonFetch<{ telemetry: { healthStatus: string } }>(
      `${daemon.url}/api/providers/openrouter-api-test/health`,
      { method: 'POST' },
    );
    assert.equal(or401.data.telemetry.healthStatus, 'auth_expired');
    ctrl.openRouterStatus = 429;
    const or429 = await jsonFetch<{ telemetry: { healthStatus: string } }>(
      `${daemon.url}/api/providers/openrouter-api-test/health`,
      { method: 'POST' },
    );
    assert.equal(or429.data.telemetry.healthStatus, 'rate_limited');
    ctrl.openRouterStatus = 200;

    // Abort / kill-switch cancellation
    const orAbort = new AbortController();
    const orAbortTimer = setTimeout(() => orAbort.abort(), 120);
    const orHangEvents = await collectEvents(
      orAdapter.executeTurn({
        runId: 'j-or-abort',
        agentId: 'a1',
        channelId: 'c1',
        workspaceDir: tempDir,
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: '__HANG__' }],
        tools: [],
        signal: orAbort.signal,
        onToolAuthorization: noopAuth,
      }),
    );
    clearTimeout(orAbortTimer);
    assert.ok(orHangEvents.some((e) => e.type === 'completed' && e.finishReason === 'cancelled'));

    pass('9. OpenRouter API adapter & Vault integration', '/key check, Vault scope, /models filtering, reasoning object, 401/429 & abort OK');

    // Check 10: One-click provider CLI installer (CliInstallManager & /api/providers/cli-install)
    const { data: cat10 } = await jsonFetch<{ families: ProviderFamilyCatalogItem[] }>(
      `${daemon.url}/api/providers/catalog`,
    );
    const byFam = new Map(cat10.families.map((f) => [f.family, f]));
    assert.equal(byFam.get('google')?.cliInstallSpec?.method, 'official_script');
    assert.equal(byFam.get('google')?.cliInstallSpec?.packageName, null);
    assert.equal(byFam.get('claude')?.cliInstallSpec?.method, 'npm_global');
    assert.equal(byFam.get('claude')?.cliInstallSpec?.packageName, '@anthropic-ai/claude-code');
    assert.equal(byFam.get('chatgpt')?.cliInstallSpec?.packageName, '@openai/codex');
    assert.equal(byFam.get('grok')?.cliInstallSpec?.packageName, '@xai-org/grok-cli');
    assert.equal(byFam.get('fireworks')?.cliInstallSpec ?? null, null);
    assert.equal(byFam.get('openrouter')?.cliInstallSpec ?? null, null);
    assert.equal(byFam.get('local')?.cliInstallSpec ?? null, null);

    const unsupportedInstall = await jsonFetch(`${daemon.url}/api/providers/cli-install/fireworks`, {
      method: 'POST',
    });
    assert.equal(unsupportedInstall.status, 400);
    const invalidFamilyInstall = await jsonFetch(`${daemon.url}/api/providers/cli-install/not-a-family`, {
      method: 'POST',
    });
    assert.equal(invalidFamilyInstall.status, 400);

    // Ensure Windows npm spawn resolution points to npm-cli.js (not npm-prefix.js)
    const npmTarget = resolveNpmSpawnTarget(['install', '-g', '@anthropic-ai/claude-code']);
    assert.ok(npmTarget.executable.length > 0);
    assert.ok(
      !npmTarget.args.some((a) => a.includes('npm-prefix.js')),
      `resolveNpmSpawnTarget must not pick npm-prefix.js: ${JSON.stringify(npmTarget)}`,
    );

    const waitForInstallEnd = async (
      mgr: CliInstallManager,
      fam: 'claude' | 'chatgpt' | 'grok',
      timeoutMs = 5000,
    ): Promise<ProviderCliInstallSession> => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const sess = mgr.getSession(fam);
        if (sess && sess.status !== 'running') return sess;
        await new Promise((r) => setTimeout(r, 40));
      }
      throw new Error(`Timed out waiting for mock CLI install (${fam})`);
    };

    // 10a. Missing prerequisite (Node.js/npm)
    const missingMgr = new CliInstallManager({
      resolveNpmImpl: () => {
        throw new Error('Prerequisite missing: Node.js was not found on PATH.');
      },
    });
    const missingSess = missingMgr.startInstall('claude');
    assert.equal(missingSess.status, 'failed');
    assert.match(missingSess.error ?? '', /Prerequisite missing: Node\.js/i);
    assert.match(missingSess.outputLog, /Prerequisite missing: Node\.js/i);
    missingMgr.dispose();

    // 10b. Successful npm install with ANSI stripping & onInstallCompleted callback
    const completedFamilies: string[] = [];
    const okMgr = new CliInstallManager({
      resolveNpmImpl: () => ({
        executable: process.execPath,
        args: ['-e', 'process.stdout.write("\\x1b[32madded 1 package\\x1b[0m\\n");'],
        resolvedFrom: process.execPath,
      }),
      probeImpl: (cmd) => ({ installed: true, path: `/mock/bin/${cmd}`, version: '1.2.3' }),
      onInstallCompleted: (fam) => {
        completedFamilies.push(fam);
      },
    });
    const startedOk = okMgr.startInstall('claude');
    assert.equal(startedOk.status, 'running');
    const doneOk = await waitForInstallEnd(okMgr, 'claude');
    assert.equal(doneOk.status, 'completed');
    assert.equal(doneOk.cliInstalled, true);
    assert.equal(doneOk.cliVersion, '1.2.3');
    assert.ok(doneOk.outputLog.includes('added 1 package'));
    assert.ok(!doneOk.outputLog.includes('\x1b['), 'ANSI escape sequences must be stripped');
    assert.deepEqual(completedFamilies, ['claude']);
    okMgr.dispose();

    // 10c. Non-zero exit code preserves stderr and fails cleanly
    const failMgr = new CliInstallManager({
      resolveNpmImpl: () => ({
        executable: process.execPath,
        args: ['-e', 'process.stderr.write("network timeout\\n"); process.exit(2);'],
        resolvedFrom: process.execPath,
      }),
      probeImpl: () => ({ installed: false, path: null, version: null }),
    });
    failMgr.startInstall('chatgpt');
    const doneFail = await waitForInstallEnd(failMgr, 'chatgpt');
    assert.equal(doneFail.status, 'failed');
    assert.match(doneFail.error ?? '', /code 2/i);
    assert.match(doneFail.outputLog, /network timeout/);
    failMgr.dispose();

    // 10d. Cancel active install terminates child process and marks cancelled
    const cancelMgr = new CliInstallManager({
      spawnImpl: spawn,
      resolveNpmImpl: () => ({
        executable: process.execPath,
        args: ['-e', 'setTimeout(() => {}, 30000);'],
        resolvedFrom: process.execPath,
      }),
      probeImpl: () => ({ installed: false, path: null, version: null }),
    });
    cancelMgr.startInstall('grok');
    assert.equal(cancelMgr.cancelInstall('grok'), true);
    const doneCancel = cancelMgr.getSession('grok');
    assert.equal(doneCancel?.status, 'cancelled');
    cancelMgr.dispose();

    pass('10. One-click provider CLI installer', 'catalog specs, API guards, npm-cli.js resolution, ANSI strip, error & cancel OK');
    console.log('\nALL 10/10 MULTI-PROVIDER VERIFICATION CHECKS PASSED');
  } finally {
    await daemon.close();
    await apiMock.close();
    await localMock.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});

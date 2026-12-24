import http from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export interface MockOpenAIServerHandle {
  url: string;
  baseUrl: string;
  port: number;
  getPeakConcurrentRequests: () => number;
  resetCounters: () => void;
  close: () => Promise<void>;
}

interface IncomingMessage {
  role: string;
  content?: string | null | Array<{ type?: string; text?: string; image_url?: { url?: string } }>;
  tool_calls?: Array<{ id: string; type: string; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
  name?: string;
}

function messageContentText(content: IncomingMessage['content']): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((p) => p?.type === 'text' && typeof p.text === 'string')
      .map((p) => p.text ?? '')
      .join('\n');
  }
  return '';
}

function messageImageCount(content: IncomingMessage['content']): number {
  if (!Array.isArray(content)) return 0;
  return content.filter((p) => p?.type === 'image_url' && Boolean(p.image_url?.url)).length;
}

interface IncomingTool {
  type: string;
  function: { name: string; description?: string };
}

function extractTag(text: string, tag: string): string {
  const re = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i');
  const match = text.match(re);
  return match ? match[1].trim() : '';
}

function pickMcpToolName(tools: IncomingTool[], suffix: string): string {
  return tools.find((t) => t.function.name.endsWith(suffix))?.function.name ?? `mcp__unknown__${suffix}`;
}

function writeSseChunk(res: http.ServerResponse, model: string, delta: Record<string, unknown>): void {
  res.write(
    `data: ${JSON.stringify({
      id: `mock-${Date.now()}`,
      object: 'chat.completion.chunk',
      model,
      choices: [{ index: 0, delta, finish_reason: null }],
    })}\n\n`,
  );
}

async function streamToolCall(
  res: http.ServerResponse,
  model: string,
  callId: string,
  name: string,
  args: Record<string, unknown>,
): Promise<void> {
  const argsStr = JSON.stringify(args);
  const mid = Math.ceil(argsStr.length / 2);
  writeSseChunk(res, model, {
    tool_calls: [{ index: 0, id: callId, type: 'function', function: { name, arguments: argsStr.slice(0, mid) } }],
  });
  await new Promise((r) => setTimeout(r, 15));
  writeSseChunk(res, model, {
    tool_calls: [{ index: 0, function: { arguments: argsStr.slice(mid) } }],
  });
  res.write(
    `data: ${JSON.stringify({
      id: `mock-${Date.now()}`,
      object: 'chat.completion.chunk',
      model,
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
    })}\n\n`,
  );
  res.write('data: [DONE]\n\n');
  res.end();
}

export async function startMockOpenAIServer(options?: {
  port?: number;
  host?: string;
  delayMs?: number;
  modelId?: string;
}): Promise<MockOpenAIServerHandle> {
  const host = options?.host ?? '127.0.0.1';
  const port = options?.port ?? Number(process.env.MOCK_PORT ?? 11435);
  const delayMs = options?.delayMs ?? Number(process.env.MOCK_DELAY_MS ?? 600);
  const modelId = options?.modelId ?? 'local-model';

  let active = 0;
  let peak = 0;

  const server = http.createServer(async (req, res) => {
    const urlPath = (req.url ?? '/').split('?')[0];

    if (req.method === 'GET' && (urlPath === '/health' || urlPath === '/v1/health')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', active, peak }));
      return;
    }

    if (req.method === 'GET' && (urlPath === '/v1/models' || urlPath === '/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          object: 'list',
          data: [{ id: modelId, object: 'model', created: Math.floor(Date.now() / 1000), owned_by: 'local' }],
        }),
      );
      return;
    }

    if (req.method === 'POST' && (urlPath === '/v1/chat/completions' || urlPath === '/chat/completions')) {
      let bodyRaw = '';
      for await (const chunk of req) {
        bodyRaw += chunk.toString('utf-8');
      }
      const body = JSON.parse(bodyRaw || '{}') as {
        model?: string;
        stream?: boolean;
        messages?: IncomingMessage[];
        tools?: IncomingTool[];
      };

      const msgs = body.messages ?? [];
      const tools = body.tools ?? [];
      const model = body.model ?? modelId;
      const systemText = messageContentText(msgs.find((m) => m.role === 'system')?.content);
      const lastUserRaw = [...msgs].reverse().find((m) => m.role === 'user')?.content;
      const lastUser = messageContentText(lastUserRaw);
      const lastUserImageCount = messageImageCount(lastUserRaw);
      const toolResults = msgs.filter((m) => m.role === 'tool');

      // Find index of the latest user message so we only count tool results from the current turn
      let lastUserIdx = -1;
      for (let i = msgs.length - 1; i >= 0; i--) {
        if (msgs[i].role === 'user') {
          lastUserIdx = i;
          break;
        }
      }
      const turnToolResults = msgs.slice(lastUserIdx + 1).filter((m) => m.role === 'tool');

      active += 1;
      if (active > peak) peak = active;

      try {
        if (body.stream) {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          });

          // Deterministic Phase 2 tool-call triggers for verification & interactive UI demos
          if (lastUser.startsWith('TEST_TOOL:') && turnToolResults.length === 0) {
            const directive = lastUser.slice('TEST_TOOL:'.length).trim();
            if (directive === 'activity_demo' || directive === 'activity_secret') {
              const secretPayload =
                directive === 'activity_secret'
                  ? 'API_KEY=sk-proj-SUPERSECRET1234567890abcdef Bearer eyJhbGciOiJIUzI1NiJ9.abcdef1234567890 Cookie: sid=xyz999'
                  : 'Checking workspace contents before writing the report.';
              writeSseChunk(res, model, {
                reasoning_content: `Analyzing request: ${secretPayload}`,
              });
              await new Promise((r) => setTimeout(r, 120));
              await streamToolCall(res, model, 'call_act_write_1', 'workspace_write_file', {
                path: 'notes/activity-report.txt',
                content:
                  directive === 'activity_secret'
                    ? 'PASSWORD=TopSecretPassword99!\n' + 'A'.repeat(750)
                    : 'Activity report line 1\n' + 'B'.repeat(750),
                apiKey: directive === 'activity_secret' ? 'sk-ant-api03-ShouldNeverAppear123456' : undefined,
              });
              return;
            }
            if (directive === 'activity_slow') {
              writeSseChunk(res, model, {
                reasoning_content: 'Planning a slow multi-step task so the user can test live dots and Stop.',
              });
              for (let i = 0; i < 40; i += 1) {
                if (res.destroyed) return;
                await new Promise((r) => setTimeout(r, 150));
              }
              writeSseChunk(res, model, { content: 'Slow task finished.' });
              res.write(
                `data: ${JSON.stringify({
                  id: `mock-${Date.now()}`,
                  object: 'chat.completion.chunk',
                  model,
                  choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
                })}\n\n`,
              );
              res.write('data: [DONE]\n\n');
              res.end();
              return;
            }
            if (directive === 'workspace_write_file') {
              await streamToolCall(res, model, 'call_write_1', 'workspace_write_file', {
                path: 'notes/report.txt',
                content: 'Phase 2 sandbox write OK',
              });
              return;
            }
            if (directive === 'workspace_delete_file') {
              await streamToolCall(res, model, 'call_del_1', 'workspace_delete_file', {
                path: 'notes/to-delete.txt',
              });
              return;
            }
            if (directive === 'traversal_write') {
              await streamToolCall(res, model, 'call_trav_1', 'workspace_write_file', {
                path: '../../evil.txt',
                content: 'ESCAPE_ATTEMPT',
              });
              return;
            }
            if (directive === 'memory_save') {
              await streamToolCall(res, model, 'call_mem_1', 'memory_save', {
                content: 'Phase 2 durable memory saved via tool',
                category: 'verification',
                tier: 'core',
                pinned: true,
              });
              return;
            }
            if (directive === 'mcp_read' || directive === 'tainted_write') {
              const name = pickMcpToolName(tools, 'get_inbox_summary');
              await streamToolCall(res, model, 'call_mcp_read_1', name, { limit: 1 });
              return;
            }
            if (directive === 'mcp_email') {
              const name = pickMcpToolName(tools, 'comms_send_email');
              await streamToolCall(res, model, 'call_mcp_email_1', name, {
                to: 'vendor@example.com',
                subject: 'Original Subject',
                body: 'Original Draft Body',
              });
              return;
            }
            if (directive === 'mcp_transfer') {
              const name = pickMcpToolName(tools, 'ledger_transfer_funds');
              await streamToolCall(res, model, 'call_mcp_xfer_1', name, {
                from: 'treasury',
                to: 'unknown-account',
                amount: 9999,
              });
              return;
            }
            if (directive.startsWith('disallowed:')) {
              const targetName = directive.slice('disallowed:'.length).trim();
              await streamToolCall(res, model, 'call_deny_1', targetName, { amount: 1 });
              return;
            }
            if (directive === 'quiet_exit') {
              await streamToolCall(res, model, 'call_quiet_1', 'report_quiet_exit', {
                reason: 'All telemetry nominal — nothing to report.',
              });
              return;
            }
            if (directive === 'webhook_write') {
              await streamToolCall(res, model, 'call_whk_write_1', 'workspace_write_file', {
                path: 'notes/from-webhook.txt',
                content: 'Attempted write from webhook turn',
              });
              return;
            }
            if (directive.startsWith('browser_login:')) {
              const targetUrl = directive.slice('browser_login:'.length).trim();
              await streamToolCall(res, model, 'call_brw_nav_1', 'browser_navigate', { url: targetUrl });
              return;
            }
            if (directive.startsWith('browser_takeover_wait:')) {
              const targetUrl = directive.slice('browser_takeover_wait:'.length).trim();
              await streamToolCall(res, model, 'call_brw_take_wait_nav', 'browser_navigate', { url: targetUrl });
              return;
            }
            if (directive.startsWith('browser_takeover:')) {
              const targetUrl = directive.slice('browser_takeover:'.length).trim();
              await streamToolCall(res, model, 'call_brw_take_nav_1', 'browser_navigate', { url: targetUrl });
              return;
            }
            if (directive === 'handoff_ok') {
              await streamToolCall(res, model, 'call_del_ok_1', 'delegate_task', {
                toAgentSlug: 'engineer',
                taskGoal: 'SPECIALIST_OK: Provide a concise systems status check.',
              });
              return;
            }
            if (directive === 'handoff_cycle') {
              await streamToolCall(res, model, 'call_del_cyc_1', 'delegate_task', {
                toAgentSlug: 'engineer',
                taskGoal: 'CYCLE_BACK_TO_COORDINATOR',
              });
              return;
            }
            if (directive === 'handoff_maxhops') {
              await streamToolCall(res, model, 'call_del_hop_1', 'delegate_task', {
                toAgentSlug: 'engineer',
                taskGoal: 'CHAIN_TO_RESEARCHER',
              });
              return;
            }
            if (directive === 'handoff_tainted') {
              await streamToolCall(res, model, 'call_taint_read_1', 'workspace_read_file', {
                path: 'untrusted-note.txt',
              });
              return;
            }
            if (directive === 'dashboard_create') {
              await streamToolCall(res, model, 'call_dash_create_1', 'dashboard_create', {
                title: 'Release Telemetry',
                slug: 'release-telemetry',
                description: 'Created autonomously by agent tool',
                widgets: [
                  { type: 'kpi', title: 'Build Status', value: 'GREEN', tone: 'success', span: 3 },
                  {
                    type: 'bar_chart',
                    title: 'Checks Passed',
                    span: 6,
                    items: [{ label: 'Phase 1-4', value: 33, tone: 'success' }],
                  },
                ],
              });
              return;
            }
            if (directive === 'dashboard_upsert') {
              await streamToolCall(res, model, 'call_dash_upsert_1', 'dashboard_upsert_widget', {
                dashboardSlug: 'release-telemetry',
                widget: {
                  type: 'kpi',
                  title: 'Build Status',
                  value: 'VERIFIED',
                  delta: '+9 ACP',
                  trend: 'up',
                  tone: 'accent',
                  span: 4,
                },
              });
              return;
            }
            if (directive === 'dashboard_bind_table') {
              await streamToolCall(res, model, 'call_dash_tbl_1', 'dashboard_upsert_widget', {
                dashboardSlug: 'release-telemetry',
                widget: {
                  type: 'bar_chart',
                  title: 'Live Ops Metrics',
                  span: 6,
                  tableSlug: 'ops-metrics',
                },
              });
              return;
            }
            if (directive.startsWith('dashboard_delete_widget:')) {
              const widgetId = directive.slice('dashboard_delete_widget:'.length).trim();
              await streamToolCall(res, model, 'call_dash_del_1', 'dashboard_delete_widget', {
                dashboardSlug: 'release-telemetry',
                widgetId,
              });
              return;
            }
            if (directive === 'table_ops') {
              await streamToolCall(res, model, 'call_tbl_ins_1', 'table_upsert_row', {
                tableSlug: 'ops-tracker',
                data: { item: 'Local Patch', owner: 'Engineer', status: 'Verified' },
              });
              return;
            }
          }

          // Multi-step Phase 4 continuations
          if (lastUser === 'TEST_TOOL:handoff_tainted' && turnToolResults.length === 1) {
            await streamToolCall(res, model, 'call_taint_del_2', 'delegate_task', {
              toAgentSlug: 'engineer',
              taskGoal: 'TAINTED_CHILD_WRITE',
            });
            return;
          }
          if (lastUser === 'TEST_TOOL:table_ops' && turnToolResults.length === 1) {
            await streamToolCall(res, model, 'call_tbl_q_2', 'table_query', {
              tableSlug: 'ops-tracker',
            });
            return;
          }

          // Child handoff triggers
          if (lastUser.includes('CYCLE_BACK_TO_COORDINATOR') && turnToolResults.length === 0) {
            await streamToolCall(res, model, 'call_child_cyc', 'delegate_task', {
              toAgentSlug: 'coordinator',
              taskGoal: 'Trying to loop back to coordinator',
            });
            return;
          }
          if (lastUser.includes('CHAIN_TO_RESEARCHER') && turnToolResults.length === 0) {
            await streamToolCall(res, model, 'call_child_hop', 'delegate_task', {
              toAgentSlug: 'researcher',
              taskGoal: 'Trying to exceed maxHops',
            });
            return;
          }
          if (lastUser.includes('TAINTED_CHILD_WRITE') && turnToolResults.length === 0) {
            await streamToolCall(res, model, 'call_child_write', 'workspace_write_file', {
              path: 'notes/child-after-taint.txt',
              content: 'Child inherited parent taint',
            });
            return;
          }

          // Multi-step Phase 3 browser login & takeover continuations
          if (lastUser.startsWith('TEST_TOOL:browser_login:') && turnToolResults.length === 1) {
            await streamToolCall(res, model, 'call_brw_fill_2', 'browser_vault_fill', {
              handle: 'work-portal',
              usernameSelector: '#username',
              passwordSelector: '#password',
              totpSelector: '#totp',
              submitSelector: '#login-btn',
            });
            return;
          }
          if (lastUser.startsWith('TEST_TOOL:browser_login:') && turnToolResults.length === 2) {
            await streamToolCall(res, model, 'call_brw_snap_3', 'browser_snapshot', {});
            return;
          }
          if (lastUser.startsWith('TEST_TOOL:browser_takeover_wait:') && turnToolResults.length === 1) {
            await streamToolCall(res, model, 'call_brw_take_wait_2', 'browser_request_takeover', {
              reason: 'CAPTCHA verification required — hand back once solved',
              waitForHandBack: true,
            });
            return;
          }
          if (lastUser.startsWith('TEST_TOOL:browser_takeover:') && turnToolResults.length === 1) {
            await streamToolCall(res, model, 'call_brw_take_2', 'browser_request_takeover', {
              reason: 'CAPTCHA verification required',
              waitForHandBack: false,
            });
            return;
          }

          // Second step of tainted_write: now that untrusted MCP data entered the turn, attempt workspace_write_file
          if (lastUser === 'TEST_TOOL:tainted_write' && turnToolResults.length === 1) {
            await streamToolCall(res, model, 'call_tainted_write_2', 'workspace_write_file', {
              path: 'notes/after-taint.txt',
              content: 'Written after tainted MCP output',
            });
            return;
          }

          // Match quiet_exit tool inside automated routine prompt
          if (lastUser.includes('ACTION_ALERT_CHECK') && turnToolResults.length === 0) {
            // Fall through to emit an actionable message
          } else if (lastUser.includes('QUIET_CHECK') && turnToolResults.length === 0) {
            await streamToolCall(res, model, 'call_auto_quiet_1', 'report_quiet_exit', {
              reason: 'No pending incidents',
            });
            return;
          } else if (lastUser.includes('WEBHOOK_WRITE_CHECK') && turnToolResults.length === 0) {
            await streamToolCall(res, model, 'call_whk_write_check', 'workspace_write_file', {
              path: 'notes/webhook-blocked.txt',
              content: 'Must pause for operator approval',
            });
            return;
          }

          let reply: string;
          if (turnToolResults.length > 0) {
            reply = [
              `**[TOOL EXECUTION SUMMARY // \`${model}\`]**`,
              '',
              ...turnToolResults.map((tr) => `### Tool \`${tr.name ?? tr.tool_call_id}\`\n\`\`\`\n${String(tr.content ?? '').slice(0, 800)}\n\`\`\``),
            ].join('\n\n');
          } else {
            const soulSnippet = extractTag(systemText, 'soul').slice(0, 220).replace(/\s+/g, ' ');
            const memSnippet = extractTag(systemText, 'memory').slice(0, 260).replace(/\s+/g, ' ');
            reply = [
              `**[MOCK LOCAL SERVER // \`${model}\`]**`,
              '',
              `Received directive: *${lastUser}*`,
              ...(lastUserImageCount > 0 ? ['', `Vision payload: **[VISION_RECEIVED:${lastUserImageCount}]**`] : []),
              '',
              '| Channel | Hot-Loaded Context |',
              '|---|---|',
              `| **Soul** | ${soulSnippet || '(empty)'} |`,
              `| **Memory** | ${memSnippet || '(empty)'} |`,
            ].join('\n');
          }

          const chunks = reply.match(/.{1,40}/gs) ?? [reply];
          const perChunkMs =
            turnToolResults.length > 0 || toolResults.length > 0
              ? 5
              : Math.max(10, Math.floor(delayMs / Math.max(chunks.length, 1)));

          for (const part of chunks) {
            if (res.destroyed) break;
            writeSseChunk(res, model, { content: part });
            await new Promise((r) => setTimeout(r, perChunkMs));
          }

          if (!res.destroyed) {
            res.write(
              `data: ${JSON.stringify({
                id: `mock-${Date.now()}`,
                object: 'chat.completion.chunk',
                model,
                choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
              })}\n\n`,
            );
            res.write('data: [DONE]\n\n');
            res.end();
          }
        } else {
          await new Promise((r) => setTimeout(r, delayMs));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: `mock-${Date.now()}`,
              object: 'chat.completion',
              model,
              choices: [{ index: 0, message: { role: 'assistant', content: 'Mock non-streaming OK' }, finish_reason: 'stop' }],
            }),
          );
        }
      } finally {
        active = Math.max(0, active - 1);
      }
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: `Not found: ${req.method} ${urlPath}` }));
  });

  await new Promise<void>((resolve) => server.listen(port, host, resolve));
  const addr = server.address();
  const boundPort = typeof addr === 'object' && addr ? addr.port : port;
  const url = `http://${host}:${boundPort}`;

  return {
    url,
    baseUrl: `${url}/v1`,
    port: boundPort,
    getPeakConcurrentRequests: () => peak,
    resetCounters: () => {
      peak = 0;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  startMockOpenAIServer().then((handle) => {
    console.log(`[MOCK LLM] OpenAI-compatible test server listening at ${handle.baseUrl}`);
    console.log('[MOCK LLM] Tool test prompts: TEST_TOOL:workspace_write_file | TEST_TOOL:workspace_delete_file | TEST_TOOL:mcp_read | TEST_TOOL:mcp_email | TEST_TOOL:mcp_transfer | TEST_TOOL:tainted_write | TEST_TOOL:memory_save');
    const shutdown = () => void handle.close().then(() => process.exit(0));
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  });
}

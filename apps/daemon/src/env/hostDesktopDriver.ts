import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type HostDesktopMouseButton = 'left' | 'right' | 'middle';

export interface HostDesktopMoveInput {
  x: number;
  y: number;
  signal?: AbortSignal;
}

export interface HostDesktopClickInput {
  x: number;
  y: number;
  button?: HostDesktopMouseButton;
  doubleClick?: boolean;
  signal?: AbortSignal;
}

export interface HostDesktopTypeInput {
  text: string;
  signal?: AbortSignal;
}

export interface HostDesktopHotkeyInput {
  keys: string;
  signal?: AbortSignal;
}

export interface HostDesktopDriverCall {
  method: 'move' | 'click' | 'type' | 'hotkey';
  args: Record<string, unknown>;
  timestamp: string;
}

export interface HostDesktopDriver {
  move(input: HostDesktopMoveInput): Promise<{ ok: boolean; x: number; y: number; driver: string }>;
  click(
    input: HostDesktopClickInput,
  ): Promise<{ ok: boolean; x: number; y: number; button: HostDesktopMouseButton; doubleClick: boolean; driver: string }>;
  type(input: HostDesktopTypeInput): Promise<{ ok: boolean; length: number; driver: string }>;
  hotkey(input: HostDesktopHotkeyInput): Promise<{ ok: boolean; keys: string; driver: string }>;
}

const mockCalls: HostDesktopDriverCall[] = [];

export function getMockHostDesktopCalls(): HostDesktopDriverCall[] {
  return mockCalls.map((entry) => ({
    ...entry,
    args: { ...entry.args },
  }));
}

export function clearMockHostDesktopCalls(): void {
  mockCalls.length = 0;
}

function assertFiniteCoord(val: number, label: string): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new Error(`Invalid coordinate "${label}": expected a finite number.`);
  }
  return Math.round(val);
}

function escapeWinFormsSendKeys(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '\r') {
      if (raw[i + 1] === '\n') i += 1;
      out += '{ENTER}';
    } else if (ch === '\n') {
      out += '{ENTER}';
    } else if (ch === '\t') {
      out += '{TAB}';
    } else if ('+^%~(){}'.includes(ch)) {
      out += `{${ch}}`;
    } else if (ch === '[' || ch === ']') {
      out += `{${ch}}`;
    } else {
      out += ch;
    }
  }
  return out;
}

const WIN32_VK_MAP: Record<string, number> = {
  ctrl: 0x11,
  control: 0x11,
  alt: 0x12,
  shift: 0x10,
  meta: 0x5b,
  super: 0x5b,
  win: 0x5b,
  cmd: 0x5b,
  enter: 0x0d,
  return: 0x0d,
  esc: 0x1b,
  escape: 0x1b,
  tab: 0x09,
  space: 0x20,
  ' ': 0x20,
  backspace: 0x08,
  delete: 0x2e,
  del: 0x2e,
  insert: 0x2d,
  ins: 0x2d,
  home: 0x24,
  end: 0x23,
  pageup: 0x21,
  prior: 0x21,
  pagedown: 0x22,
  next: 0x22,
  up: 0x26,
  arrowup: 0x26,
  down: 0x28,
  arrowdown: 0x28,
  left: 0x25,
  arrowleft: 0x25,
  right: 0x27,
  arrowright: 0x27,
  capslock: 0x14,
  printscreen: 0x2c,
  f1: 0x70,
  f2: 0x71,
  f3: 0x72,
  f4: 0x73,
  f5: 0x74,
  f6: 0x75,
  f7: 0x76,
  f8: 0x77,
  f9: 0x78,
  f10: 0x79,
  f11: 0x7a,
  f12: 0x7b,
};

function resolveWin32VirtualKeys(keys: string): number[] {
  const parts = keys
    .trim()
    .split(/\s*\+\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    throw new Error('hotkey requires at least one key.');
  }
  const codes: number[] = [];
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower in WIN32_VK_MAP) {
      codes.push(WIN32_VK_MAP[lower]);
      continue;
    }
    if (/^[a-z0-9]$/i.test(part)) {
      codes.push(part.toUpperCase().charCodeAt(0));
      continue;
    }
    throw new Error(`Unsupported Win32 hotkey token "${part}".`);
  }
  return codes;
}

function normalizeLinuxXdoKeys(keys: string): string {
  const parts = keys
    .trim()
    .split(/\s*\+\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    throw new Error('hotkey requires at least one key.');
  }
  return parts
    .map((part) => {
      const lower = part.toLowerCase();
      if (lower === 'ctrl' || lower === 'control') return 'ctrl';
      if (lower === 'alt') return 'alt';
      if (lower === 'shift') return 'shift';
      if (lower === 'meta' || lower === 'super' || lower === 'win' || lower === 'cmd') return 'super';
      if (lower === 'enter' || lower === 'return') return 'Return';
      if (lower === 'esc' || lower === 'escape') return 'Escape';
      if (lower === 'tab') return 'Tab';
      if (lower === 'space') return 'space';
      if (lower === 'backspace') return 'BackSpace';
      if (lower === 'delete' || lower === 'del') return 'Delete';
      if (lower === 'up' || lower === 'arrowup') return 'Up';
      if (lower === 'down' || lower === 'arrowdown') return 'Down';
      if (lower === 'left' || lower === 'arrowleft') return 'Left';
      if (lower === 'right' || lower === 'arrowright') return 'Right';
      if (/^f([1-9]|1[0-2])$/i.test(part)) return part.toUpperCase();
      if (part.length === 1) return part.toLowerCase();
      return part;
    })
    .join('+');
}

const WIN32_TYPE_DEF = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class CCWin32Input {
  [DllImport("user32.dll", SetLastError=true)]
  public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll", SetLastError=true)]
  public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll", SetLastError=true)]
  public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
}
"@
`;

async function runPowerShell(
  script: string,
  extraEnv: Record<string, string>,
  signal?: AbortSignal,
): Promise<void> {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    {
      env: { ...process.env, ...extraEnv },
      timeout: 15_000,
      signal,
      windowsHide: true,
    },
  );
}

async function runXdotool(args: string[], signal?: AbortSignal): Promise<void> {
  if (!process.env.DISPLAY || !process.env.DISPLAY.trim()) {
    throw new Error('Host desktop control on Linux requires an active X11 DISPLAY.');
  }
  await execFileAsync('xdotool', args, {
    env: process.env,
    timeout: 15_000,
    signal,
  });
}

class HostDesktopDriverImpl implements HostDesktopDriver {
  private isMock(): boolean {
    return process.env.CC_HOST_DESKTOP_DRIVER === 'mock';
  }

  async move(input: HostDesktopMoveInput): Promise<{ ok: boolean; x: number; y: number; driver: string }> {
    const x = assertFiniteCoord(input.x, 'x');
    const y = assertFiniteCoord(input.y, 'y');

    if (this.isMock()) {
      mockCalls.push({ method: 'move', args: { x, y }, timestamp: new Date().toISOString() });
      return { ok: true, x, y, driver: 'mock' };
    }

    if (process.platform === 'win32') {
      const script = `
${WIN32_TYPE_DEF}
$x = [int]$env:CC_HD_X
$y = [int]$env:CC_HD_Y
if (-not [CCWin32Input]::SetCursorPos($x, $y)) { throw "SetCursorPos failed" }
`;
      await runPowerShell(script, { CC_HD_X: String(x), CC_HD_Y: String(y) }, input.signal);
      return { ok: true, x, y, driver: 'win32' };
    }

    if (process.platform === 'linux') {
      await runXdotool(['mousemove', '--sync', String(x), String(y)], input.signal);
      return { ok: true, x, y, driver: 'linux_xdotool' };
    }

    throw new Error(`Direct host desktop control is not supported on platform "${process.platform}".`);
  }

  async click(
    input: HostDesktopClickInput,
  ): Promise<{ ok: boolean; x: number; y: number; button: HostDesktopMouseButton; doubleClick: boolean; driver: string }> {
    const x = assertFiniteCoord(input.x, 'x');
    const y = assertFiniteCoord(input.y, 'y');
    const button: HostDesktopMouseButton =
      input.button === 'right' || input.button === 'middle' ? input.button : 'left';
    const doubleClick = Boolean(input.doubleClick);

    if (this.isMock()) {
      mockCalls.push({
        method: 'click',
        args: { x, y, button, doubleClick },
        timestamp: new Date().toISOString(),
      });
      return { ok: true, x, y, button, doubleClick, driver: 'mock' };
    }

    if (process.platform === 'win32') {
      const downFlag = button === 'right' ? 0x0008 : button === 'middle' ? 0x0020 : 0x0002;
      const upFlag = button === 'right' ? 0x0010 : button === 'middle' ? 0x0040 : 0x0004;
      const repeats = doubleClick ? 2 : 1;
      const script = `
${WIN32_TYPE_DEF}
$x = [int]$env:CC_HD_X
$y = [int]$env:CC_HD_Y
$down = [uint32]$env:CC_HD_DOWN
$up = [uint32]$env:CC_HD_UP
$repeats = [int]$env:CC_HD_REPEATS
if (-not [CCWin32Input]::SetCursorPos($x, $y)) { throw "SetCursorPos failed" }
Start-Sleep -Milliseconds 15
for ($i = 0; $i -lt $repeats; $i++) {
  [CCWin32Input]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 15
  [CCWin32Input]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
  if ($i + 1 -lt $repeats) { Start-Sleep -Milliseconds 40 }
}
`;
      await runPowerShell(
        script,
        {
          CC_HD_X: String(x),
          CC_HD_Y: String(y),
          CC_HD_DOWN: String(downFlag),
          CC_HD_UP: String(upFlag),
          CC_HD_REPEATS: String(repeats),
        },
        input.signal,
      );
      return { ok: true, x, y, button, doubleClick, driver: 'win32' };
    }

    if (process.platform === 'linux') {
      const btnNum = button === 'right' ? '3' : button === 'middle' ? '2' : '1';
      const args = doubleClick
        ? ['mousemove', '--sync', String(x), String(y), 'click', '--repeat', '2', btnNum]
        : ['mousemove', '--sync', String(x), String(y), 'click', btnNum];
      await runXdotool(args, input.signal);
      return { ok: true, x, y, button, doubleClick, driver: 'linux_xdotool' };
    }

    throw new Error(`Direct host desktop control is not supported on platform "${process.platform}".`);
  }

  async type(input: HostDesktopTypeInput): Promise<{ ok: boolean; length: number; driver: string }> {
    const text = typeof input.text === 'string' ? input.text : '';
    if (!text) {
      throw new Error('host_desktop_type requires non-empty text.');
    }

    if (this.isMock()) {
      mockCalls.push({ method: 'type', args: { text }, timestamp: new Date().toISOString() });
      return { ok: true, length: text.length, driver: 'mock' };
    }

    if (process.platform === 'win32') {
      const escaped = escapeWinFormsSendKeys(text);
      const script = `
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait($env:CC_HD_SENDKEYS)
`;
      await runPowerShell(script, { CC_HD_SENDKEYS: escaped }, input.signal);
      return { ok: true, length: text.length, driver: 'win32' };
    }

    if (process.platform === 'linux') {
      await runXdotool(['type', '--delay', '12', '--', text], input.signal);
      return { ok: true, length: text.length, driver: 'linux_xdotool' };
    }

    throw new Error(`Direct host desktop control is not supported on platform "${process.platform}".`);
  }

  async hotkey(input: HostDesktopHotkeyInput): Promise<{ ok: boolean; keys: string; driver: string }> {
    const keys = typeof input.keys === 'string' ? input.keys.trim() : '';
    if (!keys) {
      throw new Error('host_desktop_hotkey requires non-empty keys.');
    }

    if (this.isMock()) {
      mockCalls.push({ method: 'hotkey', args: { keys }, timestamp: new Date().toISOString() });
      return { ok: true, keys, driver: 'mock' };
    }

    if (process.platform === 'win32') {
      const vks = resolveWin32VirtualKeys(keys);
      const script = `
${WIN32_TYPE_DEF}
$codes = $env:CC_HD_VKS.Split(',') | ForEach-Object { [byte][int]$_ }
foreach ($vk in $codes) {
  [CCWin32Input]::keybd_event($vk, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 10
}
for ($i = $codes.Length - 1; $i -ge 0; $i--) {
  [CCWin32Input]::keybd_event($codes[$i], 0, 2, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 10
}
`;
      await runPowerShell(script, { CC_HD_VKS: vks.join(',') }, input.signal);
      return { ok: true, keys, driver: 'win32' };
    }

    if (process.platform === 'linux') {
      const normalized = normalizeLinuxXdoKeys(keys);
      await runXdotool(['key', normalized], input.signal);
      return { ok: true, keys: normalized, driver: 'linux_xdotool' };
    }

    throw new Error(`Direct host desktop control is not supported on platform "${process.platform}".`);
  }
}

const singletonDriver: HostDesktopDriver = new HostDesktopDriverImpl();

export function getHostDesktopDriver(): HostDesktopDriver {
  return singletonDriver;
}

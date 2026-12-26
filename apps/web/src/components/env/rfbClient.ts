/**
 * Lightweight, zero-dependency RFC 6143 RFB 3.8 WebSocket Canvas Client.
 * Connects to /ws/desktop/:agentId/vnc for low-latency live framebuffer updates
 * and strictly ordered mouse/keyboard input during operator Take Over.
 */

export interface RfbClientCallbacks {
  onConnect?: (width: number, height: number, desktopName: string) => void;
  onResize?: (width: number, height: number) => void;
  onDisconnect?: (reason?: string) => void;
  onClipboard?: (text: string) => void;
}

const ENCODING_RAW = 0;
const ENCODING_COPY_RECT = 1;
const ENCODING_HEXTILE = 5;
const ENCODING_DESKTOP_SIZE = -223;
const ENCODING_LAST_RECT = -224;

class ByteStreamQueue {
  private chunks: Uint8Array[] = [];
  private offset = 0;
  public length = 0;

  push(data: Uint8Array): void {
    if (data.byteLength === 0) return;
    this.chunks.push(data);
    this.length += data.byteLength;
  }

  peek(n: number): Uint8Array | null {
    if (this.length < n) return null;
    if (this.chunks[0].byteLength - this.offset >= n) {
      return this.chunks[0].subarray(this.offset, this.offset + n);
    }
    const out = new Uint8Array(n);
    let written = 0;
    let chunkIdx = 0;
    let curOff = this.offset;
    while (written < n) {
      const c = this.chunks[chunkIdx];
      const take = Math.min(n - written, c.byteLength - curOff);
      out.set(c.subarray(curOff, curOff + take), written);
      written += take;
      chunkIdx += 1;
      curOff = 0;
    }
    return out;
  }

  consume(n: number): Uint8Array | null {
    const data = this.peek(n);
    if (!data) return null;
    const copy =
      data.byteLength === n && data.buffer.byteLength !== n
        ? data.slice()
        : data;
    let rem = n;
    while (rem > 0) {
      const head = this.chunks[0];
      const avail = head.byteLength - this.offset;
      if (avail <= rem) {
        rem -= avail;
        this.chunks.shift();
        this.offset = 0;
      } else {
        this.offset += rem;
        rem = 0;
      }
    }
    this.length -= n;
    return copy;
  }

  clear(): void {
    this.chunks = [];
    this.offset = 0;
    this.length = 0;
  }
}

const SPECIAL_DOM_KEY_TO_KEYSYM: Record<string, number> = {
  Backspace: 0xff08,
  Tab: 0xff09,
  Enter: 0xff0d,
  Return: 0xff0d,
  Pause: 0xff13,
  ScrollLock: 0xff14,
  Escape: 0xff1b,
  Delete: 0xffff,
  Home: 0xff50,
  ArrowLeft: 0xff51,
  ArrowUp: 0xff52,
  ArrowRight: 0xff53,
  ArrowDown: 0xff54,
  PageUp: 0xff55,
  PageDown: 0xff56,
  End: 0xff57,
  Insert: 0xff63,
  ContextMenu: 0xff67,
  F1: 0xffbe,
  F2: 0xffbf,
  F3: 0xffc0,
  F4: 0xffc1,
  F5: 0xffc2,
  F6: 0xffc3,
  F7: 0xffc4,
  F8: 0xffc5,
  F9: 0xffc6,
  F10: 0xffc7,
  F11: 0xffc8,
  F12: 0xffc9,
  Shift: 0xffe1,
  ShiftLeft: 0xffe1,
  ShiftRight: 0xffe2,
  Control: 0xffe3,
  ControlLeft: 0xffe3,
  ControlRight: 0xffe4,
  CapsLock: 0xffe5,
  Meta: 0xffeb,
  MetaLeft: 0xffeb,
  MetaRight: 0xffec,
  Alt: 0xffe9,
  AltLeft: 0xffe9,
  AltRight: 0xffea,
  AltGraph: 0xffea,
  NumLock: 0xff7f,
};

export function domKeyToX11Keysym(e: KeyboardEvent): number | null {
  const key = e.key;
  if (key in SPECIAL_DOM_KEY_TO_KEYSYM) {
    if (key === 'Shift' && e.code === 'ShiftRight') return 0xffe2;
    if (key === 'Control' && e.code === 'ControlRight') return 0xffe4;
    if (key === 'Alt' && e.code === 'AltRight') return 0xffea;
    if (key === 'Meta' && e.code === 'MetaRight') return 0xffec;
    return SPECIAL_DOM_KEY_TO_KEYSYM[key];
  }
  if (key.length === 1) {
    const cp = key.codePointAt(0);
    if (cp === undefined) return null;
    if (cp >= 0x20 && cp <= 0xff) return cp;
    if (cp >= 0x100) return 0x01000000 | cp;
  }
  return null;
}

type HandshakeState =
  | 'version'
  | 'sec_types'
  | 'sec_result'
  | 'server_init'
  | 'normal'
  | 'closed';

interface ActiveUpdateState {
  remainingRects: number;
  curRect: {
    x: number;
    y: number;
    w: number;
    h: number;
    encoding: number;
  } | null;
  hexTileX: number;
  hexTileY: number;
  hexBg: [number, number, number];
  hexFg: [number, number, number];
  hexSubencoding: number | null;
  hexRemainingSubrects: number;
}

function readU16(buf: Uint8Array, off = 0): number {
  return (buf[off] << 8) | buf[off + 1];
}

function readU32(buf: Uint8Array, off = 0): number {
  return (buf[off] * 0x1000000) + ((buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3]);
}

function readI32(buf: Uint8Array, off = 0): number {
  return (buf[off] << 24) | (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3];
}

function writeU16(view: DataView, off: number, val: number): void {
  view.setUint16(off, val, false);
}

function writeU32(view: DataView, off: number, val: number): void {
  view.setUint32(off, val, false);
}

export class RfbVncClient {
  private ws: WebSocket | null = null;
  private queue = new ByteStreamQueue();
  private state: HandshakeState = 'closed';
  private serverMajor = 3;
  private serverMinor = 8;
  private fbWidth = 1280;
  private fbHeight = 800;
  private ctx: CanvasRenderingContext2D | null = null;
  private activeUpdate: ActiveUpdateState | null = null;
  private activeServerMsgType: number | null = null;
  private connected = false;
  private disposed = false;
  private buttonMask = 0;
  private heldKeys = new Set<number>();

  constructor(
    private readonly url: string,
    private readonly canvas: HTMLCanvasElement,
    private readonly callbacks: RfbClientCallbacks = {},
  ) {
    this.ctx = canvas.getContext('2d', { alpha: false });
  }

  get isConnected(): boolean {
    return this.connected && this.ws?.readyState === WebSocket.OPEN;
  }

  get width(): number {
    return this.fbWidth;
  }

  get height(): number {
    return this.fbHeight;
  }

  connect(): void {
    if (this.disposed) return;
    this.state = 'version';
    this.queue.clear();
    this.activeUpdate = null;
    this.activeServerMsgType = null;

    const ws = new WebSocket(this.url, ['binary']);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onmessage = (ev) => {
      if (this.disposed || this.ws !== ws) return;
      if (ev.data instanceof ArrayBuffer) {
        this.queue.push(new Uint8Array(ev.data));
        this.drain();
      }
    };

    ws.onerror = () => {
      if (this.disposed || this.ws !== ws) return;
      this.closeWithReason('VNC WebSocket error');
    };

    ws.onclose = (ev) => {
      if (this.disposed || this.ws !== ws) return;
      this.closeWithReason(ev.reason || `VNC closed (${ev.code})`);
    };
  }

  disconnect(): void {
    this.disposed = true;
    this.releaseAllInput();
    this.connected = false;
    this.state = 'closed';
    this.queue.clear();
    const ws = this.ws;
    this.ws = null;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
  }

  private closeWithReason(reason: string): void {
    if (this.state === 'closed') return;
    this.connected = false;
    this.state = 'closed';
    this.queue.clear();
    const ws = this.ws;
    this.ws = null;
    try {
      ws?.close();
    } catch {
      // ignore
    }
    this.callbacks.onDisconnect?.(reason);
  }

  private sendRaw(buf: Uint8Array | ArrayBuffer): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(buf);
  }

  private drain(): void {
    try {
      while (this.state !== 'closed') {
        if (this.state === 'version') {
          const line = this.queue.consume(12);
          if (!line) return;
          const text = new TextDecoder('ascii').decode(line);
          const m = text.match(/^RFB (\d{3})\.(\d{3})\n$/);
          if (!m) {
            this.closeWithReason(`Invalid RFB banner: ${text.trim()}`);
            return;
          }
          this.serverMajor = Number(m[1]);
          this.serverMinor = Number(m[2]);
          const replyMinor = this.serverMinor >= 8 ? '008' : this.serverMinor >= 7 ? '007' : '003';
          this.sendRaw(new TextEncoder().encode(`RFB 003.${replyMinor}\n`));
          this.state = 'sec_types';
          continue;
        }

        if (this.state === 'sec_types') {
          if (this.serverMinor < 7) {
            const sec = this.queue.consume(4);
            if (!sec) return;
            const secType = readU32(sec);
            if (secType !== 1) {
              this.closeWithReason(`Unsupported VNC security type: ${secType}`);
              return;
            }
            this.sendClientInit();
            this.state = 'server_init';
            continue;
          }
          const head = this.queue.peek(1);
          if (!head) return;
          const count = head[0];
          if (count === 0) {
            const hdr = this.queue.peek(5);
            if (!hdr) return;
            const reasonLen = readU32(hdr, 1);
            const full = this.queue.consume(5 + reasonLen);
            if (!full) return;
            this.closeWithReason(new TextDecoder().decode(full.subarray(5)));
            return;
          }
          const list = this.queue.consume(1 + count);
          if (!list) return;
          let hasNone = false;
          for (let i = 1; i < list.length; i += 1) {
            if (list[i] === 1) {
              hasNone = true;
              break;
            }
          }
          if (!hasNone) {
            this.closeWithReason('VNC server requires authentication (only SecurityType None supported on loopback).');
            return;
          }
          this.sendRaw(new Uint8Array([1]));
          this.state = this.serverMinor >= 8 ? 'sec_result' : 'server_init';
          if (this.state === 'server_init') {
            this.sendClientInit();
          }
          continue;
        }

        if (this.state === 'sec_result') {
          const res = this.queue.consume(4);
          if (!res) return;
          const status = readU32(res);
          if (status !== 0) {
            this.closeWithReason(`VNC security handshake failed (${status})`);
            return;
          }
          this.sendClientInit();
          this.state = 'server_init';
          continue;
        }

        if (this.state === 'server_init') {
          const hdr = this.queue.peek(24);
          if (!hdr) return;
          const nameLen = readU32(hdr, 20);
          const full = this.queue.consume(24 + nameLen);
          if (!full) return;
          this.fbWidth = readU16(full, 0);
          this.fbHeight = readU16(full, 2);
          const desktopName = new TextDecoder().decode(full.subarray(24));
          this.resizeCanvas(this.fbWidth, this.fbHeight);
          this.sendSetPixelFormat();
          this.sendSetEncodings();
          this.sendFramebufferUpdateRequest(false);
          this.state = 'normal';
          this.connected = true;
          this.callbacks.onConnect?.(this.fbWidth, this.fbHeight, desktopName);
          continue;
        }

        if (this.state === 'normal') {
          if (this.activeUpdate) {
            if (!this.processFramebufferUpdate()) return;
            continue;
          }
          if (this.activeServerMsgType === null) {
            const t = this.queue.consume(1);
            if (!t) return;
            this.activeServerMsgType = t[0];
          }
          const msgType = this.activeServerMsgType;
          if (msgType === 0) {
            const hdr = this.queue.consume(3);
            if (!hdr) return;
            const numRects = readU16(hdr, 1);
            this.activeServerMsgType = null;
            this.activeUpdate = {
              remainingRects: numRects,
              curRect: null,
              hexTileX: 0,
              hexTileY: 0,
              hexBg: [0, 0, 0],
              hexFg: [255, 255, 255],
              hexSubencoding: null,
              hexRemainingSubrects: 0,
            };
            if (numRects === 0) {
              this.activeUpdate = null;
              this.sendFramebufferUpdateRequest(true);
            }
            continue;
          }
          if (msgType === 1) {
            // SetColourMapEntries
            const hdr = this.queue.peek(5);
            if (!hdr) return;
            const numColors = readU16(hdr, 3);
            if (!this.queue.consume(5 + numColors * 6)) return;
            this.activeServerMsgType = null;
            continue;
          }
          if (msgType === 2) {
            // Bell
            this.activeServerMsgType = null;
            continue;
          }
          if (msgType === 3) {
            // ServerCutText
            const hdr = this.queue.peek(7);
            if (!hdr) return;
            const len = readU32(hdr, 3);
            const full = this.queue.consume(7 + len);
            if (!full) return;
            this.activeServerMsgType = null;
            this.callbacks.onClipboard?.(new TextDecoder('latin1').decode(full.subarray(7)));
            continue;
          }
          this.closeWithReason(`Unknown RFB server message type: ${msgType}`);
          return;
        }
      }
    } catch (err) {
      this.closeWithReason(err instanceof Error ? err.message : String(err));
    }
  }

  private processFramebufferUpdate(): boolean {
    const u = this.activeUpdate;
    if (!u) return true;

    while (u.remainingRects > 0) {
      if (!u.curRect) {
        const hdr = this.queue.consume(12);
        if (!hdr) return false;
        const x = readU16(hdr, 0);
        const y = readU16(hdr, 2);
        const w = readU16(hdr, 4);
        const h = readU16(hdr, 6);
        const encoding = readI32(hdr, 8);
        if (encoding === ENCODING_LAST_RECT) {
          this.activeUpdate = null;
          this.sendFramebufferUpdateRequest(true);
          return true;
        }
        if (encoding === ENCODING_DESKTOP_SIZE) {
          this.fbWidth = w;
          this.fbHeight = h;
          this.resizeCanvas(w, h);
          this.callbacks.onResize?.(w, h);
          u.remainingRects -= 1;
          continue;
        }
        u.curRect = { x, y, w, h, encoding };
        u.hexTileX = 0;
        u.hexTileY = 0;
        u.hexSubencoding = null;
        u.hexRemainingSubrects = 0;
      }

      const r = u.curRect;
      if (r.encoding === ENCODING_RAW) {
        const needed = r.w * r.h * 4;
        const pixels = this.queue.consume(needed);
        if (!pixels) return false;
        this.paintRgbaRect(r.x, r.y, r.w, r.h, pixels);
        u.curRect = null;
        u.remainingRects -= 1;
        continue;
      }

      if (r.encoding === ENCODING_COPY_RECT) {
        const src = this.queue.consume(4);
        if (!src) return false;
        const srcX = readU16(src, 0);
        const srcY = readU16(src, 2);
        if (this.ctx && r.w > 0 && r.h > 0) {
          this.ctx.drawImage(this.canvas, srcX, srcY, r.w, r.h, r.x, r.y, r.w, r.h);
        }
        u.curRect = null;
        u.remainingRects -= 1;
        continue;
      }

      if (r.encoding === ENCODING_HEXTILE) {
        if (!this.processHextileRect(u, r)) return false;
        u.curRect = null;
        u.remainingRects -= 1;
        continue;
      }

      this.closeWithReason(`Unsupported RFB encoding: ${r.encoding}`);
      return false;
    }

    this.activeUpdate = null;
    this.sendFramebufferUpdateRequest(true);
    return true;
  }

  private processHextileRect(
    u: ActiveUpdateState,
    r: { x: number; y: number; w: number; h: number },
  ): boolean {
    while (u.hexTileY < r.h) {
      const th = Math.min(16, r.h - u.hexTileY);
      while (u.hexTileX < r.w) {
        const tw = Math.min(16, r.w - u.hexTileX);
        const tx = r.x + u.hexTileX;
        const ty = r.y + u.hexTileY;

        if (u.hexSubencoding === null) {
          const sb = this.queue.consume(1);
          if (!sb) return false;
          u.hexSubencoding = sb[0];
        }

        const sub = u.hexSubencoding;
        if ((sub & 0x01) !== 0) {
          // Raw tile
          const pixels = this.queue.consume(tw * th * 4);
          if (!pixels) return false;
          this.paintRgbaRect(tx, ty, tw, th, pixels);
          u.hexSubencoding = null;
          u.hexTileX += 16;
          continue;
        }

        const hasBg = (sub & 0x02) !== 0;
        const hasFg = (sub & 0x04) !== 0;
        const anySub = (sub & 0x08) !== 0;
        const coloured = (sub & 0x10) !== 0;
        const headerBytes = (hasBg ? 4 : 0) + (hasFg ? 4 : 0) + (anySub ? 1 : 0);
        const hdr = this.queue.peek(headerBytes);
        if (!hdr) return false;
        let subBytes = 0;
        if (anySub) {
          const count = hdr[(hasBg ? 4 : 0) + (hasFg ? 4 : 0)];
          subBytes = count * (coloured ? 6 : 2);
        }
        const tileData = this.queue.consume(headerBytes + subBytes);
        if (!tileData) return false;

        let p = 0;
        if (hasBg) {
          u.hexBg = [tileData[p], tileData[p + 1], tileData[p + 2]];
          p += 4;
        }
        if (hasFg) {
          u.hexFg = [tileData[p], tileData[p + 1], tileData[p + 2]];
          p += 4;
        }
        if (this.ctx) {
          this.ctx.fillStyle = `rgb(${u.hexBg[0]},${u.hexBg[1]},${u.hexBg[2]})`;
          this.ctx.fillRect(tx, ty, tw, th);
        }
        if (anySub) {
          const count = tileData[p++];
          for (let i = 0; i < count; i += 1) {
            let cr = u.hexFg[0];
            let cg = u.hexFg[1];
            let cb = u.hexFg[2];
            if (coloured) {
              cr = tileData[p];
              cg = tileData[p + 1];
              cb = tileData[p + 2];
              p += 4;
            }
            const xy = tileData[p++];
            const wh = tileData[p++];
            const sx = (xy >> 4) & 0x0f;
            const sy = xy & 0x0f;
            const sw = ((wh >> 4) & 0x0f) + 1;
            const sh = (wh & 0x0f) + 1;
            if (this.ctx) {
              this.ctx.fillStyle = `rgb(${cr},${cg},${cb})`;
              this.ctx.fillRect(tx + sx, ty + sy, sw, sh);
            }
          }
        }
        u.hexSubencoding = null;
        u.hexTileX += 16;
      }
      u.hexTileX = 0;
      u.hexTileY += 16;
    }
    return true;
  }

  private paintRgbaRect(x: number, y: number, w: number, h: number, data: Uint8Array): void {
    if (!this.ctx || w <= 0 || h <= 0) return;
    const imgData = this.ctx.createImageData(w, h);
    const dst = imgData.data;
    const len = w * h * 4;
    for (let i = 0; i < len; i += 4) {
      dst[i] = data[i];
      dst[i + 1] = data[i + 1];
      dst[i + 2] = data[i + 2];
      dst[i + 3] = 255;
    }
    this.ctx.putImageData(imgData, x, y);
  }

  private resizeCanvas(w: number, h: number): void {
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    if (this.ctx) {
      this.ctx.fillStyle = '#090c11';
      this.ctx.fillRect(0, 0, w, h);
    }
  }

  private sendClientInit(): void {
    this.sendRaw(new Uint8Array([1])); // shared = 1
  }

  private sendSetPixelFormat(): void {
    const buf = new ArrayBuffer(20);
    const view = new DataView(buf);
    view.setUint8(0, 0); // SetPixelFormat
    view.setUint8(4, 32); // bitsPerPixel
    view.setUint8(5, 24); // depth
    view.setUint8(6, 0); // bigEndianFlag = 0 (little-endian)
    view.setUint8(7, 1); // trueColorFlag = 1
    writeU16(view, 8, 255); // redMax
    writeU16(view, 10, 255); // greenMax
    writeU16(view, 12, 255); // blueMax
    view.setUint8(14, 0); // redShift (R byte 0)
    view.setUint8(15, 8); // greenShift (G byte 1)
    view.setUint8(16, 16); // blueShift (B byte 2)
    this.sendRaw(buf);
  }

  private sendSetEncodings(): void {
    const encs = [ENCODING_COPY_RECT, ENCODING_HEXTILE, ENCODING_RAW, ENCODING_DESKTOP_SIZE, ENCODING_LAST_RECT];
    const buf = new ArrayBuffer(4 + encs.length * 4);
    const view = new DataView(buf);
    view.setUint8(0, 2); // SetEncodings
    writeU16(view, 2, encs.length);
    encs.forEach((enc, idx) => {
      view.setInt32(4 + idx * 4, enc, false);
    });
    this.sendRaw(buf);
  }

  private sendFramebufferUpdateRequest(incremental: boolean): void {
    const buf = new ArrayBuffer(10);
    const view = new DataView(buf);
    view.setUint8(0, 3); // FramebufferUpdateRequest
    view.setUint8(1, incremental ? 1 : 0);
    writeU16(view, 2, 0);
    writeU16(view, 4, 0);
    writeU16(view, 6, this.fbWidth);
    writeU16(view, 8, this.fbHeight);
    this.sendRaw(buf);
  }

  sendPointer(x: number, y: number, mask?: number): void {
    if (!this.isConnected) return;
    if (mask !== undefined) this.buttonMask = mask & 0x7f;
    const cx = Math.max(0, Math.min(this.fbWidth - 1, Math.round(x)));
    const cy = Math.max(0, Math.min(this.fbHeight - 1, Math.round(y)));
    const buf = new ArrayBuffer(6);
    const view = new DataView(buf);
    view.setUint8(0, 5); // PointerEvent
    view.setUint8(1, this.buttonMask);
    writeU16(view, 2, cx);
    writeU16(view, 4, cy);
    this.sendRaw(buf);
  }

  setButtonDown(x: number, y: number, button: 'left' | 'middle' | 'right', down: boolean): void {
    const bit = button === 'right' ? 4 : button === 'middle' ? 2 : 1;
    const next = down ? this.buttonMask | bit : this.buttonMask & ~bit;
    this.sendPointer(x, y, next);
  }

  sendWheel(x: number, y: number, deltaX: number, deltaY: number): void {
    if (!this.isConnected) return;
    const isHoriz = Math.abs(deltaX) > Math.abs(deltaY) && Math.abs(deltaX) > 0;
    const bit = isHoriz ? (deltaX < 0 ? 32 : 64) : deltaY < 0 ? 8 : 16;
    const mag = isHoriz ? Math.abs(deltaX) : Math.abs(deltaY);
    const ticks = Math.max(1, Math.min(6, Math.round(mag / 40) || 1));
    const base = this.buttonMask;
    for (let i = 0; i < ticks; i += 1) {
      this.sendPointer(x, y, base | bit);
      this.sendPointer(x, y, base);
    }
    this.buttonMask = base;
  }

  sendKey(keysym: number, down: boolean): void {
    if (!this.isConnected) return;
    if (down) this.heldKeys.add(keysym);
    else this.heldKeys.delete(keysym);
    const buf = new ArrayBuffer(8);
    const view = new DataView(buf);
    view.setUint8(0, 4); // KeyEvent
    view.setUint8(1, down ? 1 : 0);
    writeU32(view, 4, keysym >>> 0);
    this.sendRaw(buf);
  }

  sendText(text: string): void {
    if (!this.isConnected || !text) return;
    for (const ch of text) {
      const cp = ch.codePointAt(0);
      if (cp === undefined) continue;
      if (ch === '\n' || ch === '\r') {
        this.sendKey(0xff0d, true);
        this.sendKey(0xff0d, false);
        continue;
      }
      const ks = cp >= 0x20 && cp <= 0xff ? cp : 0x01000000 | cp;
      this.sendKey(ks, true);
      this.sendKey(ks, false);
    }
  }

  sendClipboardText(text: string): void {
    if (!this.isConnected) return;
    const bytes = new TextEncoder().encode(text);
    const buf = new Uint8Array(8 + bytes.length);
    const view = new DataView(buf.buffer);
    view.setUint8(0, 6); // ClientCutText
    writeU32(view, 4, bytes.length);
    buf.set(bytes, 8);
    this.sendRaw(buf);
  }

  releaseAllInput(): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      for (const ks of Array.from(this.heldKeys)) {
        const buf = new ArrayBuffer(8);
        const view = new DataView(buf);
        view.setUint8(0, 4);
        view.setUint8(1, 0);
        writeU32(view, 4, ks >>> 0);
        this.sendRaw(buf);
      }
      if (this.buttonMask !== 0) {
        this.buttonMask = 0;
        const buf = new ArrayBuffer(6);
        const view = new DataView(buf);
        view.setUint8(0, 5);
        view.setUint8(1, 0);
        this.sendRaw(buf);
      }
    }
    this.heldKeys.clear();
    this.buttonMask = 0;
  }
}

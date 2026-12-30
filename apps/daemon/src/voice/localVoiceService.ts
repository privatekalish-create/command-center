import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { VoiceStatus, VoiceTranscribeResponse } from '@command-center/shared';
import { locateOnPath, resolveSpawnTarget } from '../providers/processUtils.js';

export const MAX_VOICE_AUDIO_BYTES = 15 * 1024 * 1024;

const WHISPER_CANDIDATES = ['whisper-cli', 'whisper', 'whisper.cpp', 'faster-whisper'] as const;

export class LocalVoiceService {
  private cachedCommand: string | null | undefined = undefined;
  private cachedPath: string | null = null;

  probeStatus(configuredCommand?: string): VoiceStatus {
    const candidates = configuredCommand
      ? [configuredCommand, ...WHISPER_CANDIDATES]
      : [...WHISPER_CANDIDATES];
    for (const cmd of candidates) {
      const located = locateOnPath(cmd);
      if (!located) continue;
      try {
        const target = resolveSpawnTarget(cmd, ['--version']);
        execFileSync(target.executable, target.args, {
          encoding: 'utf-8',
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 2500,
          env: { ...process.env, ...(target.extraEnv ?? {}) },
        });
        this.cachedCommand = cmd;
        this.cachedPath = located;
        return { localWhisperAvailable: true, whisperPath: located, privacyStrictSafe: true };
      } catch {
        // Binary exists but --version failed; still treat as present if executable
        this.cachedCommand = cmd;
        this.cachedPath = located;
        return { localWhisperAvailable: true, whisperPath: located, privacyStrictSafe: true };
      }
    }
    this.cachedCommand = null;
    this.cachedPath = null;
    return { localWhisperAvailable: false, whisperPath: null, privacyStrictSafe: true };
  }

  async transcribeLocalAudio(
    audioBuffer: Buffer,
    filename: string,
    modelName = 'base',
  ): Promise<VoiceTranscribeResponse> {
    const start = Date.now();
    if (!Buffer.isBuffer(audioBuffer) || audioBuffer.length === 0) {
      throw new Error('Empty audio buffer');
    }
    if (audioBuffer.length > MAX_VOICE_AUDIO_BYTES) {
      throw new Error(`Audio exceeds ${MAX_VOICE_AUDIO_BYTES} byte limit`);
    }
    const status = this.probeStatus();
    if (!status.localWhisperAvailable || !status.whisperPath) {
      return {
        text: '',
        provider: 'browser_speech',
        durationMs: Date.now() - start,
      };
    }

    const ext = path.extname(filename || 'audio.webm').replace(/[^a-zA-Z0-9.]/g, '') || '.webm';
    const tempAudio = path.join(os.tmpdir(), `cc-voice-${process.pid}-${Date.now()}${ext}`);
    try {
      fs.writeFileSync(tempAudio, audioBuffer, { mode: 0o600 });
      const cmd = this.cachedCommand || 'whisper';
      const args = ['--model', modelName, '--output-txt', '--output-dir', os.tmpdir(), tempAudio];
      const target = resolveSpawnTarget(cmd, args);
      const stdout = await new Promise<string>((resolve, reject) => {
        execFile(
          target.executable,
          target.args,
          {
            encoding: 'utf-8',
            timeout: 30_000,
            maxBuffer: 4 * 1024 * 1024,
            windowsHide: true,
            env: { ...process.env, ...(target.extraEnv ?? {}) },
          },
          (err, out) => {
            if (err) reject(err);
            else resolve(String(out ?? ''));
          },
        );
      });
      return {
        text: stdout.trim(),
        provider: 'local_whisper',
        durationMs: Date.now() - start,
      };
    } finally {
      try {
        fs.rmSync(tempAudio, { force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  }
}

import { useCallback, useEffect, useRef, useState } from 'react';
import type { VoiceSettings, VoiceStatus, VoiceTranscribeResponse } from '@command-center/shared';
import {
  ChevronDown,
  ChevronUp,
  Loader2,
  Mic,
  MicOff,
  Send,
  ShieldCheck,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionResultListLike {
  readonly length: number;
  [index: number]: SpeechRecognitionResultLike;
}

interface SpeechRecognitionEventLike extends Event {
  readonly resultIndex: number;
  readonly results: SpeechRecognitionResultListLike;
}

interface SpeechRecognitionErrorEventLike extends Event {
  readonly error: string;
  readonly message?: string;
}

interface SpeechRecognitionLike extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

type SpeechWindow = Window & {
  SpeechRecognition?: SpeechRecognitionCtor;
  webkitSpeechRecognition?: SpeechRecognitionCtor;
};

export interface VoiceDictationPaneProps {
  defaultOpen?: boolean;
  privacyStrict?: boolean;
  voiceStatus?: VoiceStatus | null;
  settings?: Partial<VoiceSettings>;
  onInsert?: (text: string) => void;
  onSend?: (text: string) => void;
  onTranscribeAudio?: (audioBase64: string, mimeType: string) => Promise<VoiceTranscribeResponse | string>;
  onSettingsChange?: (patch: Partial<VoiceSettings>) => void;
  className?: string;
}

export interface VoiceMicTriggerProps {
  listening: boolean;
  onClick: () => void;
  disabled?: boolean;
  label?: string;
}

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as SpeechWindow;
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

async function postTranscribeAudio(
  audioBase64: string,
  mimeType: string,
): Promise<VoiceTranscribeResponse> {
  const token = typeof localStorage !== 'undefined' ? localStorage.getItem('cc_auth_token') : null;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch('/api/voice/transcribe', {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify({ audioBase64, mimeType }),
  });
  if (!res.ok) {
    throw new Error(`Transcription failed (${res.status})`);
  }
  const data = (await res.json()) as VoiceTranscribeResponse;
  return data;
}

export function VoiceMicTrigger({ listening, onClick, disabled, label }: VoiceMicTriggerProps) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-label={label ?? (listening ? 'Stop voice dictation' : 'Start voice dictation')}
      className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 border control-radius text-xs font-medium cursor-pointer disabled:opacity-50"
      style={{
        backgroundColor: listening ? 'var(--status-danger-bg)' : 'var(--bg-panel)',
        borderColor: listening ? 'var(--status-danger)' : 'var(--border-subtle)',
        color: listening ? 'var(--status-danger)' : 'var(--text-secondary)',
      }}
    >
      {listening ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
      <span>{listening ? 'Listening...' : 'Voice'}</span>
    </button>
  );
}

export function VoiceDictationPane({
  defaultOpen = false,
  privacyStrict = true,
  voiceStatus = null,
  settings,
  onInsert,
  onSend,
  onTranscribeAudio,
  onSettingsChange,
  className,
}: VoiceDictationPaneProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [listening, setListening] = useState(false);
  const [recordingWhisper, setRecordingWhisper] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [finalText, setFinalText] = useState('');
  const [interimText, setInterimText] = useState('');
  const [ttsEnabled, setTtsEnabled] = useState(settings?.ttsEnabled ?? false);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaChunksRef = useRef<Blob[]>([]);

  const speechSupported = Boolean(getSpeechRecognitionCtor());
  const whisperAvailable = Boolean(voiceStatus?.localWhisperAvailable);
  const engine: 'local_whisper' | 'browser_speech' =
    settings?.sttProvider === 'local_whisper' && whisperAvailable ? 'local_whisper' : 'browser_speech';

  useEffect(() => {
    if (settings?.ttsEnabled !== undefined) {
      setTtsEnabled(settings.ttsEnabled);
    }
  }, [settings?.ttsEnabled]);

  const combinedTranscript = [finalText, interimText].filter(Boolean).join(' ').trim();

  const stopBrowserSpeech = useCallback(() => {
    const rec = recognitionRef.current;
    if (rec) {
      try {
        rec.stop();
      } catch {
        // Ignore duplicate stop calls.
      }
      recognitionRef.current = null;
    }
    setListening(false);
  }, []);

  const startBrowserSpeech = useCallback(() => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setError('Browser SpeechRecognition is unavailable in this environment. Use Local Whisper recording.');
      return;
    }
    setError(null);
    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = 'en-US';

    recognition.onresult = (event) => {
      let interim = '';
      let finalChunk = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const transcript = result[0]?.transcript ?? '';
        if (result.isFinal) {
          finalChunk += transcript;
        } else {
          interim += transcript;
        }
      }
      if (finalChunk) {
        setFinalText((prev) => `${prev}${prev ? ' ' : ''}${finalChunk.trim()}`.trim());
      }
      setInterimText(interim);
    };

    recognition.onerror = (event) => {
      if (event.error !== 'aborted' && event.error !== 'no-speech') {
        setError(`Speech recognition error: ${event.error}`);
      }
      setListening(false);
    };

    recognition.onend = () => {
      setListening(false);
      recognitionRef.current = null;
      setInterimText('');
    };

    try {
      recognition.start();
      recognitionRef.current = recognition;
      setListening(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start browser dictation');
    }
  }, []);

  const stopWhisperRecording = useCallback(() => {
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop();
    }
    setRecordingWhisper(false);
  }, []);

  const startWhisperRecording = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setError('Microphone capture is unavailable in this environment.');
      return;
    }
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      mediaChunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) mediaChunksRef.current.push(event.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((track) => track.stop());
        mediaRecorderRef.current = null;
        if (mediaChunksRef.current.length === 0) return;
        const blob = new Blob(mediaChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        setTranscribing(true);
        try {
          const buffer = await blob.arrayBuffer();
          const base64 = arrayBufferToBase64(buffer);
          const result = onTranscribeAudio
            ? await onTranscribeAudio(base64, blob.type || 'audio/webm')
            : await postTranscribeAudio(base64, blob.type || 'audio/webm');
          const text = typeof result === 'string' ? result : result.text;
          if (text.trim()) {
            setFinalText((prev) => `${prev}${prev ? ' ' : ''}${text.trim()}`.trim());
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Local Whisper transcription failed');
        } finally {
          setTranscribing(false);
        }
      };
      mediaRecorderRef.current = recorder;
      recorder.start();
      setRecordingWhisper(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Microphone permission denied');
    }
  }, [onTranscribeAudio]);

  useEffect(() => {
    return () => {
      stopBrowserSpeech();
      stopWhisperRecording();
    };
  }, [stopBrowserSpeech, stopWhisperRecording]);

  const handlePrimaryMic = () => {
    if (engine === 'local_whisper') {
      if (recordingWhisper) {
        stopWhisperRecording();
      } else {
        void startWhisperRecording();
      }
      return;
    }
    if (listening) {
      stopBrowserSpeech();
    } else {
      startBrowserSpeech();
    }
  };

  const handleInsert = () => {
    if (!combinedTranscript || !onInsert) return;
    onInsert(combinedTranscript);
  };

  const handleSend = () => {
    if (!combinedTranscript || !onSend) return;
    onSend(combinedTranscript);
    setFinalText('');
    setInterimText('');
  };

  const handleToggleTts = () => {
    const next = !ttsEnabled;
    setTtsEnabled(next);
    onSettingsChange?.({ ttsEnabled: next });
    if (!next && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  };

  const isActive = listening || recordingWhisper;

  return (
    <div
      className={`border control-radius overflow-hidden text-xs ${className ?? ''}`}
      style={{
        backgroundColor: 'var(--bg-panel)',
        borderColor: 'var(--border-default)',
      }}
    >
      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5">
        <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
          <VoiceMicTrigger
            listening={isActive}
            onClick={handlePrimaryMic}
            disabled={transcribing}
            label={isActive ? 'Stop dictation' : 'Start dictation'}
          />
          <button
            type="button"
            onClick={() => setOpen((prev) => !prev)}
            className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer cc-hover-surface"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            {open ? <ChevronDown className="w-3 h-3" /> : <ChevronUp className="w-3 h-3" />}
            DICTATION
          </button>
          <span
            className="inline-flex items-center gap-1 px-1.5 py-0.5 border font-mono-tech text-[9.5px] font-semibold"
            style={{
              backgroundColor: engine === 'local_whisper' ? 'var(--status-success-bg)' : 'var(--accent-bg)',
              borderColor: engine === 'local_whisper' ? 'var(--status-success-muted)' : 'var(--accent-primary)',
              color: engine === 'local_whisper' ? 'var(--status-success)' : 'var(--accent-primary)',
            }}
          >
            {engine === 'local_whisper' ? 'LOCAL WHISPER' : 'BROWSER DICTATION'}
          </span>
          {privacyStrict && (
            <span
              className="inline-flex items-center gap-1 px-1.5 py-0.5 border font-mono-tech text-[9.5px] font-semibold"
              style={{
                backgroundColor: 'var(--status-success-bg)',
                borderColor: 'var(--status-success-muted)',
                color: 'var(--status-success)',
              }}
            >
              <ShieldCheck className="w-3 h-3" />
              PRIVACY STRICT
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={handleToggleTts}
          aria-pressed={ttsEnabled}
          aria-label={ttsEnabled ? 'Disable text to speech' : 'Enable text to speech'}
          className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer"
          style={{
            backgroundColor: ttsEnabled ? 'var(--accent-bg)' : 'var(--bg-surface)',
            borderColor: ttsEnabled ? 'var(--accent-primary)' : 'var(--border-subtle)',
            color: ttsEnabled ? 'var(--accent-primary)' : 'var(--text-muted)',
          }}
        >
          {ttsEnabled ? <Volume2 className="w-3 h-3" /> : <VolumeX className="w-3 h-3" />}
          TTS
        </button>
      </div>

      {open && (
        <div
          className="px-3 py-2.5 border-t space-y-2"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div
            className="min-h-[48px] px-2.5 py-2 border control-radius"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            {combinedTranscript ? (
              <p className="leading-relaxed">
                <span>{finalText}</span>
                {interimText && (
                  <span style={{ color: 'var(--text-muted)' }}> {interimText}</span>
                )}
              </p>
            ) : (
              <span style={{ color: 'var(--text-muted)' }}>
                {listening
                  ? 'Listening via browser SpeechRecognition...'
                  : recordingWhisper
                    ? 'Recording audio for Local Whisper...'
                    : 'Click the microphone button to start dictating.'}
              </span>
            )}
          </div>

          {error && (
            <div
              className="px-2.5 py-1.5 border control-radius text-[11px]"
              style={{
                backgroundColor: 'var(--status-danger-bg)',
                borderColor: 'var(--status-danger)',
                color: 'var(--status-danger-text)',
              }}
            >
              {error}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
              <button
                type="button"
                onClick={() => {
                  onSettingsChange?.({
                    sttProvider: engine === 'local_whisper' ? 'browser_speech' : 'local_whisper',
                  });
                }}
                disabled={engine === 'browser_speech' && !whisperAvailable}
                className="px-2 py-0.5 border control-radius cursor-pointer disabled:opacity-45"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                Switch to {engine === 'local_whisper' ? 'Browser Dictation' : 'Local Whisper'}
              </button>
              {transcribing && (
                <span className="inline-flex items-center gap-1">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  TRANSCRIBING...
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!combinedTranscript || !onInsert}
                onClick={handleInsert}
                className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                INSERT
              </button>
              <button
                type="button"
                disabled={!combinedTranscript || !onSend}
                onClick={handleSend}
                className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                style={{
                  backgroundColor: 'var(--accent-bg-strong)',
                  borderColor: 'var(--accent-primary)',
                  color: 'var(--accent-primary)',
                }}
              >
                <Send className="w-3 h-3" />
                SEND
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

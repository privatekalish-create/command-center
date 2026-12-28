import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Image as ImageIcon, Loader2, RefreshCw } from 'lucide-react';
import { DialogShell } from '../ui/DialogShell.js';

interface WebcamCaptureModalProps {
  open: boolean;
  onClose: () => void;
  onCapture: (file: File) => void;
  onChooseFileFallback: () => void;
}

export function WebcamCaptureModal({
  open,
  onClose,
  onCapture,
  onChooseFileFallback,
}: WebcamCaptureModalProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cameraRunIdRef = useRef(0);
  const isMountedRef = useRef(true);
  const [status, setStatus] = useState<'starting' | 'ready' | 'unavailable'>('starting');
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);

  const stopStream = useCallback(() => {
    cameraRunIdRef.current += 1;
    const stream = streamRef.current;
    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      stopStream();
    };
  }, [stopStream]);

  const startCamera = useCallback(async () => {
    stopStream();
    const runId = ++cameraRunIdRef.current;
    setStatus('starting');
    setErrorDetail(null);

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setStatus('unavailable');
      setErrorDetail('Camera API is not supported in this browser or environment.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true });
      if (!isMountedRef.current || cameraRunIdRef.current !== runId) {
        for (const track of stream.getTracks()) {
          try {
            track.stop();
          } catch {
            // ignore
          }
        }
        return;
      }
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        try {
          await videoRef.current.play();
        } catch {
          // autoplay attribute handles playback in browsers where play() rejects silently
        }
      }
      if (!isMountedRef.current || cameraRunIdRef.current !== runId) {
        stopStream();
        return;
      }
      setStatus('ready');
    } catch (err) {
      if (!isMountedRef.current || cameraRunIdRef.current !== runId) {
        return;
      }
      stopStream();
      setStatus('unavailable');
      const msg = err instanceof Error ? err.message : String(err ?? '');
      setErrorDetail(msg || null);
    }
  }, [stopStream]);

  useEffect(() => {
    if (!open) {
      stopStream();
      setCapturing(false);
      return;
    }
    void startCamera();
    return () => {
      stopStream();
    };
  }, [open, startCamera, stopStream]);

  const handleCapturePhoto = async () => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || status !== 'ready' || capturing) return;

    const width = video.videoWidth || 1280;
    const height = video.videoHeight || 720;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    setCapturing(true);
    try {
      ctx.drawImage(video, 0, 0, width, height);
      const blob = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob((b) => resolve(b), 'image/png');
      });
      if (!blob) {
        setErrorDetail('Failed to capture camera frame.');
        setCapturing(false);
        return;
      }
      const filename = `camera-${Date.now()}.png`;
      const file = new File([blob], filename, { type: 'image/png' });
      stopStream();
      onCapture(file);
      onClose();
    } catch (err) {
      setErrorDetail(err instanceof Error ? err.message : 'Failed to capture camera frame.');
      setCapturing(false);
    }
  };

  const handleClose = () => {
    stopStream();
    onClose();
  };

  return (
    <DialogShell
      open={open}
      onClose={handleClose}
      ariaLabel="Take Photo with Camera"
      title="Take Photo with Camera"
      subtitle="Capture a live frame from your webcam and attach it to chat."
      icon={<Camera className="w-4 h-4" />}
      maxWidth="xl"
      footer={
        <div className="w-full flex items-center justify-between gap-2 flex-wrap">
          <button
            type="button"
            data-testid="webcam-choose-file-btn"
            onClick={() => {
              handleClose();
              onChooseFileFallback();
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-[12px] font-medium cursor-pointer cc-hover-surface"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            <ImageIcon className="w-3.5 h-3.5" />
            Choose Image File Instead
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="webcam-cancel-btn"
              onClick={handleClose}
              className="px-3.5 py-1.5 rounded-lg border text-[12px] font-medium cursor-pointer cc-hover-surface"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              Cancel
            </button>
            {status === 'ready' && (
              <button
                type="button"
                data-testid="webcam-capture-btn"
                disabled={capturing}
                onClick={() => void handleCapturePhoto()}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-[12px] font-semibold cursor-pointer disabled:opacity-50 hover:brightness-110"
                style={{
                  backgroundColor: 'var(--accent-primary)',
                  color: '#090a0d',
                }}
              >
                {capturing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Camera className="w-3.5 h-3.5" />}
                Capture Photo
              </button>
            )}
          </div>
        </div>
      }
    >
      <div className="space-y-3">
        <canvas ref={canvasRef} className="hidden" />
        <div
          className="relative w-full aspect-video rounded-xl border overflow-hidden flex items-center justify-center"
          style={{
            backgroundColor: 'var(--bg-base)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            data-testid="webcam-preview-video"
            className={`w-full h-full object-cover ${status === 'ready' ? 'block' : 'hidden'}`}
          />

          {status === 'starting' && (
            <div className="flex flex-col items-center gap-2 text-center p-6" style={{ color: 'var(--text-muted)' }}>
              <Loader2 className="w-6 h-6 animate-spin" style={{ color: 'var(--accent-primary)' }} />
              <div className="text-[13px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                Requesting camera access…
              </div>
            </div>
          )}

          {status === 'unavailable' && (
            <div
              data-testid="webcam-unavailable-notice"
              className="flex flex-col items-center gap-2.5 text-center p-6 max-w-md"
            >
              <div
                className="w-10 h-10 rounded-full border flex items-center justify-center"
                style={{
                  backgroundColor: 'var(--status-danger-bg)',
                  borderColor: 'var(--status-danger)',
                  color: 'var(--status-danger-text)',
                }}
              >
                <Camera className="w-5 h-5" />
              </div>
              <div className="text-[13.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                Camera unavailable or permission denied
              </div>
              {errorDetail && (
                <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                  {errorDetail}
                </div>
              )}
              <button
                type="button"
                onClick={() => void startCamera()}
                className="mt-1 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-[11.5px] font-medium cursor-pointer cc-hover-surface"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--accent-primary)',
                }}
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry Camera
              </button>
            </div>
          )}
        </div>
      </div>
    </DialogShell>
  );
}

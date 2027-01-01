import { useCallback, useEffect, useRef, useState } from 'react';

export type AudioRecorderError = 'not_supported' | 'permission_denied' | 'recording_failed';

interface UseAudioRecorderOptions {
  maxDurationMs?: number;
  onRecorded: (blob: Blob) => void;
}

interface UseAudioRecorderResult {
  isSupported: boolean;
  isRecording: boolean;
  elapsedMs: number;
  maxDurationMs: number;
  error: AudioRecorderError | null;
  start: () => Promise<boolean>;
  stop: () => void;
  cancel: () => void;
  clearError: () => void;
}

const PREFERRED_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
  'audio/ogg',
];

function detectSupportedMimeType(): string {
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') {
    return '';
  }
  if (typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  for (const mime of PREFERRED_MIME_TYPES) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

function isMediaRecorderSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    typeof MediaRecorder !== 'undefined'
  );
}

export function useAudioRecorder({
  maxDurationMs = 120_000,
  onRecorded,
}: UseAudioRecorderOptions): UseAudioRecorderResult {
  const isSupported = isMediaRecorderSupported();
  const [isRecording, setIsRecording] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [error, setError] = useState<AudioRecorderError | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const canceledRef = useRef(false);
  const startedAtRef = useRef<number>(0);
  const tickIntervalRef = useRef<number | null>(null);
  const autoStopTimeoutRef = useRef<number | null>(null);
  const onRecordedRef = useRef(onRecorded);
  onRecordedRef.current = onRecorded;

  const clearTimers = useCallback(() => {
    if (tickIntervalRef.current !== null) {
      window.clearInterval(tickIntervalRef.current);
      tickIntervalRef.current = null;
    }
    if (autoStopTimeoutRef.current !== null) {
      window.clearTimeout(autoStopTimeoutRef.current);
      autoStopTimeoutRef.current = null;
    }
  }, []);

  const releaseStream = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore track stop errors
        }
      }
      streamRef.current = null;
    }
  }, []);

  const stop = useCallback(() => {
    clearTimers();
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      canceledRef.current = false;
      try {
        recorder.stop();
      } catch {
        releaseStream();
        setIsRecording(false);
      }
    } else {
      releaseStream();
      setIsRecording(false);
    }
  }, [clearTimers, releaseStream]);

  const cancel = useCallback(() => {
    clearTimers();
    canceledRef.current = true;
    chunksRef.current = [];
    const recorder = recorderRef.current;
    recorderRef.current = null;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // ignore stop errors on cancel
      }
    }
    releaseStream();
    setIsRecording(false);
    setElapsedMs(0);
  }, [clearTimers, releaseStream]);

  const start = useCallback(async (): Promise<boolean> => {
    if (!isSupported) {
      setError('not_supported');
      return false;
    }

    // Clean up any previous session before starting
    cancel();
    setError(null);
    canceledRef.current = false;
    chunksRef.current = [];

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
        setError('permission_denied');
      } else {
        setError('recording_failed');
      }
      return false;
    }

    streamRef.current = stream;

    try {
      const mimeType = detectSupportedMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      recorderRef.current = recorder;

      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onerror = () => {
        clearTimers();
        releaseStream();
        recorderRef.current = null;
        chunksRef.current = [];
        setIsRecording(false);
        setError('recording_failed');
      };

      recorder.onstop = () => {
        clearTimers();
        const wasCanceled = canceledRef.current;
        const recordedChunks = chunksRef.current;
        const resolvedMime = recorder.mimeType || mimeType || 'audio/webm';
        chunksRef.current = [];
        recorderRef.current = null;
        releaseStream();
        setIsRecording(false);

        if (wasCanceled) {
          return;
        }
        const blob = new Blob(recordedChunks, { type: resolvedMime });
        if (blob.size === 0) {
          setError('recording_failed');
          return;
        }
        onRecordedRef.current(blob);
      };

      startedAtRef.current = Date.now();
      setElapsedMs(0);
      setIsRecording(true);
      recorder.start(250);

      tickIntervalRef.current = window.setInterval(() => {
        const nextElapsed = Math.min(maxDurationMs, Date.now() - startedAtRef.current);
        setElapsedMs(nextElapsed);
      }, 200);

      autoStopTimeoutRef.current = window.setTimeout(() => {
        stop();
      }, maxDurationMs);

      return true;
    } catch {
      releaseStream();
      recorderRef.current = null;
      setIsRecording(false);
      setError('recording_failed');
      return false;
    }
  }, [cancel, clearTimers, isSupported, maxDurationMs, releaseStream, stop]);

  useEffect(() => {
    return () => {
      cancel();
    };
  }, [cancel]);

  return {
    isSupported,
    isRecording,
    elapsedMs,
    maxDurationMs,
    error,
    start,
    stop,
    cancel,
    clearError: () => setError(null),
  };
}

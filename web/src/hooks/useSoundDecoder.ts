import { useCallback, useEffect, useRef, useState } from "react";
import type { GgwaveModule } from "ggwave";
import { createSharedRingBuffer, SharedPcmRingBuffer } from "../audio/SharedPcmRingBuffer";

type LegacyGgwaveGlobal = {
  Module?: Record<string, unknown> | (() => Promise<GgwaveModule>) | GgwaveModule;
  libggwave?: unknown;
  ggwave?: unknown;
  GGWave?: (() => Promise<GgwaveModule>) | GgwaveModule;
};

// Грузим libggwave.js из /public как <script> и берём модуль из window
const ggwaveFactory = async () => {
  const src = "/ggwave/libggwave.js";

  await new Promise<void>((resolve, reject) => {
    // если уже загружали — не дублируем
    if (document.querySelector(`script[src="${src}"]`)) return resolve();

    // Подготовим глобал для немодульной сборки Emscripten
    const legacyWindow = window as typeof window & LegacyGgwaveGlobal;
    if (!legacyWindow.Module || typeof legacyWindow.Module !== "object") {
      legacyWindow.Module = {};
    }

    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Failed to load " + src));
    document.head.appendChild(s);
  });

  const legacyWindow = window as typeof window & LegacyGgwaveGlobal;

  // Если собиралось с -s MODULARIZE=1 -s EXPORT_NAME=GGWave → это фабрика
  if (typeof legacyWindow.GGWave === "function") {
    const inst = await legacyWindow.GGWave(); // SINGLE_FILE → wasm внутри, locateFile не нужен
    return inst;
  }

  // Иначе Emscripten часто кладёт готовый модуль/инстанс в Module
  const candidate = legacyWindow.Module || legacyWindow.libggwave || legacyWindow.ggwave;
  if (!candidate) throw new Error("GGWave script loaded, but no Module found on window");

  // Если вдруг это фабрика — вызовем
  return typeof candidate === "function" ? await candidate() : candidate;
};

export type ListenStatus = 'idle' | 'listening' | 'decoding' | 'error';

export interface ListenOptions {
  durationMs?: number;
  onLevel?: (level: number) => void;
}

export interface UseSoundDecoderResult {
  ready: boolean;
  error: string | null;
  listen: (options: ListenOptions) => Promise<Uint8Array | null>;
  release: () => void;
  status: ListenStatus;
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

const PCM_WORKLET_URL = new URL("../worklets/pcm-collector.worklet.ts", import.meta.url);

const createStreamingDecoder = (module: GgwaveModule, sampleRate: number) => {
  const params = module.getDefaultParameters();
  params.payloadLength = 36;
  params.sampleRateInp = sampleRate;
  params.sampleRateOut = sampleRate;
  params.sampleRate = sampleRate;
  params.sampleFormatInp = module.SampleFormat.GGWAVE_SAMPLE_FORMAT_I16;
  params.sampleFormatOut = module.SampleFormat.GGWAVE_SAMPLE_FORMAT_I16;
  params.operatingMode = module.GGWAVE_OPERATING_MODE_RX;

  const instance = module.init(params);
  let closed = false;
  const blockSize = Math.max(128, params.samplesPerFrame ?? 2048);

  const feed = (view: Uint8Array): Uint8Array | null => {
    const decoded = module.decode(instance, view);
    const result = new Uint8Array(decoded);
    return result.length > 0 ? new Uint8Array(result) : null;
  };

  const close = () => {
    if (!closed) {
      module.free(instance);
      closed = true;
    }
  };

  return { feed, close, blockSize };
};

export const useSoundDecoder = (): UseSoundDecoderResult => {
  const [module, setModule] = useState<GgwaveModule | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<ListenStatus>('idle');
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    let cancelled = false;
    ggwaveFactory()
      .then((ggwave) => {
        if (cancelled) return;
        ggwave.disableLog?.();
        setModule(ggwave);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const release = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setStatus('idle');
  }, []);

  const listen = useCallback(
    async ({ durationMs = 6000, onLevel }: ListenOptions): Promise<Uint8Array | null> => {
      if (!module) {
        throw new Error('Движок GGWave еще не загружен');
      }

      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Микрофон недоступен в этом браузере');
      }

      const listenTimerLabel = 'ggwave/listen';
      const decodeTimerLabel = 'ggwave/decode';
      console.time(listenTimerLabel);

      let decodeTimerActive = false;
      const controller = new AbortController();
      abortRef.current = controller;
      let selfAbort = false;
      let abortedExternally = false;
      controller.signal.addEventListener('abort', () => {
        if (!selfAbort) {
          abortedExternally = true;
        }
      });

      setStatus('listening');

      const waitForDuration = (ms: number, signal: AbortSignal) =>
        new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            signal.removeEventListener('abort', onAbort);
            resolve();
          }, ms);
          const onAbort = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', onAbort);
            resolve();
          };
          signal.addEventListener('abort', onAbort, { once: true });
        });

      let audioContext: AudioContext | null = null;
      let stream: MediaStream | null = null;
      let source: MediaStreamAudioSourceNode | null = null;
      let silenceGain: GainNode | null = null;
      let workletNode: AudioWorkletNode | null = null;
      let ringBuffer: SharedPcmRingBuffer | null = null;
      let decoder: ReturnType<typeof createStreamingDecoder> | null = null;
      let finalResult: Uint8Array | null = null;
      let finalError: unknown = null;

      const abortSafely = () => {
        if (!controller.signal.aborted) {
          selfAbort = true;
          controller.abort();
          selfAbort = false;
        }
      };

      try {
        audioContext = new AudioContext();
        await audioContext.resume();
        await audioContext.audioWorklet.addModule(PCM_WORKLET_URL);

        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
            channelCount: 1,
          },
        });

        source = audioContext.createMediaStreamSource(stream);
        silenceGain = audioContext.createGain();
        silenceGain.gain.value = 0;

        decoder = createStreamingDecoder(module, audioContext.sampleRate);
        const bufferLength = Math.ceil((durationMs / 1000) * audioContext.sampleRate) + decoder.blockSize * 4;
        const state = createSharedRingBuffer(bufferLength);
        ringBuffer = new SharedPcmRingBuffer(state, decoder.blockSize);

        workletNode = new AudioWorkletNode(audioContext, 'pcm-collector', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [1],
          processorOptions: state,
        });

        source.connect(workletNode);
        workletNode.connect(silenceGain);
        silenceGain.connect(audioContext.destination);

        console.time(decodeTimerLabel);
        decodeTimerActive = true;

        finalResult = await new Promise<Uint8Array | null>((resolve, reject) => {
          let settled = false;

          const settleSuccess = (value: Uint8Array | null) => {
            if (settled) return;
            settled = true;
            resolve(value);
          };

          const settleFailure = (reason: unknown) => {
            if (settled) return;
            settled = true;
            reject(reason);
          };

          const pump = () => {
            const activeRing = ringBuffer;
            const activeDecoder = decoder;
            if (!activeRing || !activeDecoder) {
              return;
            }
            activeRing.consume(activeDecoder.blockSize, (view) => {
              const decoded = activeDecoder.feed(view);
              if (decoded && decoded.length > 0) {
                finalResult = new Uint8Array(decoded);
                abortSafely();
                settleSuccess(finalResult);
                return false;
              }
              return true;
            });
          };

          if (workletNode) {
            workletNode.port.onmessage = (event) => {
              const data = event.data as { type?: string; rms?: number; frames?: number } | undefined;
              if (data?.type === 'chunk') {
                if (typeof data.rms === 'number' && onLevel) {
                  onLevel(clamp(data.rms * 4, 0, 1));
                }
                pump();
              } else if (data?.type === 'overflow') {
                console.warn(`PCM ring buffer overflow: dropped ${data.frames ?? 0} frames`);
              }
            };
          }

          controller.signal.addEventListener(
            'abort',
            () => {
              pump();
              settleSuccess(finalResult);
            },
            { once: true },
          );

          waitForDuration(durationMs, controller.signal).then(
            () => {
              if (!controller.signal.aborted) {
                setStatus('decoding');
              }
              pump();
              abortSafely();
            },
            (err) => {
              settleFailure(err);
            },
          );
        });
      } catch (err) {
        finalError = err;
      } finally {
        try {
          workletNode?.disconnect();
          silenceGain?.disconnect();
          source?.disconnect();
        } catch (err) {
          console.warn('Failed to disconnect audio graph', err);
        }
        stream?.getTracks().forEach((track) => track.stop());
        if (audioContext) {
          await audioContext.close();
        }
        decoder?.close();
        abortRef.current = null;
        if (decodeTimerActive) {
          console.timeEnd(decodeTimerLabel);
        }
        console.timeEnd(listenTimerLabel);
      }

      if (finalError) {
        setStatus('error');
        throw finalError;
      }

      if (finalResult) {
        setStatus('idle');
        return finalResult;
      }

      if (abortedExternally) {
        setStatus('idle');
        return null;
      }

      setStatus('error');
      return null;
    },
    [module],
  );

  return {
    ready: Boolean(module) && !error,
    error,
    listen,
    release,
    status,
  };
};

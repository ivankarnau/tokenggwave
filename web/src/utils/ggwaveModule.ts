import { useEffect, useState } from 'react';
import type { GgwaveModule } from 'ggwave';

type ModuleState = {
  module: GgwaveModule | null;
  error: string | null;
};

type GGWaveFactory = (() => Promise<GgwaveModule>) | GgwaveModule;

type GGWaveGlobal = Window & typeof globalThis & {
  Module?: Record<string, unknown> | GGWaveFactory;
  libggwave?: GGWaveFactory;
  ggwave?: GGWaveFactory;
  GGWave?: GGWaveFactory;
};

const moduleFromCandidate = async (candidate: GGWaveFactory): Promise<GgwaveModule> =>
  (typeof candidate === 'function' ? candidate() : candidate);

const ensureGlobalModuleSlot = (global: GGWaveGlobal) => {
  if (typeof global.Module !== 'object' || global.Module === null) {
    global.Module = {};
  }
};

let modulePromise: Promise<GgwaveModule> | null = null;

const loadScript = async () => {
  const src = '/ggwave/libggwave.js';
  await new Promise<void>((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) {
      resolve();
      return;
    }

    const global = window as GGWaveGlobal;
    ensureGlobalModuleSlot(global);

    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Failed to load ' + src));
    document.head.appendChild(script);
  });
};

const resolveModule = async (): Promise<GgwaveModule> => {
  await loadScript();
  const global = window as GGWaveGlobal;
  const candidate =
    global.GGWave ??
    global.libggwave ??
    global.ggwave ??
    (typeof global.Module === 'function' ? global.Module : undefined);

  if (candidate) {
    const module = await moduleFromCandidate(candidate);
    module.disableLog?.();
    return module;
  }

  if (global.Module && typeof global.Module === 'object') {
    const module = global.Module as GgwaveModule;
    module.disableLog?.();
    return module;
  }

  throw new Error('GGWave script loaded, but module is unavailable');
};

export const loadGgwaveModule = (): Promise<GgwaveModule> => {
  if (!modulePromise) {
    modulePromise = resolveModule();
  }
  return modulePromise;
};

export const useGgwaveModule = (): ModuleState => {
  const [state, setState] = useState<ModuleState>({ module: null, error: null });

  useEffect(() => {
    let cancelled = false;
    loadGgwaveModule()
      .then((module) => {
        if (!cancelled) setState({ module, error: null });
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setState({ module: null, error: err instanceof Error ? err.message : String(err) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return state;
};

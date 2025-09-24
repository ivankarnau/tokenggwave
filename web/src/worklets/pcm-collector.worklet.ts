const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

interface ProcessorOptions {
  sharedBuffer: SharedArrayBuffer;
  stateBuffer: SharedArrayBuffer;
}

interface WorkletInit {
  processorOptions?: ProcessorOptions;
}

declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: WorkletInit);
  abstract process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>,
  ): boolean;
}

declare function registerProcessor(
  name: string,
  processorCtor: new (options?: WorkletInit) => AudioWorkletProcessor,
): void;

class PcmCollectorProcessor extends AudioWorkletProcessor {
  private readonly samples: Int16Array;

  private readonly state: Int32Array;

  private readonly capacity: number;

  private writeIndex = 0;

  constructor(options: WorkletInit = {}) {
    super(options);
    const { processorOptions } = options;
    if (!processorOptions?.sharedBuffer || !processorOptions?.stateBuffer) {
      throw new Error('Shared buffers are required for PCM collector');
    }
    this.samples = new Int16Array(processorOptions.sharedBuffer);
    this.state = new Int32Array(processorOptions.stateBuffer);
    this.capacity = this.samples.length;
  }

  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    _parameters: Record<string, Float32Array>,
  ): boolean {
    const inputChannel = inputs[0]?.[0];
    const outputChannel = outputs[0]?.[0];
    if (outputChannel) {
      outputChannel.fill(0);
    }
    if (!inputChannel) {
      return true;
    }

    let readIndex = Atomics.load(this.state, 1);
    let writeIndex = this.writeIndex;
    const frames = inputChannel.length;
    const span = writeIndex - readIndex;
    const available = this.capacity - Math.min(this.capacity, span);

    if (frames > available) {
      const drop = frames - available;
      readIndex += drop;
      Atomics.store(this.state, 1, readIndex);
      this.port.postMessage({ type: 'overflow', frames: drop });
    }

    let sumSquares = 0;
    for (let i = 0; i < frames; i += 1) {
      const value = clamp(inputChannel[i], -1, 1);
      const sample = value < 0 ? Math.round(value * 0x8000) : Math.round(value * 0x7fff);
      this.samples[writeIndex % this.capacity] = sample;
      sumSquares += value * value;
      writeIndex += 1;
    }

    this.writeIndex = writeIndex;
    Atomics.store(this.state, 0, writeIndex);

    const rms = Math.sqrt(sumSquares / frames) || 0;
    this.port.postMessage({ type: 'chunk', frames, rms });

    return true;
  }
}

registerProcessor('pcm-collector', PcmCollectorProcessor);

export {};

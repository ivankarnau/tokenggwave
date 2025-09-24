const BYTES_PER_SAMPLE = Int16Array.BYTES_PER_ELEMENT;

export interface RingBufferState {
  readonly sharedBuffer: SharedArrayBuffer;
  readonly stateBuffer: SharedArrayBuffer;
}

/**
 * Utility for consuming PCM samples written into a shared ring buffer.
 * The writer (audio worklet) advances the write index stored in {@link stateBuffer}.
 * The reader (main thread) advances the read index.
 */
export class SharedPcmRingBuffer {
  private readonly samples: Int16Array;
  private readonly bytes: Uint8Array;
  private readonly state: Int32Array;
  private scratch: Int16Array;
  private readonly capacity: number;

  constructor({ sharedBuffer, stateBuffer }: RingBufferState, scratchSize: number) {
    this.samples = new Int16Array(sharedBuffer);
    this.bytes = new Uint8Array(sharedBuffer);
    this.state = new Int32Array(stateBuffer);
    this.capacity = this.samples.length;
    this.scratch = new Int16Array(Math.max(0, scratchSize));
  }

  get readable(): number {
    const writeIndex = Atomics.load(this.state, 0);
    const readIndex = Atomics.load(this.state, 1);
    return Math.max(0, writeIndex - readIndex);
  }

  /**
   * Consumes available samples in {@link blockSize} sized blocks and invokes the {@link handler}
   * with a view that can be passed directly to GGWave. Returns true when at least one block was
   * processed.
   */
  consume(blockSize: number, handler: (view: Uint8Array) => boolean | void): boolean {
    if (blockSize <= 0) {
      return false;
    }

    let processed = false;
    let readIndex = Atomics.load(this.state, 1);

    while (true) {
      const writeIndex = Atomics.load(this.state, 0);
      if (writeIndex - readIndex < blockSize) {
        break;
      }

      const start = readIndex % this.capacity;
      const end = start + blockSize;
      let view: Uint8Array;

      if (end <= this.capacity) {
        view = new Uint8Array(
          this.bytes.buffer,
          this.bytes.byteOffset + start * BYTES_PER_SAMPLE,
          blockSize * BYTES_PER_SAMPLE,
        );
      } else {
        if (this.scratch.length < blockSize) {
          this.scratch = new Int16Array(blockSize);
        }
        const firstPart = this.capacity - start;
        this.scratch.set(this.samples.subarray(start, this.capacity), 0);
        this.scratch.set(this.samples.subarray(0, blockSize - firstPart), firstPart);
        view = new Uint8Array(
          this.scratch.buffer,
          this.scratch.byteOffset,
          blockSize * BYTES_PER_SAMPLE,
        );
      }

      processed = true;
      const shouldContinue = handler(view);
      readIndex += blockSize;
      Atomics.store(this.state, 1, readIndex);

      if (shouldContinue === false) {
        break;
      }
    }

    return processed;
  }

  reset(): void {
    Atomics.store(this.state, 0, 0);
    Atomics.store(this.state, 1, 0);
  }
}

export const createSharedRingBuffer = (length: number): RingBufferState => {
  const sharedBuffer = new SharedArrayBuffer(length * BYTES_PER_SAMPLE);
  const stateBuffer = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT * 2);
  const state = new Int32Array(stateBuffer);
  state[0] = 0;
  state[1] = 0;
  return { sharedBuffer, stateBuffer };
};

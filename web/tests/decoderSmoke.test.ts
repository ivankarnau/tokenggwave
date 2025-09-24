import { describe, expect, it } from "vitest";
import { createSharedRingBuffer, SharedPcmRingBuffer } from "../src/audio/SharedPcmRingBuffer";

const toInt16 = (view: Uint8Array) =>
  Array.from(new Int16Array(view.buffer, view.byteOffset, view.byteLength / Int16Array.BYTES_PER_ELEMENT));

describe("SharedPcmRingBuffer", () => {
  it("returns contiguous chunks without additional copies", () => {
    const state = createSharedRingBuffer(16);
    const ring = new SharedPcmRingBuffer(state, 8);
    const stateView = new Int32Array(state.stateBuffer);
    const samples = new Int16Array(state.sharedBuffer);

    for (let i = 0; i < 8; i += 1) {
      samples[i] = i + 1;
    }
    Atomics.store(stateView, 0, 8);

    const buffers: ArrayBuffer[] = [];
    const payloads: number[][] = [];
    const processed = ring.consume(4, (view) => {
      buffers.push(view.buffer);
      payloads.push(toInt16(view));
      return true;
    });

    expect(processed).toBe(true);
    expect(buffers).toHaveLength(2);
    expect(buffers.every((buf) => buf === samples.buffer)).toBe(true);
    expect(payloads).toEqual([
      [1, 2, 3, 4],
      [5, 6, 7, 8],
    ]);
    expect(Atomics.load(stateView, 1)).toBe(8);
  });

  it("reuses the scratch buffer when wrapping around", () => {
    const state = createSharedRingBuffer(8);
    const ring = new SharedPcmRingBuffer(state, 4);
    const stateView = new Int32Array(state.stateBuffer);
    const samples = new Int16Array(state.sharedBuffer);

    const ensureWrap = (base: number) => {
      samples.set([base + 1, base + 2], 6);
      samples.set([base + 3, base + 4], 0);
      Atomics.store(stateView, 0, Atomics.load(stateView, 1) + 4);
    };

    Atomics.store(stateView, 1, 6);
    ensureWrap(60);

    let scratch: ArrayBuffer | null = null;
    let iterations = 0;
    ring.consume(4, (view) => {
      iterations += 1;
      const chunk = toInt16(view);
      expect(chunk).toEqual([61, 62, 63, 64]);
      if (scratch) {
        expect(view.buffer).toBe(scratch);
      } else {
        expect(view.buffer).not.toBe(samples.buffer);
        scratch = view.buffer;
      }
      return true;
    });

    expect(iterations).toBe(1);
    expect(Atomics.load(stateView, 1)).toBe(10);

    Atomics.store(stateView, 1, 14);
    ensureWrap(70);

    ring.consume(4, (view) => {
      const chunk = toInt16(view);
      expect(chunk).toEqual([71, 72, 73, 74]);
      expect(view.buffer).toBe(scratch);
      return true;
    });
  });
});

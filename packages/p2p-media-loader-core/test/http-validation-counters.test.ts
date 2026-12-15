import { afterEach, describe, expect, it, vi } from "vitest";
import debug from "debug";
import { diagnostics as compiledLedger } from "../src/diagnostics.js";
import { HttpRequestExecutor } from "../src/http-loader.js";
import { Request as SegmentRequest } from "../src/requests/request.js";
import { BandwidthCalculator } from "../src/bandwidth-calculator.js";
import { EventTarget } from "../src/utils/event-target.js";
import { Core } from "../src/core.js";
import type { CoreEventMap, StreamConfig } from "../src/types.js";
import type {
  SegmentWithStream,
  StreamWithSegments,
} from "../src/internal-types.js";

if (!compiledLedger) throw new Error("diagnostics are compiled out");
const ledger = compiledLedger;
// The ledger decides once, at its first record: on, for the whole file.
debug.enable("p2pml:diagnostics");
ledger.snapshot();
debug.disable();

const counter = (name: string) => ledger.snapshot()?.counters[name] ?? 0;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const segment = {
  runtimeId: "seg-0",
  externalId: 0,
  url: "https://cdn.example/v/720p/0.ts",
  startTime: 0,
  endTime: 4,
  stream: {
    runtimeId: "https://cdn.example/v/720p/index.m3u8",
    type: "main",
    swarmId: "https://cdn.example/v/master.m3u8",
    segments: new Map(),
  } as unknown as StreamWithSegments,
} as SegmentWithStream;

/** An HTTP download of 100 bytes, or one completed from 100 held bytes. */
async function download(
  validateHTTPSegment: StreamConfig["validateHTTPSegment"],
  fromHeldBytes = false,
) {
  const eventTarget = new EventTarget<CoreEventMap>();
  const request = new SegmentRequest(
    segment,
    () => undefined,
    { all: new BandwidthCalculator(), http: new BandwidthCalculator() },
    eventTarget,
    "infohash",
  );
  if (fromHeldBytes) {
    const controls = request.start(
      { downloadSource: "http" },
      { onAbort: () => undefined },
    );
    request.setTotalBytes(100);
    controls.addLoadedChunk(new Uint8Array(100));
    request.cancel();
  }
  vi.stubGlobal("window", {
    ...globalThis,
    fetch: () =>
      Promise.resolve(
        new Response(new Uint8Array(100), {
          headers: { "Content-Length": "100" },
        }),
      ),
  });
  new HttpRequestExecutor(
    request,
    { ...Core.DEFAULT_STREAM_CONFIG, validateHTTPSegment } as StreamConfig,
    eventTarget,
    "high",
  ).execute();
  for (let i = 0; i < 5 && request.status === "loading"; i++) await settle();
  return request;
}

describe("validateHTTPSegment counters", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("counts each HTTP segment that fails the check, downloaded or held", async () => {
    const before = counter("HttpSegment:validation-failed");
    await download(() => Promise.resolve(false));
    await download(() => Promise.resolve(false), true);
    expect(counter("HttpSegment:validation-failed")).toBe(before + 2);
    expect(ledger.snapshot()?.anomalies).toEqual([]);
  });

  it("counts nothing for a segment that passes", async () => {
    const before = counter("HttpSegment:validation-failed");
    const request = await download(() => Promise.resolve(true));
    expect(request.status).toBe("succeed");
    expect(counter("HttpSegment:validation-failed")).toBe(before);
  });
});

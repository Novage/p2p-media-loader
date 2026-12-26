import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { debug, type Core } from "p2p-media-loader-core";
import type { ThroughputDictValue } from "dashjs";
import { diagnostics as compiledLedger } from "../src/diagnostics.js";
import { createXhrLoaderExtension } from "../src/loader.js";

// What dash.js makes of a segment the core serves, asked of dash.js itself:
// its own `HTTPLoader` drives the extension, and its own `ThroughputModel`
// takes the sample. The adapter writes a field dash.js documents nowhere, so
// a release that renames or reads it elsewhere has to fail here. If this fails
// after a dash.js update, see specs/player-adapters.md, "dash.js", for what to
// use instead.

if (!compiledLedger) throw new Error("diagnostics are compiled out");
const ledger = compiledLedger;
// The ledger decides once, at its first record: on, for the whole file.
debug.enable("p2pml:diagnostics");
ledger.snapshot();
debug.disable();

const counter = (name: string) => ledger.snapshot()?.counters[name] ?? 0;

const URL = "https://cdn.example/dash/video/720p/5.m4s";
const BYTES = 1_000_000;

type Create<Config, Instance> = (context: object) => {
  create(config: Config): Instance;
};
type GetInstance<Config extends unknown[], Instance> = (context: object) => {
  getInstance(...config: Config): Instance;
};
/** The parts of dash.js its typings leave out. */
type FactoryMaker = {
  extend(
    name: "XHRLoader",
    extension: ReturnType<typeof createXhrLoaderExtension>,
    override: boolean,
    context: object,
  ): void;
  getSingletonFactoryByName(name: "Settings"): GetInstance<[], object>;
  getSingletonFactoryByName(
    name: "DashMetrics",
  ): GetInstance<
    [{ settings: object }],
    { getHttpRequests(mediaType: string): unknown[] }
  >;
  getClassFactoryByName(name: "HTTPLoader"): Create<
    {
      dashMetrics: object;
      errHandler: object;
      errors: object;
      mediaPlayerModel: { getRetryAttemptsForType(): number };
    },
    { load(config: { request: object; complete: () => void }): void }
  >;
  getClassFactoryByName(name: "ThroughputModel"): Create<
    { settings: object },
    {
      addEntry(mediaType: string, request: unknown): void;
      getThroughputDict(mediaType: string): ThroughputDictValue[];
    }
  >;
};

let factoryMaker: FactoryMaker;

beforeAll(async () => {
  // As much of a browser as dash.js needs to be loaded.
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("document", {});
  vi.stubGlobal("getComputedStyle", () => ({}));
  const dashjs = (await import("dashjs")) as unknown as {
    default: { FactoryMaker: FactoryMaker };
  };
  factoryMaker = dashjs.default.FactoryMaker;
});

afterEach(() => vi.restoreAllMocks());

/**
 * Has dash.js request one video segment that the core serves at once, as from
 * storage, and returns the throughput samples dash.js took from it, in kbit/s.
 */
async function samplesOf(bandwidth: number) {
  const core = {
    isSegmentIndex: () => false,
    isSegmentLoadable: () => true,
    loadSegment: () =>
      Promise.resolve({ data: new ArrayBuffer(BYTES), bandwidth }),
  } as unknown as Core;

  // dash.js keeps its singletons and its extensions per context.
  const context = {};
  factoryMaker.extend(
    "XHRLoader",
    createXhrLoaderExtension(() => ({ core })),
    true,
    context,
  );
  const settings = factoryMaker
    .getSingletonFactoryByName("Settings")(context)
    .getInstance();
  const dashMetrics = factoryMaker
    .getSingletonFactoryByName("DashMetrics")(context)
    .getInstance({ settings });
  const loader = factoryMaker
    .getClassFactoryByName("HTTPLoader")(context)
    .create({
      dashMetrics,
      errHandler: {},
      errors: {},
      mediaPlayerModel: { getRetryAttemptsForType: () => 0 },
    });
  await new Promise<void>((complete) => {
    loader.load({
      request: {
        type: "MediaSegment",
        mediaType: "video",
        url: URL,
        startTime: 0,
      },
      complete,
    });
  });

  const requests = dashMetrics.getHttpRequests("video");
  expect(requests).toHaveLength(1);
  const model = factoryMaker
    .getClassFactoryByName("ThroughputModel")(context)
    .create({ settings });
  model.addEntry("video", requests[0]);
  return model.getThroughputDict("video").map((sample) => sample.value);
}

describe("dash.js's throughput for a segment the core serves", () => {
  it("is the core's bandwidth, however fast the segment came", async () => {
    expect(await samplesOf(8_000_000)).toEqual([8000]);
  });

  it("is the core's bandwidth where the browser timed a download of the same URL", async () => {
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([
      {
        name: URL,
        responseStart: 100,
        responseEnd: 3100,
        transferSize: BYTES,
        decodedBodySize: BYTES,
      } as unknown as PerformanceEntry,
    ]);
    expect(await samplesOf(8_000_000)).toEqual([8000]);
  });

  it("is not sampled where the core has measured nothing", async () => {
    expect(await samplesOf(0)).toEqual([]);
  });

  it("is counted by whether the core had a bandwidth to report", async () => {
    const reported = counter("DashjsThroughput:reported");
    const unmeasured = counter("DashjsThroughput:unmeasured");
    await samplesOf(8_000_000);
    await samplesOf(8_000_000);
    await samplesOf(0);
    expect(counter("DashjsThroughput:reported")).toBe(reported + 2);
    expect(counter("DashjsThroughput:unmeasured")).toBe(unmeasured + 1);
  });
});

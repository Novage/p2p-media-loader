import { describe, expect, it, vi } from "vitest";
import { CoreRequestError, type Core } from "p2p-media-loader-core";
import { createXhrLoaderExtension, RequestRouter } from "../src/loader.js";
import type {
  CommonMediaRequestLike,
  CommonMediaResponseLike,
  FactoryMakerThis,
  ProgressEventLike,
} from "../src/types.js";

const MPD_URL = "https://cdn.example/dash/manifest.mpd";
const SEGMENT_URL = "https://cdn.example/dash/video/720p/5.m4s";
const INIT_URL = "https://cdn.example/dash/video/720p/init.mp4";

/** Builds the request/response pair dash.js's HTTPLoader hands a loader. */
function makeRequest(
  type: string,
  url: string,
  headers: Record<string, string> = {},
) {
  const events = {
    progress: [] as ProgressEventLike[],
    loadend: 0,
    abort: 0,
  };
  const request: CommonMediaRequestLike = {
    url,
    method: "GET",
    headers,
    customData: {
      // A media segment has a presentation time; an index probe has none.
      request: { type, url, startTime: type === "MediaSegment" ? 0 : NaN },
      onloadend: () => void events.loadend++,
      onprogress: (event) => void events.progress.push(event),
      onabort: () => void events.abort++,
    },
  };
  const response: CommonMediaResponseLike = { status: 0 };
  return { request, response, events };
}

/** What the core reads from a segment index: the presentation it completes. */
const processedIndex = {
  streams: [
    {
      key: "v",
      type: "main" as const,
      isLive: true,
      start: 0,
      end: 56,
      segmentCount: 7,
    },
  ],
};

function setup(options: { loadable?: boolean; index?: boolean } = {}) {
  const segmentData = new Uint8Array(1_048_576).buffer;
  const core = {
    processManifest: vi.fn(() => ({ streams: [] })),
    processSegmentIndex: vi.fn(() =>
      options.index ? processedIndex : undefined,
    ),
    isSegmentIndex: vi.fn(() => options.index ?? false),
    isSegmentLoadable: vi.fn(() => options.loadable ?? false),
    loadSegment: vi.fn(() =>
      Promise.resolve({ data: segmentData, bandwidth: 8_000_000 }),
    ),
    abortSegmentLoading: vi.fn(),
  };
  /** dash.js's own XHRLoader: completes with whatever the test staged. */
  const parentResult: { status: number; data?: unknown; url?: string } = {
    status: 200,
  };
  const parent = {
    load: vi.fn(
      (request: CommonMediaRequestLike, response: CommonMediaResponseLike) => {
        response.status = parentResult.status;
        response.data = parentResult.data;
        response.url = parentResult.url;
        request.customData?.onloadend?.();
        return true;
      },
    ),
    abort: vi.fn(),
  };
  const onManifestProcessed = vi.fn();
  /** What the loader did, in order: report the buffer, request a segment. */
  const order: string[] = [];
  core.loadSegment.mockImplementation(() => {
    order.push("request");
    return Promise.resolve({ data: segmentData, bandwidth: 8_000_000 });
  });
  const binding = {
    core: core as unknown as Core,
    onManifestProcessed,
    reportPlayback: () => order.push("report"),
  };
  // The engine bound to the player, looked up per request: undefined stands
  // for an engine that has let the player go.
  let bound: typeof binding | undefined = binding;
  const unbind = () => (bound = undefined);
  const extension = createXhrLoaderExtension(() => bound);
  const loader = extension.call({
    context: {},
    factory: undefined,
    parent,
  } as FactoryMakerThis);
  return {
    loader,
    core,
    parent,
    parentResult,
    segmentData,
    onManifestProcessed,
    unbind,
    order,
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("dash.js XHRLoader extension", () => {
  it("lets dash.js load the MPD and hands the bytes to the core first, under both URLs", () => {
    const { loader, core, parent, parentResult, onManifestProcessed } = setup();
    parentResult.data = "<MPD/>";
    parentResult.url = "https://cdn.example/dash/redirected.mpd";
    const { request, response, events } = makeRequest("MPD", MPD_URL);

    loader.load(request, response);

    expect(parent.load).toHaveBeenCalledTimes(1);
    expect(core.processManifest).toHaveBeenCalledWith({
      url: "https://cdn.example/dash/redirected.mpd",
      requestedUrl: MPD_URL,
      data: "<MPD/>",
    });
    expect(onManifestProcessed).toHaveBeenCalledWith({ streams: [] });
    // dash.js's own completion still runs, after the core saw the bytes.
    expect(events.loadend).toBe(1);
  });

  it("takes PatchLocation out of the MPD dash.js goes on to parse", () => {
    const { loader, core, parentResult } = setup();
    // Following it, dash.js would refresh by patch, which the core cannot
    // read, and the registry would freeze at this window.
    parentResult.data = `<MPD><PatchLocation ttl="60">patch.mpp</PatchLocation><Period/></MPD>`;
    const { request, response } = makeRequest("MPD", MPD_URL);

    loader.load(request, response);

    expect(response.data).toBe("<MPD><Period/></MPD>");
    expect(core.processManifest).toHaveBeenCalledWith(
      expect.objectContaining({ data: "<MPD><Period/></MPD>" }),
    );
  });

  it("leaves an MPD without one exactly as dash.js received it", () => {
    const { loader, parentResult } = setup();
    parentResult.data = "<MPD><Period/></MPD>";
    const { request, response } = makeRequest("MPD", MPD_URL);
    loader.load(request, response);
    expect(response.data).toBe("<MPD><Period/></MPD>");
  });

  it("does not hand a failed MPD response to the core", () => {
    const { loader, core, parentResult } = setup();
    parentResult.status = 404;
    const { request, response } = makeRequest("MPD", MPD_URL);
    loader.load(request, response);
    expect(core.processManifest).not.toHaveBeenCalled();
  });

  it("lets dash.js fetch a stream's external index and hands the bytes to the core", () => {
    const { loader, core, parent, parentResult } = setup({ index: true });
    parentResult.data = new Uint8Array([1, 2, 3]).buffer;
    const { request, response } = makeRequest("IndexSegment", SEGMENT_URL, {
      Range: "bytes=786-1009",
    });

    loader.load(request, response);

    expect(core.isSegmentIndex).toHaveBeenCalledWith(SEGMENT_URL, {
      start: 786,
      end: 1009,
    });
    expect(parent.load).toHaveBeenCalledTimes(1);
    expect(core.processSegmentIndex).toHaveBeenCalledWith({
      url: SEGMENT_URL,
      byteRange: { start: 786, end: 1009 },
      data: parentResult.data,
    });
    expect(core.loadSegment).not.toHaveBeenCalled();
  });

  it("hands what the core read from an index on, as it does for a manifest", () => {
    // A SegmentBase presentation is sized by its index, not by its MPD, so
    // the index is the first thing that can place a live player of one.
    const { loader, onManifestProcessed, parentResult } = setup({
      index: true,
    });
    parentResult.data = new Uint8Array([1, 2, 3]).buffer;
    const { request, response } = makeRequest("IndexSegment", SEGMENT_URL);

    loader.load(request, response);

    expect(onManifestProcessed).toHaveBeenCalledWith(processedIndex);
  });

  it("reports the player's buffer just before it asks the core for a segment", () => {
    // dash.js asks right after it appends a segment; no media element event
    // has told the core of that append.
    const { loader, order } = setup({ loadable: true });
    const { request, response } = makeRequest("MediaSegment", SEGMENT_URL, {
      Range: "bytes=0-699",
    });
    loader.load(request, response);

    expect(order).toEqual(["report", "request"]);
  });

  it("reports nothing for a segment it leaves to dash.js", () => {
    const { loader, order } = setup({ loadable: false });
    const { request, response } = makeRequest("MediaSegment", SEGMENT_URL, {
      Range: "bytes=0-699",
    });
    loader.load(request, response);

    expect(order).toEqual([]);
  });

  it("serves a known media segment through the core with a download-time trace dash.js can measure", async () => {
    const { loader, core, parent, segmentData } = setup({ loadable: true });
    const { request, response, events } = makeRequest(
      "MediaSegment",
      SEGMENT_URL,
      { Range: "bytes=0-699" },
    );

    expect(loader.load(request, response)).toBe(true);
    await flush();

    expect(parent.load).not.toHaveBeenCalled();
    expect(core.loadSegment).toHaveBeenCalledWith(SEGMENT_URL, {
      byteRange: { start: 0, end: 699 },
    });
    expect(response).toMatchObject({
      url: SEGMENT_URL,
      status: 200,
      statusText: "OK",
      headers: {},
    });
    expect(response.data).toBe(segmentData);
    // dash.js drops the first trace as latency and sums the rest; 1 MiB at
    // 8 Mbit/s is 1.048576 s.
    expect(events.progress).toEqual([
      { lengthComputable: true, loaded: 0, total: 1_048_576, time: 1 },
      {
        lengthComputable: true,
        loaded: 1_048_576,
        total: 1_048_576,
        time: 1049,
      },
    ]);
    expect(events.loadend).toBe(1);
  });

  it("reports a cache hit, which dash.js does not measure, where the core has no bandwidth", async () => {
    const { loader, core, segmentData } = setup({ loadable: true });
    core.loadSegment.mockResolvedValue({ data: segmentData, bandwidth: 0 });
    const { request, response } = makeRequest("MediaSegment", SEGMENT_URL);

    loader.load(request, response);
    await flush();

    expect(request.customData?.request?.resourceTimingValues).toMatchObject({
      transferSize: 0,
      decodedBodySize: segmentData.byteLength,
    });
  });

  it("leaves the timing of what the core did not deliver to dash.js", async () => {
    const failing = setup({ loadable: true });
    failing.core.loadSegment.mockRejectedValue(new Error("no source"));
    const failed = makeRequest("MediaSegment", SEGMENT_URL);
    failing.loader.load(failed.request, failed.response);

    const aborting = setup({ loadable: true });
    const aborted = makeRequest("MediaSegment", SEGMENT_URL);
    aborting.loader.load(aborted.request, aborted.response);
    aborting.loader.abort(aborted.request);

    const passed = makeRequest("MediaSegment", SEGMENT_URL);
    setup({ loadable: false }).loader.load(passed.request, passed.response);
    const manifest = makeRequest("MPD", MPD_URL);
    setup().loader.load(manifest.request, manifest.response);
    await flush();

    for (const { request } of [failed, aborted, passed, manifest]) {
      expect(request.customData?.request).not.toHaveProperty(
        "resourceTimingValues",
      );
    }
    expect(failed.events.loadend).toBe(1);
    expect(aborted.events.abort).toBe(1);
  });

  it("keeps a delivered segment delivered, and ended, when a progress listener throws", async () => {
    // `onprogress` runs dash.js's LOADING_PROGRESS listeners synchronously —
    // its own ABR abandonment handler among them — and its event bus catches
    // nothing. A throw there must neither turn the segment dash.js already
    // holds into a core failure, nor skip `onloadend`: that is what takes the
    // request off dash.js's list, and a request never ended stalls its media
    // type for good, with no watchdog to time it out.
    const { loader, core, segmentData } = setup({ loadable: true });
    const { request, response, events } = makeRequest(
      "MediaSegment",
      SEGMENT_URL,
      { Range: "bytes=0-699" },
    );
    request.customData!.onprogress = () => {
      throw new Error("an integrator's fragmentLoadingProgress listener");
    };

    loader.load(request, response);
    await flush();

    expect(response.status).toBe(200);
    expect(response.data).toBe(segmentData);
    expect(events.loadend).toBe(1);
    expect(core.abortSegmentLoading).not.toHaveBeenCalled();
  });

  it("lets go of a served request once it has settled", async () => {
    // The abort closure holds the scope the response lives in. dash.js keeps
    // one XHRLoader per media type for the life of the player, so a router
    // that kept the last one would keep the last segment's bytes with it.
    const { core, parent } = setup({ loadable: true });
    const router = new RequestRouter(
      () => ({ core: core as unknown as Core, onManifestProcessed: vi.fn() }),
      parent,
    );
    const held = router as unknown as { current?: unknown };
    const { request, response } = makeRequest("MediaSegment", SEGMENT_URL, {
      Range: "bytes=0-699",
    });

    router.load(request, response);
    expect(held.current).toBeDefined();
    await flush();

    expect(held.current).toBeUndefined();
  });

  it("passes a SegmentBase index probe through without a registry lookup", () => {
    // dash.js finds an index it was given no range for by probing the file
    // with media-typed range requests that carry no start time. Not a
    // segment, so not a registry miss either.
    const { loader, core, parent } = setup({ loadable: true });
    const { request, response } = makeRequest("MediaSegment", SEGMENT_URL, {
      Range: "bytes=0-1500",
    });
    request.customData!.request!.startTime = NaN;

    loader.load(request, response);

    expect(core.isSegmentLoadable).not.toHaveBeenCalled();
    expect(parent.load).toHaveBeenCalledTimes(1);
  });

  it("aborts the named request where it lives: the core's at the core, dash.js's at dash.js", async () => {
    // dash.js's own XHRLoader ignores the name and aborts the XHR it made
    // last — for a core-served request, some other request's.
    const { loader, core, parent } = setup({ loadable: true });
    core.loadSegment.mockImplementationOnce(() => new Promise(() => undefined));
    const served = makeRequest("MediaSegment", SEGMENT_URL);
    loader.load(served.request, served.response);
    const other = makeRequest("InitializationSegment", INIT_URL);

    loader.abort(served.request);
    expect(core.abortSegmentLoading).toHaveBeenCalledTimes(1);
    expect(parent.abort).not.toHaveBeenCalled();

    loader.abort(other.request);
    expect(parent.abort).toHaveBeenCalledTimes(1);
    expect(core.abortSegmentLoading).toHaveBeenCalledTimes(1);
    await flush();
  });

  it("passes segments the core does not serve, and every other request type, to dash.js untouched", () => {
    const { loader, core, parent } = setup({ loadable: false });
    for (const type of [
      "MediaSegment",
      "InitializationSegment",
      "license",
      "XLinkExpansion",
    ]) {
      const { request, response } = makeRequest(type, SEGMENT_URL);
      loader.load(request, response);
    }
    expect(parent.load).toHaveBeenCalledTimes(4);
    expect(core.loadSegment).not.toHaveBeenCalled();
    // Only media segments are looked up; init segments never are.
    expect(core.isSegmentLoadable).toHaveBeenCalledTimes(1);
  });

  it("aborts the core request when dash.js aborts, and reports the abort back", async () => {
    const { loader, core } = setup({ loadable: true });
    core.loadSegment.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          core.abortSegmentLoading.mockImplementationOnce(() =>
            reject(new CoreRequestError("aborted")),
          );
        }),
    );
    const { request, response, events } = makeRequest(
      "MediaSegment",
      SEGMENT_URL,
    );
    loader.load(request, response);

    request.customData?.abort?.();
    await flush();

    expect(core.abortSegmentLoading).toHaveBeenCalledWith(
      SEGMENT_URL,
      undefined,
    );
    expect(events.abort).toBe(1);
    expect(events.loadend).toBe(0);
  });

  it("reports an abort, not a download, for a segment that arrives after it", async () => {
    // The core cannot always cancel in time: a request still waiting for the
    // segment storage has no loader to carry the abort.
    const { loader } = setup({ loadable: true });
    const { request, response, events } = makeRequest(
      "MediaSegment",
      SEGMENT_URL,
    );
    loader.load(request, response);

    request.customData?.abort?.();
    await flush();

    expect(events.abort).toBe(1);
    expect(events.loadend).toBe(0);
    expect(events.progress).toEqual([]);
    expect(response.data).toBeUndefined();
  });

  it("reports an abort dash.js asked for even when the core failed instead", async () => {
    // ABR abandons a segment while the core is losing its own race: dash.js
    // drops onloadend when it aborts and keeps onabort, so a failure reported
    // here would tell it nothing and the segment would wait for the next
    // schedule tick to be asked for again.
    const { loader, core } = setup({ loadable: true });
    core.loadSegment.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          core.abortSegmentLoading.mockImplementationOnce(() =>
            reject(
              new CoreRequestError("failed", "peers and http both failed"),
            ),
          );
        }),
    );
    const { request, response, events } = makeRequest(
      "MediaSegment",
      SEGMENT_URL,
    );
    loader.load(request, response);

    request.customData?.abort?.();
    await flush();

    expect(events.abort).toBe(1);
    expect(events.loadend).toBe(0);
    expect(response.status).toBe(0);
  });

  it("reports an abort the core made on its own as a failure", async () => {
    // The core gives up on a request the next one supersedes, and when the
    // engine lets the player go. dash.js asked for neither, and is still
    // waiting for the segment: a failure is what lets it fetch the segment
    // itself.
    const { loader, core } = setup({ loadable: true });
    core.loadSegment.mockRejectedValueOnce(new CoreRequestError("aborted"));
    const { request, response, events } = makeRequest(
      "MediaSegment",
      SEGMENT_URL,
    );
    loader.load(request, response);
    await flush();

    expect(events.abort).toBe(0);
    expect(events.loadend).toBe(1);
    expect(response.status).toBe(0);
  });

  it("reports a core failure as a failed response so dash.js retries", async () => {
    const { loader, core } = setup({ loadable: true });
    core.loadSegment.mockRejectedValueOnce(
      new CoreRequestError("failed", "peers and http both failed"),
    );
    const { request, response, events } = makeRequest(
      "MediaSegment",
      SEGMENT_URL,
    );
    loader.load(request, response);
    await flush();

    expect(response.status).toBe(0);
    expect(response.statusText).toBe("peers and http both failed");
    expect(events.loadend).toBe(1);
    expect(events.abort).toBe(0);
  });

  it("passes everything through once no engine is bound to the player", () => {
    // dash.js keeps an extension for the life of the player, so the one an
    // engine installed has to stand aside when that engine lets the player go
    // — and serve another engine that binds after it.
    const { loader, core, parent, unbind } = setup();
    unbind();

    const { request, response } = makeRequest("MPD", MPD_URL);
    expect(loader.load(request, response)).toBe(true);

    expect(core.processManifest).not.toHaveBeenCalled();
    expect(parent.load).toHaveBeenCalledTimes(1);
  });

  it("still reaches dash.js's loader after FactoryMaker copies the override onto it", () => {
    // FactoryMaker's `override` merge assigns the returned methods onto the
    // parent instance; the extension must have kept the originals or every
    // pass-through would call itself.
    const { core, parentResult } = setup();
    const originalLoad = vi.fn(
      (request: CommonMediaRequestLike, response: CommonMediaResponseLike) => {
        response.status = parentResult.status;
        request.customData?.onloadend?.();
        return true;
      },
    );
    const parent = { load: originalLoad, abort: vi.fn() };
    const extension = createXhrLoaderExtension(() => ({
      core: core as unknown as Core,
    }));
    const overrides = extension.call({
      context: {},
      factory: undefined,
      parent,
    } as FactoryMakerThis);
    Object.assign(parent, overrides); // what FactoryMaker does

    const { request, response, events } = makeRequest("license", SEGMENT_URL);
    expect(parent.load(request, response)).toBe(true);
    expect(originalLoad).toHaveBeenCalledTimes(1);
    expect(events.loadend).toBe(1);
  });

  it("forwards abort() to dash.js's loader as well", () => {
    const { loader, parent } = setup();
    loader.abort();
    expect(parent.abort).toHaveBeenCalledTimes(1);
  });
});

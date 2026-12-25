import { describe, expect, it } from "vitest";
import debug from "debug";
import { diagnostics as compiledLedger } from "../src/diagnostics.js";
import { ManifestRegistry } from "../src/manifest/registry.js";
import { Core } from "../src/core.js";
import { hlsManifestParser } from "../src/manifest/hls.js";
import { Presentation } from "../src/presentation.js";
import { generateQueue } from "../src/utils/queue.js";
import type { P2PLoader } from "../src/p2p/loader.js";

if (!compiledLedger) throw new Error("diagnostics are compiled out");
const ledger = compiledLedger;
// The ledger decides once, at its first record: on, for the whole file.
debug.enable("p2pml:diagnostics");
ledger.snapshot();

const counter = (name: string) => ledger.snapshot()?.counters[name] ?? 0;

const PLAYLIST_URL = "https://cdn.example/live/index.m3u8";
const DATE = Date.UTC(2026, 0, 1);

type Playlist = {
  /** Media sequence of the whole playlist. */
  first: number;
  /** Sequence of the last segment. */
  last: number;
  /** Segments a delta update leaves out. */
  skip?: number;
  /** Sequence numbers with an `EXT-X-MAP` before them. */
  maps?: number[];
  /** Sequence numbers of the segments that are all the one slate file. */
  slates?: number[];
  /** Sequence numbers with an `EXT-X-PROGRAM-DATE-TIME` before them. */
  dates?: number[];
};

/** As a server writes it: a skipped segment takes its own tags with it. */
function playlist(p: Playlist) {
  const { first, last, skip = 0, maps = [], slates = [], dates = [] } = p;
  const lines = [
    "#EXTM3U",
    "#EXT-X-TARGETDURATION:4",
    "#EXT-X-SERVER-CONTROL:CAN-SKIP-UNTIL=24",
    `#EXT-X-MEDIA-SEQUENCE:${first}`,
  ];
  if (skip) lines.push(`#EXT-X-SKIP:SKIPPED-SEGMENTS=${skip}`);
  for (let i = first + skip; i <= last; i++) {
    if (maps.includes(i)) lines.push(`#EXT-X-MAP:URI="init${i}.mp4"`);
    if (dates.includes(i)) {
      const date = new Date(DATE + i * 4000).toISOString();
      lines.push(`#EXT-X-PROGRAM-DATE-TIME:${date}`);
    }
    lines.push("#EXTINF:4,", slates.includes(i) ? "slate.m4s" : `s${i}.m4s`);
  }
  return `${lines.join("\n")}\n`;
}

function registryOf(...playlists: Playlist[]) {
  const registry = new ManifestRegistry();
  const updates = playlists.map(
    (p) =>
      registry.apply(hlsManifestParser.parse(playlist(p), PLAYLIST_URL))
        .updates[0],
  );
  const stream = registry.getStream(PLAYLIST_URL)!;
  return {
    segments: Array.from(stream.segments.values()),
    ids: Array.from(stream.segments.values(), (s) => s.externalId),
    inits: stream.initSegments.map((s) => s.url.split("/").pop()),
    update: updates[updates.length - 1],
  };
}

const range = (first: number, last: number) =>
  Array.from({ length: last - first + 1 }, (_, i) => first + i);

describe("HLS delta updates", () => {
  it.each<[string, Pick<Playlist, "maps" | "dates">]>([
    ["with no dates", {}],
    [
      "with an EXT-X-MAP and a date only in the skipped part",
      {
        maps: [100],
        dates: [101],
      },
    ],
    [
      "with a map and a date on both sides",
      {
        maps: [100, 108],
        dates: [100, 108],
      },
    ],
  ])("leaves the stream as the whole playlist does, %s", (_, tags) => {
    const merged = counter("ManifestParse:delta-merged");
    const before = { first: 100, last: 109, ...tags };
    const after = { first: 101, last: 111, ...tags };

    const delta = registryOf(before, { ...after, skip: 5 });
    const whole = registryOf(before, after);
    expect(delta.ids).toEqual(range(101, 111));
    for (const [i, segment] of delta.segments.entries()) {
      expect(segment.url.endsWith(`/s${segment.externalId}.m4s`)).toBe(true);
      expect(segment.startTime).toBeCloseTo(whole.segments[i].startTime, 6);
      expect(segment.endTime).toBeCloseTo(whole.segments[i].endTime, 6);
    }
    expect(delta.update).toEqual(whole.update);
    // The map at 100 still applies at 101, though its own segment has left.
    expect(delta.inits).toEqual((tags.maps ?? []).map((i) => `init${i}.mp4`));
    expect(counter("ManifestParse:delta-merged")).toBe(merged + 1);
  });

  it("does not grow over many delta updates", () => {
    // A new map every 6 segments, as ad breaks bring.
    const maps = range(100, 400).filter((i) => i % 6 === 4);
    const { ids, inits } = registryOf(
      { first: 100, last: 109, maps },
      ...range(101, 300).map((first) => ({
        first,
        last: first + 9,
        skip: 5,
        maps,
      })),
    );
    expect(ids).toEqual(range(300, 309));
    // Map 298 is in effect at 300, though its own segment has left.
    expect(inits).toEqual(["init298.mp4", "init304.mp4"]);
  });

  it("lists only what it knows where skipped segments are not held", () => {
    const incomplete = counter("ManifestParse:delta-incomplete");
    // The first playlist of all, and one after a gap.
    expect(registryOf({ first: 100, last: 109, skip: 5 }).ids).toEqual(
      range(105, 109),
    );
    expect(
      registryOf({ first: 100, last: 109 }, { first: 107, last: 116, skip: 5 })
        .ids,
    ).toEqual([...range(107, 109), ...range(112, 116)]);
    expect(counter("ManifestParse:delta-incomplete")).toBe(incomplete + 2);
  });

  it("takes the whole playlist that follows as it is", () => {
    const { ids, inits } = registryOf(
      { first: 100, last: 109, maps: [100] },
      { first: 107, last: 116, skip: 5 },
      { first: 107, last: 116, maps: [107] },
    );
    expect(ids).toEqual(range(107, 116));
    expect(inits).toEqual(["init107.mp4"]);
  });
});

describe("the order of the core's segments, which the prefetch queue walks", () => {
  /** The core's stream after each playlist loaded into it. */
  function coreStream() {
    const presentation = new Presentation(
      [hlsManifestParser],
      {
        main: Core.DEFAULT_STREAM_CONFIG,
        secondary: Core.DEFAULT_STREAM_CONFIG,
      },
      {
        onStreamAdded: () => undefined,
        onStreamRegistrationError: () => undefined,
        onSegmentsChanged: () => undefined,
        onSegmentsLeft: () => undefined,
      },
    );
    return (p: Playlist) => {
      presentation.processManifest({ url: PLAYLIST_URL, data: playlist(p) });
      const stream = presentation.streams.get(PLAYLIST_URL)!;
      return Array.from(stream.segments.values());
    };
  }

  it("has a segment that fills a gap in its place", () => {
    const load = coreStream();
    const held = load({ first: 100, last: 109 })[7];
    load({ first: 107, last: 116, skip: 5 });
    const segments = load({ first: 107, last: 116 });
    expect(segments.map((s) => s.externalId)).toEqual(range(107, 116));
    // Requests and the queue know a segment by its object.
    expect(segments[0]).toBe(held);
  });

  it.each<[string, Playlist, Playlist]>([
    ["is listed twice", { first: 100, last: 109 }, { first: 105, last: 114 }],
    [
      "comes back after another new segment",
      { first: 98, last: 105 },
      { first: 106, last: 115 },
    ],
  ])("does not stop the queue at a URL that %s", (_, before, after) => {
    const load = coreStream();
    const slates = [103, 108];
    load({ ...before, slates });
    // The held segment of the slate has the time of an earlier listing.
    const segments = load({ ...after, slates });
    const requested = segments.find((s) =>
      s.url.endsWith(`/s${after.first}.m4s`),
    )!;
    const queue = generateQueue(
      requested,
      { position: requested.startTime, rate: 1 },
      { ...Core.DEFAULT_STREAM_CONFIG, httpDownloadTimeWindow: 3000 },
      {
        isSegmentLoadingOrLoadedBySomeone: () => false,
      } as unknown as P2PLoader,
      100,
    );
    const names = Array.from(queue, (q) => q.segment.url.split("/").pop());
    expect(names).toEqual(
      range(after.first, after.last)
        .filter((i) => i !== 108)
        .map((i) => `s${i}.m4s`),
    );
  });
});

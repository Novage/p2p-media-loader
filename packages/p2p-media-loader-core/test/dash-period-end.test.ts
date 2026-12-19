import { describe, expect, it, vi } from "vitest";
import { dashManifestParser } from "../src/manifest/dash.js";
import { DASH_LIVE_START, DASH_PERIODS_LIVE } from "./fixtures/index.js";

// The segment URLs mpd-parser made in the last parse, before the core drops
// those past a period's end.
const made = vi.hoisted(() => ({ urls: [] as string[] }));
vi.mock("mpd-parser", async (importOriginal) => {
  const actual = await importOriginal<typeof import("mpd-parser")>();
  return {
    ...actual,
    toPlaylists: (...args: Parameters<typeof actual.toPlaylists>) => {
      const playlists = actual.toPlaylists(...args);
      made.urls = playlists.flatMap((p) => p.segments.map((s) => s.uri));
      return playlists;
    },
  };
});

const URL = "https://cdn.example/dash/manifest.mpd";
const parseAt = (mpd: string, seconds: number) =>
  dashManifestParser.parse(mpd, URL, { now: DASH_LIVE_START + seconds * 1000 })
    .streams;
const names = (urls: readonly string[]) =>
  urls.map((url) => url.split("/").slice(-2).join("/"));

/** livesim2's `periods_60` over a 1 h window: a new period every 60 s. */
function periodsMpd(count: number) {
  const periods = Array.from({ length: count }, (_, i) => {
    const start = i * 60;
    return `<Period id="P${i}" start="PT${start}S"><AdaptationSet mimeType="video/mp4"><SegmentTemplate media="$RepresentationID$/$Number$.m4s" initialization="$RepresentationID$/init.mp4" duration="2" startNumber="${start / 2}" presentationTimeOffset="${start}"/><Representation id="V300" bandwidth="300000" codecs="avc1.64001e"/></AdaptationSet></Period>`;
  });
  return `<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="dynamic" availabilityStartTime="2026-01-01T00:00:00Z" timeShiftBufferDepth="PT3600S" minimumUpdatePeriod="PT2S" profiles="urn:mpeg:dash:profile:isoff-live:2011">${periods.join("")}</MPD>`;
}

describe("dashManifestParser: live periods that have ended", () => {
  it("has mpd-parser list a period that has ended only up to its end", () => {
    // 40 s after P11 began: P10 lists 64 and 65, P11 66 to 69. mpd-parser
    // listed P10 up to the present before, 64 to 69, all past 65 dropped.
    const [video] = parseAt(DASH_PERIODS_LIVE, 700);
    expect(names(made.urls)).toEqual([
      "V300/64.m4s",
      "V300/65.m4s",
      "V300/66.m4s",
      "V300/67.m4s",
      "V300/68.m4s",
      "V300/69.m4s",
    ]);
    expect(video.segments?.map((s) => s.presentationTime)).toEqual([
      640, 650, 660, 670, 680, 690,
    ]);
  });

  it("makes no more segments than it keeps, however many periods the window holds", () => {
    // 61 periods, 2 s segments, the 1 h window full.
    const [video] = parseAt(periodsMpd(61), 61 * 60 + 30);
    expect(video.segments).toHaveLength(1800);
    expect(made.urls).toHaveLength(1800);
  });

  it("lists a period whose end has not come as before", () => {
    // At 650 s P11 has not begun: P10 lists what has ended so far, 60 to 64,
    // and P11 nothing.
    const [video] = parseAt(DASH_PERIODS_LIVE, 650);
    expect(names(made.urls)).toEqual([
      "V300/60.m4s",
      "V300/61.m4s",
      "V300/62.m4s",
      "V300/63.m4s",
      "V300/64.m4s",
    ]);
    expect(video.segments).toHaveLength(5);
  });
});

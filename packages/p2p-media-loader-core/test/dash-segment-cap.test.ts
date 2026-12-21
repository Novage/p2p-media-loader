import { describe, expect, it } from "vitest";
import debug from "debug";
import { diagnostics as compiledLedger } from "../src/diagnostics.js";
import { dashManifestParser } from "../src/manifest/dash.js";

if (!compiledLedger) throw new Error("diagnostics are compiled out");
const ledger = compiledLedger;
// The ledger decides once, at its first record: on, for the whole file.
debug.enable("p2pml:diagnostics");
ledger.snapshot();

const counter = (name: string) => ledger.snapshot()?.counters[name] ?? 0;

const URL = "https://cdn.example/dash/manifest.mpd";

/** One video Representation, with the MPD attributes and segment info given. */
const mpd = (type: string, attributes: string, segmentInfo: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" profiles="urn:mpeg:dash:profile:isoff-live:2011" type="${type}" minBufferTime="PT2S" ${attributes}>
  <Period id="p0" start="PT0S">
    <AdaptationSet mimeType="video/mp4">
      <Representation id="v" bandwidth="1000000" codecs="avc1.64001e" width="640" height="360">
        ${segmentInfo}
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

const template = (extra = "") =>
  `<SegmentTemplate media="v-$Number$.m4s" initialization="v-init.mp4" duration="2" timescale="1" startNumber="1"${extra}/>`;

const timeline = (media: string) =>
  `<SegmentTemplate media="${media}" initialization="v-init.mp4" timescale="1"><SegmentTimeline><S t="0" d="2" r="-1"/></SegmentTimeline></SegmentTemplate>`;

const DAY = 86_400;
const START = Date.UTC(2026, 0, 1);
const START_ISO = new Date(START).toISOString();

describe("DASH Representations that would list too many segments", () => {
  it("leaves out the template of a static MPD that runs from 1970", () => {
    // livesim2's MPD once a live stream with a stop time has stopped:
    // about 900 million 2 s segments, which mpd-parser would list at once.
    const leftOut = counter("ManifestParse:representation-left-out");
    const parsed = dashManifestParser.parse(
      mpd(
        "static",
        'availabilityStartTime="1970-01-01T00:00:00Z" mediaPresentationDuration="PT499166H18M3S"',
        template(),
      ),
      URL,
    );
    expect(parsed.streams).toEqual([]);
    expect(counter("ManifestParse:representation-left-out")).toBe(leftOut + 1);
  });

  it("lists a static template of 100,000 segments, and leaves out one more", () => {
    const at = dashManifestParser.parse(
      mpd("static", 'mediaPresentationDuration="PT200000S"', template()),
      URL,
    );
    expect(at.streams[0]?.segments?.length).toBe(100_000);

    const over = dashManifestParser.parse(
      mpd("static", 'mediaPresentationDuration="PT200002S"', template()),
      URL,
    );
    expect(over.streams).toEqual([]);
  });

  it("lists the newest segments of a long live template, with their own numbers", () => {
    // A day of 2 s segments and no timeShiftBufferDepth: mpd-parser would
    // list 43,200 of them on every parse.
    const clamped = counter("ManifestParse:window-clamped");
    const live = (depth: string) =>
      mpd(
        "dynamic",
        `availabilityStartTime="${START_ISO}" minimumUpdatePeriod="PT2S" ${depth}`,
        template(),
      );
    const now = START + DAY * 1000;
    const [stream] = dashManifestParser.parse(live(""), URL, { now }).streams;
    // The same MPD with a window short enough to need no clamp.
    const [short] = dashManifestParser.parse(
      live('timeShiftBufferDepth="PT1H"'),
      URL,
      { now },
    ).streams;

    const segments = stream.segments ?? [];
    expect(segments.length).toBeGreaterThan(9_990);
    expect(segments.length).toBeLessThanOrEqual(10_001);
    const newest = segments[segments.length - 1];
    const shortNewest = short.segments?.[short.segments.length - 1];
    // The URL carries the $Number$: the same segment as without the clamp.
    expect(newest.url).toBe(shortNewest?.url);
    expect(newest.presentationTime).toBe(shortNewest?.presentationTime);
    // Placement reads the window the MPD declares, not the clamped one.
    expect(stream.declaredWindow).toBe(DAY);
    expect(counter("ManifestParse:window-clamped")).toBe(clamped + 1);
  });

  it("clamps a live template that gives its own timeShiftBufferDepth", () => {
    // mpd-parser reads the template's depth over the MPD's.
    const [stream] = dashManifestParser.parse(
      mpd(
        "dynamic",
        `availabilityStartTime="${START_ISO}" minimumUpdatePeriod="PT2S"`,
        template(' timeShiftBufferDepth="PT1000H"'),
      ),
      URL,
      { now: START + 3 * DAY * 1000 },
    ).streams;
    expect(stream.segments?.length).toBeLessThanOrEqual(10_001);
  });

  it("counts a template with both @duration and a SegmentTimeline by @duration, as mpd-parser lists it", () => {
    const parsed = dashManifestParser.parse(
      mpd(
        "static",
        'mediaPresentationDuration="PT200004S"',
        '<SegmentTemplate media="v-$Number$.m4s" initialization="v-init.mp4" duration="2" timescale="1"><SegmentTimeline><S t="0" d="2" r="2"/></SegmentTimeline></SegmentTemplate>',
      ),
      URL,
    );
    expect(parsed.streams).toEqual([]);
  });

  it("does not clamp a live template that @endNumber ends", () => {
    const clamped = counter("ManifestParse:window-clamped");
    const live = (extra: string, depth: string, hours: number) =>
      dashManifestParser.parse(
        mpd(
          "dynamic",
          `availabilityStartTime="${START_ISO}" minimumUpdatePeriod="PT2S" ${depth}`,
          template(extra),
        ),
        URL,
        { now: START + hours * 3_600_000 },
      ).streams[0];

    // Ended in the past: a depth counted back from the present would list
    // none of its 20,000 segments.
    const ended = live(' endNumber="20000"', "", 72);
    expect(ended.segments?.length).toBeGreaterThan(10_000);

    // Ending in the future: a depth of 10,000 segments would reach back past
    // the MPD's own 60 s to segments the origin no longer has.
    const ending = live(
      ' endNumber="51800"',
      'timeShiftBufferDepth="PT60S"',
      1,
    );
    expect(ending.segments?.[0]?.url.split("/").pop()).toBe("v-1771.m4s");
    expect(counter("ManifestParse:window-clamped")).toBe(clamped);
  });

  it("reports the window and its next change by a template's own timeShiftBufferDepth", () => {
    // The template's 60 s depth sets where mpd-parser's list starts, and
    // @endNumber sets where it ends. The MPD gives no depth of its own.
    const parsed = dashManifestParser.parse(
      mpd(
        "dynamic",
        `availabilityStartTime="${START_ISO}" minimumUpdatePeriod="PT2S"`,
        template(' endNumber="51800" timeShiftBufferDepth="PT60S"'),
      ),
      URL,
      { now: START + 3_601_000 },
    );
    expect(parsed.streams[0].declaredWindow).toBe(60);
    // The oldest segment leaves the window at 3602 s.
    expect(parsed.clock?.nextChangeAt).toBe(START + 3_602_000);
  });

  it("does not shorten a long live SegmentList, whose URLs pair with its times by index", () => {
    const clamped = counter("ManifestParse:window-clamped");
    const list = `<SegmentList duration="2" timescale="1"><Initialization sourceURL="v-init.mp4"/>${[
      1, 2, 3,
    ]
      .map((n) => `<SegmentURL media="v-${n}.m4s"/>`)
      .join("")}</SegmentList>`;
    const [stream] = dashManifestParser.parse(
      mpd(
        "dynamic",
        `availabilityStartTime="${START_ISO}" minimumUpdatePeriod="PT2S"`,
        list,
      ),
      URL,
      { now: START + DAY * 1000 },
    ).streams;
    expect(
      stream.segments?.map((segment) => segment.url.split("/").pop()),
    ).toEqual(["v-1.m4s", "v-2.m4s", "v-3.m4s"]);
    expect(stream.segments?.[0].presentationTime).toBe(0);
    expect(counter("ManifestParse:window-clamped")).toBe(clamped);
  });

  it("leaves out a static timeline whose last S repeats past the cap", () => {
    const leftOut = counter("ManifestParse:representation-left-out");
    const over = dashManifestParser.parse(
      mpd(
        "static",
        'mediaPresentationDuration="PT200004S"',
        timeline("v-$Time$.m4s"),
      ),
      URL,
    );
    expect(over.streams).toEqual([]);
    expect(counter("ManifestParse:representation-left-out")).toBe(leftOut + 1);

    const short = dashManifestParser.parse(
      mpd(
        "static",
        'mediaPresentationDuration="PT20S"',
        timeline("v-$Time$.m4s"),
      ),
      URL,
    );
    expect(short.streams[0]?.segments?.length).toBe(10);
  });

  it("leaves out a live $Number$ timeline that repeats from long ago", () => {
    const leftOut = counter("ManifestParse:representation-left-out");
    // Three days of 2 s segments to the present: 129,600.
    const parsed = dashManifestParser.parse(
      mpd(
        "dynamic",
        `availabilityStartTime="${START_ISO}" minimumUpdatePeriod="PT2S"`,
        timeline("v-$Number$.m4s"),
      ),
      URL,
      { now: START + 3 * DAY * 1000 },
    );
    expect(parsed.streams).toEqual([]);
    expect(counter("ManifestParse:representation-left-out")).toBe(leftOut + 1);
  });

  it("counts a static period by its own duration", () => {
    // No presentation duration: the period's own is the one mpd-parser
    // lists by.
    const at = (duration: string) =>
      dashManifestParser.parse(
        mpd("static", "", template()).replace(
          'start="PT0S"',
          `start="PT0S" duration="${duration}"`,
        ),
        URL,
      ).streams;
    expect(at("PT200000S")[0].segments).toHaveLength(100_000);
    expect(at("PT200002S")).toEqual([]);
  });

  it("counts a live template from its own period's start", () => {
    // The period began an hour ago, three days after the availability start:
    // 1,800 segments, not three days of them, so nothing is clamped.
    const clamped = counter("ManifestParse:window-clamped");
    const [stream] = dashManifestParser.parse(
      mpd(
        "dynamic",
        `availabilityStartTime="${START_ISO}" minimumUpdatePeriod="PT2S"`,
        template(),
      ).replace('start="PT0S"', `start="PT${3 * DAY - 3600}S"`),
      URL,
      { now: START + 3 * DAY * 1000 },
    ).streams;
    expect(stream.segments).toHaveLength(1800);
    expect(counter("ManifestParse:window-clamped")).toBe(clamped);
  });

  it("counts a live $Number$ timeline up to the next update, as mpd-parser repeats it", () => {
    // 199,998 s in, with a 4 s update period: mpd-parser repeats the open S
    // to 200,002 s, 100,001 segments, one past the cap.
    const parsed = dashManifestParser.parse(
      mpd(
        "dynamic",
        `availabilityStartTime="${START_ISO}" minimumUpdatePeriod="PT4S"`,
        timeline("v-$Number$.m4s"),
      ),
      URL,
      { now: START + 199_998_000 },
    );
    expect(parsed.streams).toEqual([]);
  });

  it("lists nothing for a live $Time$ timeline whose last S has r=-1, as mpd-parser does", () => {
    // mpd-parser repeats such an S to the presentation's duration, which a
    // live MPD does not give: it lists none of it (see KNOWN-ISSUES.md).
    const parsed = dashManifestParser.parse(
      mpd(
        "dynamic",
        `availabilityStartTime="${START_ISO}" minimumUpdatePeriod="PT2S"`,
        timeline("v-$Time$.m4s"),
      ),
      URL,
      { now: START + 60_000 },
    );
    expect(parsed.streams[0]?.segments ?? []).toEqual([]);
  });
});

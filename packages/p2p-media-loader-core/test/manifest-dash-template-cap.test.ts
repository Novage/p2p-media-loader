import { describe, expect, it } from "vitest";
import debug from "debug";
import { diagnostics as compiledLedger } from "../src/diagnostics.js";
import { dashManifestParser } from "../src/manifest/dash.js";

if (!compiledLedger) throw new Error("diagnostics are compiled out");
const ledger = compiledLedger;
// The ledger decides once, at its first record: on, for the whole file.
debug.enable("p2pml:diagnostics");
ledger.snapshot();

const counter = () =>
  ledger.snapshot()?.counters["ManifestParse:template-too-long"] ?? 0;

const URL = "https://cdn.example/livesim2/testpic_2s/Manifest.mpd";

/**
 * livesim2 after an absolute stop time: a static MPD whose presentation runs
 * from the epoch, numbered by a 2 s `SegmentTemplate@duration`.
 */
const mpd = (attributes: string) => `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" profiles="urn:mpeg:dash:profile:isoff-live:2011" ${attributes} minBufferTime="PT2S">
  <Period id="p0" start="PT0S">
    <AdaptationSet mimeType="video/mp4">
      <SegmentTemplate media="$RepresentationID$/$Number$.m4s" initialization="$RepresentationID$/init.mp4" duration="2" startNumber="0"/>
      <Representation id="V300" bandwidth="300000" codecs="avc1.64001e" width="640" height="360"/>
    </AdaptationSet>
    <AdaptationSet mimeType="audio/mp4" lang="en">
      <SegmentTemplate media="$RepresentationID$/$Number$.m4s" initialization="$RepresentationID$/init.mp4" duration="2" startNumber="0"/>
      <Representation id="A48" bandwidth="48000" codecs="mp4a.40.2"/>
    </AdaptationSet>
  </Period>
</MPD>`;

const ENDED_LIVE = mpd(
  'type="static" availabilityStartTime="1970-01-01T00:00:00Z" mediaPresentationDuration="PT499166H18M3S"',
);
const NOW = Date.parse("2026-12-11T00:00:00Z");

describe("a SegmentTemplate@duration that numbers too many segments", () => {
  it("leaves out the Representations of a static MPD that runs from the epoch", () => {
    const before = counter();
    const started = performance.now();
    const parsed = dashManifestParser.parse(ENDED_LIVE, URL);
    expect(performance.now() - started).toBeLessThan(500);
    expect(parsed.streams).toEqual([]);
    expect(counter() - before).toBe(2);
  });

  it("keeps a static MPD of ordinary length", () => {
    const before = counter();
    const parsed = dashManifestParser.parse(
      mpd('type="static" mediaPresentationDuration="PT1H"'),
      URL,
    );
    expect(parsed.streams.map((s) => s.segments?.length)).toEqual([1800, 1800]);
    expect(counter()).toBe(before);
  });

  it("leaves out a live Representation with no timeShiftBufferDepth that starts at the epoch", () => {
    const before = counter();
    const parsed = dashManifestParser.parse(
      mpd(
        'type="dynamic" availabilityStartTime="1970-01-01T00:00:00Z" minimumUpdatePeriod="PT2S"',
      ),
      URL,
      { now: NOW },
    );
    expect(parsed.streams).toEqual([]);
    expect(counter() - before).toBe(2);
  });

  it("keeps the same live MPD with a timeShiftBufferDepth", () => {
    const before = counter();
    const parsed = dashManifestParser.parse(
      mpd(
        'type="dynamic" availabilityStartTime="1970-01-01T00:00:00Z" minimumUpdatePeriod="PT2S" timeShiftBufferDepth="PT60S"',
      ),
      URL,
      { now: NOW },
    );
    expect(parsed.streams).toHaveLength(2);
    expect(parsed.streams[0].segments?.length).toBeGreaterThan(0);
    expect(counter()).toBe(before);
  });
});

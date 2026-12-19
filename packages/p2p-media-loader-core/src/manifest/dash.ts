// Ambient typings for untyped packages must travel with the modules that
// import them, so other packages compiling these sources see them too.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./vendor-types.d.ts" />
import {
  inheritAttributes,
  stringToMpdXml,
  toM3u8,
  toPlaylists,
  type MpdManifest,
  type MpdPlaylist,
  type MpdRepresentationInfo,
  type MpdSegmentInfo,
  type MpdTimelineEntry,
} from "mpd-parser";
import { ensureObjectValues } from "./shims/object-values.js";
import type {
  ManifestClock,
  ManifestParser,
  ParsedSegment,
  ParsedStream,
  SegmentIndexSource,
  ParsedInitSegment,
  SegmentLocation,
  UtcTimingSource,
} from "./types.js";
import { audioStreamProperties, videoStreamProperties } from "./properties.js";
import {
  byteRangeFromOffsetLength,
  distinctInitSegments,
  resolveUrl,
} from "./url-key.js";
import { parseSidx } from "./mp4-sidx.js";
import { parseUtcTime } from "./utc-time.js";
import type { StreamProperties, StreamType } from "../types.js";
import { diagnostics } from "../diagnostics.js";

// Supplies a builtin mpd-parser assumes; must run before the first parse.
ensureObjectValues();

/**
 * DASH tokenizer over mpd-parser. Produces `ParsedManifest`; interprets
 * nothing. An MPD declares streams and segments in one document, so every
 * stream here may carry segments — or, for `SegmentBase`, an external index.
 *
 * Only video and audio are streams. mpd-parser sorts AdaptationSets by
 * `mimeType` and `contentType`, and only its video playlists and audio
 * groups are read: text — WebVTT, TTML, IMSC in MP4 — and image thumbnails
 * never register. A trick-mode video set is the DASH form of an I-frame
 * playlist and is left out for the same reason; mpd-parser does not report
 * it, so `readMpd` does. See specs/manifest-registry.md, "Segments core does
 * not register". The segments of both are still reported, as
 * `nonStreamSegments`, so the core recognises a player's request for one.
 */
export const dashManifestParser: ManifestParser = {
  protocol: "dash",

  canParse(text) {
    return /<MPD[\s>]/.test(text.slice(0, 2048));
  },

  parseSegmentIndex: parseSidx,

  parse(text, url, context) {
    // mpd-parser's own pipeline, step by step, so its DOM parse runs once and
    // the document it produces also answers what its summary does not report:
    // whether the presentation is live, the channel count of each audio
    // Representation, and which Representations are trick play.
    const mpd = stringToMpdXml(text);
    // The present on the clock the MPD's time sources keep, where the core
    // knows it: a numbered template's segments are computed for that moment.
    const now = context?.now ?? Date.now();
    const inherited = inheritAttributes(mpd, { manifestUri: url, NOW: now });
    const periodEndOf = periodEnds(inherited.representationInfo);
    // Period ends last: the window clamp skips a template with `@endNumber`.
    const representations = withPeriodEnds(
      withBoundedSegmentCounts(
        withNumberedTemplateTimes(inherited.representationInfo),
        now,
      ),
      periodEndOf,
      now,
    );
    // mpd-parser makes nothing at all, not even empty lists, of an MPD with
    // no Representation left.
    const manifest: MpdManifest = representations.length
      ? toM3u8({
          dashPlaylists: toPlaylists(representations),
          locations: inherited.locations,
          contentSteering: inherited.contentSteeringInfo,
          eventStream: inherited.eventStream,
        })
      : { playlists: [], mediaGroups: {} };
    const { isLive, channelsByRepresentation, trickModeRepresentations } =
      readMpd(mpd);
    const isTrickMode = (playlist: MpdPlaylist) =>
      playlist.attributes.NAME !== undefined &&
      trickModeRepresentations.has(playlist.attributes.NAME);

    const streams: ParsedStream[] = [];
    const nonStream: MpdPlaylist[] = [];
    for (const playlist of manifest.playlists) {
      if (isTrickMode(playlist)) {
        nonStream.push(playlist);
        continue;
      }
      streams.push(
        toStream(playlist, "main", isLive, periodEndOf, videoProperties),
      );
    }
    const groups = manifest.mediaGroups.AUDIO ?? {};
    for (const groupId of Object.keys(groups)) {
      const renditions = groups[groupId];
      for (const label of Object.keys(renditions)) {
        const rendition = renditions[label];
        for (const playlist of rendition.playlists) {
          if (isTrickMode(playlist)) {
            nonStream.push(playlist);
            continue;
          }
          streams.push(
            toStream(playlist, "secondary", isLive, periodEndOf, (a) =>
              audioStreamProperties({
                codecs: a.CODECS,
                language: rendition.language,
                channels: a.NAME
                  ? channelsByRepresentation.get(a.NAME)
                  : undefined,
                // The Representation id is the one stable, manifest-given name
                // of an audio rendition; a label is optional and a parser may
                // synthesise one from language and role.
                name: a.NAME,
              }),
            ),
          );
        }
      }
    }

    const subtitles = manifest.mediaGroups.SUBTITLES ?? {};
    for (const groupId of Object.keys(subtitles)) {
      const renditions = subtitles[groupId];
      for (const label of Object.keys(renditions)) {
        nonStream.push(...renditions[label].playlists);
      }
    }
    const nonStreamSegments = segmentLocations(nonStream);

    if (!isLive) {
      return {
        protocol: "dash",
        url,
        streams,
        nonStreamSegments,
        clock: undefined,
      };
    }
    const available = availableSegments(
      withDeclaredWindows(
        streams,
        declaredWindows(inherited.representationInfo, now),
      ),
      openTimelineStart(inherited.representationInfo),
      now,
    );
    const clock = clockOf(
      inherited.representationInfo,
      mpd,
      url,
      now,
      available.nextAvailableAt,
    );
    return {
      protocol: "dash",
      url,
      streams: available.streams,
      nonStreamSegments,
      clock,
    };
  },
};

/**
 * The Representations, with the offset taken out of each one a
 * `SegmentTemplate@duration` numbers, so that mpd-parser places its segments
 * on the presentation timeline.
 *
 * mpd-parser places a template's segment at `periodStart + (time −
 * presentationTimeOffset) / timescale`. A `SegmentTimeline` gives `time` as
 * the media time, `S@t`, which holds the offset, and the result is right. A
 * duration template has no media time: mpd-parser counts `time` from the
 * period start, as `index × duration`, and takes off an offset it never
 * added. Every segment then lands `presentationTimeOffset` early. A
 * multi-period presentation whose media timeline runs on across periods sets
 * the offset to the period's own start, and its times then begin at 0 in every
 * period: two periods with the same Representations give two segments one
 * identity, and the storage serves one period's segment for the other's.
 * See specs/segment-identity.md.
 *
 * For a duration template the DASH timing model places segment `k` at
 * `periodStart + (k − startNumber) × duration / timescale`; the offset only
 * says where the media's own timestamps begin. So it is 0 here. Nothing else
 * mpd-parser computes from it — which segments a live window holds included —
 * changes.
 */
function withNumberedTemplateTimes(
  representations: readonly MpdRepresentationInfo[],
): MpdRepresentationInfo[] {
  return representations.map((info) => {
    const { template, segmentTimeline } = info.segmentInfo;
    if (
      !template?.duration ||
      segmentTimeline ||
      !template.presentationTimeOffset
    ) {
      return info;
    }
    return {
      ...info,
      segmentInfo: {
        ...info.segmentInfo,
        template: { ...template, presentationTimeOffset: 0 },
      },
    };
  });
}

/**
 * The Representations, each live numbered template of a period that has ended
 * given an end where the period ends. mpd-parser lists a live period's
 * segments up to the present, past the next period's start, and the core then
 * drops those past the period's end: on livesim2's `periods_60` with a 1 h
 * window, 61 periods made it list 32 times the segments kept, at every
 * refresh. `@endNumber`, as mpd-parser reads it, is a count from the period
 * start. Only once the period's last segment has ended by its nominal
 * duration, which is when mpd-parser itself would list it, so that no segment
 * is listed sooner than before.
 */
function withPeriodEnds(
  representations: readonly MpdRepresentationInfo[],
  periodEndOf: (periodStart: number) => number | undefined,
  now: number,
): MpdRepresentationInfo[] {
  return representations.map((info) => {
    const { template, segmentTimeline } = info.segmentInfo;
    const { type, periodStart = 0 } = info.attributes;
    if (
      type !== "dynamic" ||
      !template?.duration ||
      segmentTimeline ||
      endNumberOf(template.endNumber) !== undefined
    ) {
      return info;
    }
    const end = periodEndOf(periodStart);
    if (end === undefined) return info;
    const segment = template.duration / (template.timescale ?? 1);
    const count = Math.ceil((end - periodStart) / segment);
    if (count * segment > secondsSincePeriodStart(info.attributes, now)) {
      return info;
    }
    return {
      ...info,
      segmentInfo: {
        ...info.segmentInfo,
        template: { ...template, endNumber: String(count) },
      },
    };
  });
}

/**
 * The most segments mpd-parser may list for one Representation: about 55
 * hours of 2 s segments. mpd-parser lists every segment of a Representation
 * at once, in the player's own callback, at about 2.6 µs each; a static MPD
 * whose numbered template runs from 1970, as livesim2's does after a live
 * stream stops, would make it list some 900 million and fail after seconds.
 */
const MAX_LISTED_SEGMENTS = 100_000;

/**
 * The most segments a live numbered template is listed with: about 5.5 hours
 * of 2 s segments. A live MPD whose segments follow from the clock is parsed
 * again for each new segment, so its whole list is paid for every few seconds.
 */
const MAX_LIVE_SEGMENTS = 10_000;

/**
 * The Representations, each bounded in how many segments mpd-parser will list
 * for it. See specs/manifest-registry.md, "Segments core does not register".
 *
 * - A live `@duration` `SegmentTemplate` with no `@endNumber` that would list
 *   more than `MAX_LIVE_SEGMENTS` is given a `timeShiftBufferDepth` of that
 *   many segments, on the template, so mpd-parser lists only the newest. A
 *   numbered template counts its segments from the period start, so each one
 *   listed keeps its number and its identity. Only the copy mpd-parser reads
 *   changes: the window the core reports for placement is read from the MPD
 *   as written. A template with `@duration` is counted by it, as mpd-parser
 *   lists it, also beside a `SegmentTimeline`.
 * - Any other Representation that would list more than `MAX_LISTED_SEGMENTS`
 *   is left out, before mpd-parser expands it, and plays without P2P. A
 *   `SegmentTimeline` cannot be shortened: its segments are numbered from
 *   its first `S`.
 */
function withBoundedSegmentCounts(
  representations: readonly MpdRepresentationInfo[],
  now: number,
): MpdRepresentationInfo[] {
  const bounded: MpdRepresentationInfo[] = [];
  for (const info of representations) {
    const kept = boundedRepresentation(info, now);
    if (kept) bounded.push(kept);
    else diagnostics?.count("ManifestParse:representation-left-out");
  }
  return bounded;
}

/**
 * The Representation as mpd-parser is to read it, with its window clamped
 * where that bounds it; `undefined` where it is to be left out.
 */
function boundedRepresentation(
  info: MpdRepresentationInfo,
  now: number,
): MpdRepresentationInfo | undefined {
  const { template, base, list, segmentTimeline } = info.segmentInfo;
  // The one mpd-parser reads, in its own order of preference.
  const segmentInfo = template ?? base ?? list;
  if (!segmentInfo) return info;
  const attributes = { ...info.attributes, ...segmentInfo };
  // mpd-parser lists a template by its `@duration` where it has one, also
  // beside a `SegmentTimeline`, which can be inherited from another level.
  const timeline =
    segmentInfo === base || (segmentInfo === template && attributes.duration)
      ? undefined
      : segmentTimeline;
  if (timeline) {
    const repeatsToNow =
      attributes.type === "dynamic" && openTimelineEntry(info) !== undefined;
    return timelineSegmentCount(attributes, timeline, repeatsToNow, now) >
      MAX_LISTED_SEGMENTS
      ? undefined
      : info;
  }
  if (!attributes.duration) return info;
  const count = durationSegmentCount(attributes, now);
  // Only a template: mpd-parser pairs a list's `SegmentURL`s with its times
  // by their index, so a list shortened at the start would pair them wrong.
  // And only one that ends at the present: a window that `@endNumber` ends
  // is not where a depth counted back from the present would put it.
  if (
    segmentInfo === template &&
    attributes.type === "dynamic" &&
    endNumberOf(attributes.endNumber) === undefined &&
    count > MAX_LIVE_SEGMENTS
  ) {
    diagnostics?.count("ManifestParse:window-clamped");
    // On the template, whose own depth mpd-parser reads over the MPD's.
    const timeShiftBufferDepth =
      (MAX_LIVE_SEGMENTS * attributes.duration) / (attributes.timescale ?? 1);
    return {
      ...info,
      segmentInfo: {
        ...info.segmentInfo,
        template: { ...segmentInfo, timeShiftBufferDepth },
      },
    };
  }
  return count > MAX_LISTED_SEGMENTS ? undefined : info;
}

type SegmentCountAttributes = MpdRepresentationInfo["attributes"] &
  MpdSegmentInfo;

/** `@endNumber` as mpd-parser reads it. */
function endNumberOf(endNumber: string | undefined) {
  const number = parseInt(endNumber ?? "", 10);
  return Number.isNaN(number) ? undefined : number;
}

/** Seconds from the period start to `now`, in epoch milliseconds. */
function secondsSincePeriodStart(
  a: MpdRepresentationInfo["attributes"],
  now: number,
) {
  return now / 1000 - ((a.availabilityStartTime ?? 0) + (a.periodStart ?? 0));
}

/**
 * How many segments mpd-parser lists for a `@duration` template, list or
 * base, by its own `segmentRange`: the whole presentation or period of a
 * static MPD, and of a live one the segments from the start of its
 * `timeShiftBufferDepth` (by default, the period start) to `now`.
 */
function durationSegmentCount(a: SegmentCountAttributes, now: number): number {
  const segment = (a.duration ?? 0) / (a.timescale ?? 1);
  const endNumber = endNumberOf(a.endNumber);
  if (a.type !== "dynamic") {
    return endNumber ?? (a.periodDuration ?? a.sourceDuration ?? 0) / segment;
  }
  const sincePeriodStart = secondsSincePeriodStart(a, now);
  const start = Math.max(
    0,
    Math.floor(
      (sincePeriodStart - (a.timeShiftBufferDepth ?? Infinity)) / segment,
    ),
  );
  const end =
    endNumber ??
    Math.min(
      Math.ceil((sincePeriodStart + (a.minimumUpdatePeriod ?? 0)) / segment),
      Math.floor(sincePeriodStart / segment),
    );
  return end - start;
}

/**
 * How many segments mpd-parser lists for a `SegmentTimeline`. Only a last `S`
 * with a negative `@r` can run away: where `repeatsToNow` (a live MPD
 * numbered by `$Number$`), it repeats up to `now`; otherwise, to the end of
 * the presentation. One that lists nothing (`NaN`) adds nothing.
 */
function timelineSegmentCount(
  a: SegmentCountAttributes,
  timeline: readonly MpdTimelineEntry[],
  repeatsToNow: boolean,
  now: number,
): number {
  const timescale = a.timescale ?? 1;
  let time = -1;
  let total = 0;
  timeline.forEach((s, index) => {
    const duration = s.d ?? 0;
    const repeat = s.r ?? 0;
    const start = s.t ?? 0;
    if (time < 0 || start > time) time = start;
    let count: number;
    if (repeat >= 0) {
      count = repeat + 1;
    } else if (index + 1 < timeline.length) {
      count = ((timeline[index + 1].t ?? NaN) - time) / duration;
    } else if (repeatsToNow) {
      const periodEnd =
        secondsSincePeriodStart(a, now) + (a.minimumUpdatePeriod ?? 0);
      count = Math.ceil((periodEnd * timescale - time) / duration);
    } else {
      count = ((a.sourceDuration ?? 0) * timescale - time) / duration;
    }
    if (count > 0) {
      total += count;
      time += Math.ceil(count) * duration;
    }
  });
  return total;
}

/**
 * Every segment and initialization segment the playlists list, by location.
 * A WebVTT file given as the AdaptationSet's `BaseURL` alone is one segment.
 * A `SegmentBase` playlist lists none until its index is read, which the core
 * does only for a stream, so its file is given whole: the `BaseURL`
 * mpd-parser resolves for the playlist.
 */
function segmentLocations(playlists: MpdPlaylist[]): SegmentLocation[] {
  const locations: SegmentLocation[] = [];
  for (const playlist of playlists) {
    if (!playlist.segments.length) {
      if (playlist.resolvedUri) locations.push({ url: playlist.resolvedUri });
      continue;
    }
    for (const segment of playlist.segments) {
      locations.push({
        url: segment.resolvedUri,
        byteRange: byteRangeFromOffsetLength(segment.byterange),
      });
      if (segment.map) {
        locations.push({
          url: segment.map.resolvedUri,
          byteRange: byteRangeFromOffsetLength(segment.map.byterange),
        });
      }
    }
  }
  return locations;
}

/**
 * The live window each Representation numbered by a `SegmentTemplate@duration`
 * declares, by Representation id: `timeShiftBufferDepth`, or the time since
 * its period began where that is shorter — a channel that started less than a
 * window ago — in seconds. With no `timeShiftBufferDepth` the window is the
 * whole period so far, as mpd-parser lists it. Where a Representation spans
 * periods, the window runs from the earliest of them, as its list does.
 */
function declaredWindows(
  representations: readonly MpdRepresentationInfo[],
  now: number,
): Map<string, number> {
  const windows = new Map<string, number>();
  for (const { attributes, segmentInfo } of representations) {
    const { id, availabilityStartTime, periodStart = 0 } = attributes;
    if (
      id === undefined ||
      availabilityStartTime === undefined ||
      !segmentInfo.template?.duration ||
      segmentInfo.segmentTimeline
    ) {
      continue;
    }
    const sincePeriodStart = now / 1000 - (availabilityStartTime + periodStart);
    // A template's own depth is the one mpd-parser reads.
    const window = Math.min(
      segmentInfo.template.timeShiftBufferDepth ??
        attributes.timeShiftBufferDepth ??
        Infinity,
      sincePeriodStart,
    );
    if (!(window > 0)) continue;
    windows.set(id, Math.max(windows.get(id) ?? 0, window));
  }
  return windows;
}

/** The streams, each with the window its Representation declares, if any. */
function withDeclaredWindows(
  streams: ParsedStream[],
  windows: ReadonlyMap<string, number>,
): ParsedStream[] {
  if (!windows.size) return streams;
  return streams.map((stream) => {
    const declaredWindow = windows.get(stream.key);
    return declaredWindow === undefined
      ? stream
      : { ...stream, declaredWindow };
  });
}

/**
 * The open `S` entry that ends a Representation's `SegmentTimeline`, where
 * mpd-parser repeats it from the clock — its own conditions, `> 0` included:
 * a negative `@r`, a `$Number$` template and a `minimumUpdatePeriod`.
 */
function openTimelineEntry({
  attributes,
  segmentInfo: { template, segmentTimeline },
}: MpdRepresentationInfo) {
  // A SegmentTimeline element may hold no S at all.
  const open = segmentTimeline?.length
    ? segmentTimeline[segmentTimeline.length - 1]
    : undefined;
  const numbered = (template?.media?.indexOf("$Number$") ?? -1) > 0;
  const refreshed = (attributes.minimumUpdatePeriod ?? 0) > 0;
  if (!open || (open.r ?? 0) >= 0 || !numbered || !refreshed) return;
  return open;
}

/**
 * The MPD's availability start, in epoch seconds, where any Representation's
 * timeline ends in an open entry; `undefined` where none does. The
 * availability start is the MPD's own attribute, so every Representation
 * inherits the same one.
 */
function openTimelineStart(
  representations: readonly MpdRepresentationInfo[],
): number | undefined {
  if (!representations.some((info) => openTimelineEntry(info))) return;
  return representations.find(
    (info) => info.attributes.availabilityStartTime !== undefined,
  )?.attributes.availabilityStartTime;
}

/**
 * The streams with only the segments available at `now`, and when the first
 * segment left out becomes available — applied where the MPD has an open
 * timeline. mpd-parser repeats an open entry up to
 * `NOW + minimumUpdatePeriod`, to cover the MPD until its next refresh, so it
 * lists segments the origin does not have yet, and an elected peer fetches a
 * listed segment at once, into a 404.
 *
 * Every stream of such an MPD is trimmed: the availability start is the MPD's
 * own attribute, so one value serves them all. A duration template has
 * nothing to trim, since mpd-parser lists only segments that have ended, and
 * an explicit timeline in the same MPD loses only segments that have not
 * ended on the synchronized clock, which are not available yet — such an MPD
 * reports a `clock`, so the core synchronizes. An MPD with no open timeline
 * is not trimmed, because nothing in it lists ahead of the present: a
 * duration template lists only segments that have ended, and an explicit
 * timeline lists what the origin published.
 *
 * A segment is available once it has ended: the availability start plus its
 * presentation time, which holds the period start and the
 * `presentationTimeOffset`, plus its duration.
 */
function availableSegments(
  streams: ParsedStream[],
  start: number | undefined,
  now: number,
): { streams: ParsedStream[]; nextAvailableAt?: number } {
  if (start === undefined) return { streams };
  let nextAvailableAt = Infinity;
  const trimmed = streams.map((stream) => {
    if (!stream.segments) return stream;
    const segments = stream.segments.filter((segment) => {
      const availableAt =
        (start + (segment.presentationTime ?? 0) + segment.duration) * 1000;
      if (availableAt <= now) return true;
      nextAvailableAt = Math.min(nextAvailableAt, availableAt);
      return false;
    });
    return segments.length === stream.segments.length
      ? stream
      : { ...stream, segments };
  });
  return Number.isFinite(nextAvailableAt)
    ? { streams: trimmed, nextAvailableAt }
    : { streams: trimmed };
}

/**
 * How the segment list of a live MPD depends on the clock, or `undefined`
 * where it does not. mpd-parser computes two kinds of list from the present
 * rather than reading them off the MPD: a `SegmentTemplate@duration`, whose
 * window runs from `timeShiftBufferDepth` ago to the last segment that has
 * ended, and a `SegmentTimeline` that ends in an open `S@r` < 0, which
 * repeats up to the present — the latter only where the template numbers
 * segments and the MPD is refreshed (`$Number$`, `minimumUpdatePeriod`), as
 * mpd-parser computes it from the clock only then. Both change as time
 * passes with no new MPD, and both are only as right as the clock: see
 * specs/manifest-registry.md, "Segments computed from the clock".
 *
 * @param openTimelineChangeAt - When the next segment of an open timeline
 * becomes available, where the list left one out.
 */
function clockOf(
  representations: readonly MpdRepresentationInfo[],
  mpd: Element,
  url: string,
  now: number,
  openTimelineChangeAt: number | undefined,
): ManifestClock | undefined {
  let dependsOnClock = false;
  let nextChangeAt = Infinity;
  for (const info of representations) {
    const { attributes, segmentInfo } = info;
    const { template, segmentTimeline } = segmentInfo;
    if (segmentTimeline) {
      const open = openTimelineEntry(info);
      if (!open) continue;
      dependsOnClock = true;
      // The open entry gains a repeat each time one of its durations passes.
      const seconds = (open.d ?? 0) / (template?.timescale ?? 1);
      const next =
        openTimelineChangeAt ?? (seconds > 0 ? now + seconds * 1000 : Infinity);
      nextChangeAt = Math.min(nextChangeAt, next);
      continue;
    }
    if (!template?.duration) continue;
    dependsOnClock = true;
    const change = nextNumberedChange(
      // A template's own depth is the one mpd-parser reads.
      { ...attributes, ...template },
      template.duration / (template.timescale ?? 1),
      template.endNumber,
      now,
    );
    if (change !== undefined) nextChangeAt = Math.min(nextChangeAt, change);
  }
  if (!dependsOnClock) return undefined;

  return {
    utcTiming: readUtcTiming(mpd, url),
    nextChangeAt: Number.isFinite(nextChangeAt) ? nextChangeAt : undefined,
  };
}

/**
 * When a numbered template's list next changes, by mpd-parser's own
 * arithmetic (`segmentRange.dynamic`): a segment joins when the time since the
 * period began crosses a multiple of the segment duration, and one leaves when
 * that time less `timeShiftBufferDepth` does. An `endNumber` stops the list
 * growing. `segment` is the segment duration in seconds. `undefined` without
 * an availability start, which a live MPD must have.
 */
function nextNumberedChange(
  attributes: MpdRepresentationInfo["attributes"],
  segment: number,
  endNumber: string | undefined,
  now: number,
): number | undefined {
  const { availabilityStartTime, periodStart = 0 } = attributes;
  if (availabilityStartTime === undefined) return;
  const periodStartSeconds = availabilityStartTime + periodStart;
  const elapsed = now / 1000 - periodStartSeconds;
  const nextBoundary = (time: number) =>
    (Math.floor(time / segment) + 1) * segment;

  const changes: number[] = [];
  if (endNumberOf(endNumber) === undefined) {
    changes.push(nextBoundary(elapsed));
  }
  const depth = attributes.timeShiftBufferDepth;
  if (depth !== undefined && Number.isFinite(depth)) {
    changes.push(nextBoundary(elapsed - depth) + depth);
  }
  if (!changes.length) return;
  return (periodStartSeconds + Math.min(...changes)) * 1000;
}

/**
 * The `UTCTiming` schemes a browser can use, by `schemeIdUri`. The NTP ones
 * need a socket a page does not have, and are left out.
 */
const UTC_TIMING_SCHEME =
  /^urn:mpeg:dash:utc:(http-head|http-xsdate|http-iso|direct):(2012|2014)$/;

/**
 * Every `UTCTiming` element of the MPD a browser can use, in document order,
 * which is the MPD's order of preference. An HTTP scheme's value may list
 * several servers, separated by white space; each is a source of its own.
 * mpd-parser's `parseUTCTiming` is not used: it reads only the first element,
 * throws on the NTP schemes, and parses the document again.
 */
function readUtcTiming(mpd: Element, url: string): UtcTimingSource[] {
  const sources: UtcTimingSource[] = [];
  for (const element of childElementsOf(mpd)) {
    if (element.localName !== "UTCTiming") continue;
    const scheme = UTC_TIMING_SCHEME.exec(
      element.getAttribute("schemeIdUri") ?? "",
    )?.[1];
    const value = element.getAttribute("value")?.trim();
    if (!scheme || !value) continue;
    if (scheme === "direct") {
      const time = parseUtcTime(value);
      if (!Number.isNaN(time)) sources.push({ method: "direct", time });
      continue;
    }
    const method = scheme === "http-head" ? "head" : "get";
    for (const server of value.split(/\s+/)) {
      sources.push({ method, url: resolveUrl(server, url) });
    }
  }
  return sources;
}

function videoProperties(a: MpdPlaylist["attributes"]): StreamProperties {
  return videoStreamProperties({
    bandwidth: a.BANDWIDTH,
    codecs: a.CODECS,
    width: a.RESOLUTION?.width,
    height: a.RESOLUTION?.height,
    frameRate: a["FRAME-RATE"],
  });
}

/**
 * Where the period that starts at a given time ends: at its
 * `Period@duration`, or at the start of the next period the MPD lists,
 * whichever comes first; nowhere for a last period with no duration.
 */
function periodEnds(
  representations: readonly MpdRepresentationInfo[],
): (periodStart: number) => number | undefined {
  const durations = new Map<number, number>();
  for (const { attributes } of representations) {
    const { periodStart = 0, periodDuration } = attributes;
    if (periodDuration !== undefined) {
      durations.set(periodStart, periodDuration);
    }
  }
  const starts = Array.from(
    new Set(representations.map((info) => info.attributes.periodStart ?? 0)),
  ).sort((a, b) => a - b);
  return (periodStart) => {
    const next = starts.find((start) => start > periodStart);
    const duration = durations.get(periodStart);
    const own = duration === undefined ? undefined : periodStart + duration;
    if (next === undefined) return own;
    return own === undefined ? next : Math.min(next, own);
  };
}

/**
 * How close to a period boundary, in seconds, a segment's start or end counts
 * as on it: 0.1 ms. mpd-parser computes a segment's start from the period
 * start and the timescale, and `Period@start` is parsed apart, so a segment
 * that starts at the next period's start can land a few float steps below
 * it. No real segment is this short.
 */
const PERIOD_BOUNDARY_TOLERANCE = 0.0001;

function toStream(
  playlist: MpdPlaylist,
  type: StreamType,
  isLive: boolean,
  periodEndOf: (periodStart: number) => number | undefined,
  properties: (a: MpdPlaylist["attributes"]) => StreamProperties,
): ParsedStream {
  const { sidx } = playlist;
  const indexSource: SegmentIndexSource = sidx
    ? {
        kind: "external",
        url: sidx.resolvedUri,
        byteRange: byteRangeFromOffsetLength(sidx.byterange) ?? {
          start: 0,
          end: 0,
        },
        // Where the period this index lays out from begins. The parser
        // carries it on the index only when the MPD gives a duration to work
        // from — a live `SegmentBase` stream gives none — while the playlist
        // carries it always. Getting it wrong shifts every segment of the
        // period on the presentation timeline, and a DASH segment's external
        // ID is that timeline: see specs/segment-identity.md.
        periodStart: sidx.timeline ?? playlist.timeline,
      }
    : { kind: "manifest" };

  // Each segment is clipped to its period. mpd-parser lists a live period's
  // numbered segments up to the present, past the period's end, until
  // `withPeriodEnds` ends them, and gives the last one inside it its full
  // template duration; and a period's first segment may start before the
  // period (`S@t` below `presentationTimeOffset`). Outside its period a
  // segment overlaps the neighbouring period's segments and would take their
  // IDs where one Representation spans both, and only its true length inside
  // the period decides whether it has an ID of its own. A segment wholly
  // outside is not media of the stream, and is left out. See
  // specs/segment-identity.md.
  const segments: ParsedSegment[] = [];
  for (const s of playlist.segments) {
    // mpd-parser gives the whole file of a `SegmentBase` stream with no index
    // range no period start: there is nothing to clip it to.
    const periodStart = Number.isFinite(s.timeline) ? s.timeline : undefined;
    if (
      periodStart !== undefined &&
      s.presentationTime + s.duration <= periodStart + PERIOD_BOUNDARY_TOLERANCE
    ) {
      continue;
    }
    const start =
      periodStart === undefined
        ? s.presentationTime
        : Math.max(s.presentationTime, periodStart);
    const periodEnd =
      periodStart === undefined ? undefined : periodEndOf(periodStart);
    if (
      periodEnd !== undefined &&
      start >= periodEnd - PERIOD_BOUNDARY_TOLERANCE
    ) {
      continue;
    }
    let { duration } = s;
    if (start > s.presentationTime) duration -= start - s.presentationTime;
    if (periodEnd !== undefined) {
      duration = Math.min(duration, periodEnd - start);
    }
    segments.push({
      url: s.resolvedUri,
      byteRange: byteRangeFromOffsetLength(s.byterange),
      duration,
      sequence: s.number,
      presentationTime: start,
      dash: periodStart === undefined ? undefined : { periodStart },
    });
  }

  // A SegmentBase representation lists no segments; its init segment hangs
  // off the index reference instead. A representation spanning periods lists
  // one per period.
  // A SegmentTemplate hands every segment of a period the same map object, so
  // the Set leaves one per period; a SegmentList builds one per segment, which
  // the key-level dedup below still collapses.
  const refs = new Set(
    playlist.segments.length
      ? playlist.segments.map((s) => s.map)
      : [sidx?.map],
  );
  const initSegments: ParsedInitSegment[] = [];
  for (const map of refs) {
    if (!map) continue;
    initSegments.push({
      url: map.resolvedUri,
      byteRange: byteRangeFromOffsetLength(map.byterange),
    });
  }

  return {
    // The representation id is the only stable per-stream name an MPD offers.
    key: playlist.attributes.NAME ?? playlist.resolvedUri,
    type,
    // The same id in every period is one stream, as mpd-parser merges it. An
    // MPD with no ids is invalid, and its stream stays anonymous.
    streamId:
      playlist.attributes.NAME === undefined
        ? undefined
        : `${type}-${playlist.attributes.NAME}`,
    properties: properties(playlist.attributes),
    // A `SegmentBase` representation lists none, and says nothing about the
    // ones its index holds: an empty list would be read as "these are all the
    // segments there are" and take away what the index gave, on every refresh
    // of a live presentation and on any re-parse of a static one.
    segments:
      segments.length === 0 && indexSource.kind === "external"
        ? undefined
        : segments,
    initSegments: distinctInitSegments(initSegments),
    indexSource,
    isLive,
  };
}

/**
 * Channel count per audio Representation id, from `AudioChannelConfiguration`
 * on the Representation or, failing that, its AdaptationSet. Only the MPEG
 * scheme (`urn:mpeg:dash:23003:3:audio_channel_configuration:2011`), whose
 * value is a plain count, is read; vendor schemes encode channel masks and are
 * left undefined rather than guessed.
 *
 * Trick-mode Representations are those carrying the DASH-IF trick-mode
 * descriptor (`http://dashif.org/guidelines/trickmode`) as an
 * `EssentialProperty` or a `SupplementalProperty`, on the Representation or
 * on its AdaptationSet — a descriptor may sit at either level. The descriptor
 * names the set it plays alongside; what carries it is never played at
 * normal speed.
 *
 * Read off the `MPD` element mpd-parser's DOM step hands back — the element,
 * not the document around it — for what the tokenizer's summary leaves out.
 */
function readMpd(mpd: Element): {
  isLive: boolean;
  channelsByRepresentation: Map<string, number>;
  trickModeRepresentations: Set<string>;
} {
  const result = new Map<string, number>();
  const trickModeRepresentations = new Set<string>();

  // `type="dynamic"` is authoritative for live. Read off the element itself,
  // so neither the length of its opening tag nor a change in how the
  // tokenizer summarises the document can hide it.
  const isLive = mpd.getAttribute("type") === "dynamic";

  // Array.from: DOM collections are not iterable under the ES2015 lib target.
  for (const set of Array.from(mpd.getElementsByTagName("AdaptationSet"))) {
    const setChannels = channelCountOf(set);
    const setTrickMode = hasTrickModeDescriptor(set);
    for (const representation of Array.from(
      set.getElementsByTagName("Representation"),
    )) {
      const id = representation.getAttribute("id");
      if (!id) continue;
      if (setTrickMode || hasTrickModeDescriptor(representation)) {
        trickModeRepresentations.add(id);
      }
      const channels = channelCountOf(representation) ?? setChannels;
      if (channels !== undefined) result.set(id, channels);
    }
  }
  return {
    isLive,
    channelsByRepresentation: result,
    trickModeRepresentations,
  };
}

const MPEG_CHANNEL_SCHEME = "23003:3:audio_channel_configuration";
const TRICK_MODE_SCHEME = "http://dashif.org/guidelines/trickmode";

function hasTrickModeDescriptor(element: Element): boolean {
  for (const descriptor of childElementsOf(element)) {
    if (
      descriptor.localName !== "EssentialProperty" &&
      descriptor.localName !== "SupplementalProperty"
    ) {
      continue;
    }
    if (descriptor.getAttribute("schemeIdUri") === TRICK_MODE_SCHEME) {
      return true;
    }
  }
  return false;
}

function channelCountOf(element: Element): number | undefined {
  for (const config of childElementsOf(element)) {
    if (config.localName !== "AudioChannelConfiguration") continue;
    if (
      !(config.getAttribute("schemeIdUri") ?? "").includes(MPEG_CHANNEL_SCHEME)
    ) {
      continue;
    }
    const value = Number(config.getAttribute("value"));
    if (Number.isInteger(value) && value > 0) return value;
  }
  return undefined;
}

/**
 * The child elements of a node. `instanceof Element` is no help: the DOM here
 * is whatever `mpd-parser` resolved — xmldom under Node — whose classes are
 * not the global ones, so an element is recognised by its node type, as
 * mpd-parser recognises its own.
 */
function childElementsOf(parent: Element): Element[] {
  const ELEMENT_NODE = 1;
  const elements: Element[] = [];
  for (const child of Array.from(parent.childNodes)) {
    if (child.nodeType === ELEMENT_NODE) elements.push(child as Element);
  }
  return elements;
}

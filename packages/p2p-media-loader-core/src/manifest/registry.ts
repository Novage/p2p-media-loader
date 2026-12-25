import debug from "debug";
import type {
  ByteRange,
  ManifestStreamInfo,
  SegmentFilterContext,
  StreamProperties,
  StreamType,
} from "../types.js";
import type {
  ParsedInitSegment,
  ParsedManifest,
  ParsedSegment,
  ParsedStream,
  SegmentIndexSource,
  SegmentLocation,
} from "./types.js";
import {
  distinctInitSegments,
  fileOfSegmentKey,
  normalizeUrl,
  rangeCovers,
  segmentKey,
  stripQuery,
} from "./url-key.js";
import type { SidxBox } from "./mp4-sidx.js";
import { diagnostics } from "../diagnostics.js";

/**
 * The manifest-derived registry: every stream and segment the core knows,
 * as read from the manifests the player fetched. See
 * specs/manifest-registry.md.
 *
 * Everything here is interpretation, and interpretation belongs to the core:
 * canonical identity, the stable timeline, live detection.
 */

type RegistrySegment = {
  readonly key: string;
  readonly url: string;
  readonly byteRange?: ByteRange;
  /** Canonical identity: HLS media sequence; DASH presentation time in 100 ms units. */
  readonly externalId: number;
  readonly startTime: number;
  readonly endTime: number;
  /**
   * False for a segment the `segmentFilter` keeps off P2P. It is part of the
   * stream all the same — its timeline, its live window, its segment count —
   * but the core does not take it into its streams: the player loads it over
   * HTTP.
   */
  readonly shared: boolean;
  /**
   * HLS: the initialization segment that applies to it. A delta update that
   * leaves the segment out leaves its `EXT-X-MAP` out too.
   */
  readonly initSegment?: ParsedInitSegment;
};

export type RegistryStream = {
  readonly key: string;
  readonly type: StreamType;
  readonly properties: StreamProperties;
  /**
   * The stream's default ID: the one the manifest that declared it gave it
   * (`main0`, `main-<@id>`), or its type alone (`main`) for a media playlist
   * that reached the registry without the master that names it. See
   * specs/segment-identity.md.
   */
  readonly streamId: string;
  /** HLS: the stream's index among its master's streams of its type. */
  readonly index?: number;
  /**
   * The manifest that declared the stream, as a `streamIdBuilder` sees it.
   * Absent for a stream no manifest declared.
   */
  readonly manifest?: {
    readonly url: string;
    readonly text: string;
    readonly streams: readonly ManifestStreamInfo[];
  };
  /**
   * Whether a manifest ever told this stream apart from another. False for a
   * media playlist that reached the registry without the master that names
   * it: its ID is the one every such stream gets, so it can only be shared
   * where it is the only stream of its type. See specs/segment-identity.md.
   */
  readonly identified: boolean;
  readonly indexSource: SegmentIndexSource;
  /**
   * Every initialization segment the stream's manifest lists. More than one
   * where its media changes mid-stream — an HLS discontinuity with a new
   * `EXT-X-MAP`, a DASH period boundary — and replaced wholesale by each
   * parse, so one that has rolled out of the window is not kept.
   */
  readonly initSegments: readonly { url: string; byteRange?: ByteRange }[];
  readonly isLive?: boolean;
  /** The live window the stream's manifest declares; see `ParsedStream`. */
  readonly declaredWindow?: number;
  readonly segments: ReadonlyMap<string, RegistrySegment>;
};

type MutableStream = Omit<RegistryStream, "segments" | "initSegments"> & {
  initSegments: RegistryStream["initSegments"];
  segments: Map<string, RegistrySegment>;
  /** HLS without PDT: start time of every sequence number laid out so far. */
  timeline: Map<number, number>;
  /**
   * DASH segments the latest parse listed and the stream does not share, by
   * segment key: too short to have an ID of their own (see `sharesId`).
   */
  unshared: Set<string>;
};

/** One per stream the manifest listed segments for, changed or not. */
export type RegistryUpdate = {
  readonly streamKey: string;
  readonly type: StreamType;
  readonly isLive: boolean;
  /** Bounds of the listed segments on the stream's manifest timeline. */
  readonly start: number;
  readonly end: number;
  readonly segmentCount: number;
  /** The live window the stream's manifest declares; see `ParsedStream`. */
  readonly declaredWindow?: number;
  readonly added: number;
  readonly removed: number;
};

/** What one manifest did to the registry. */
export type RegistryApplyResult = {
  readonly updates: RegistryUpdate[];
  /**
   * Media playlists this manifest carried that registered nothing, by key:
   * a master named each as carrying no video or audio.
   */
  readonly ignored: string[];
};

/** The name the MPD's segments outside any stream are kept under. */
const MPD_KEY = "MPD";

/**
 * Segments outside any stream, as one manifest lists them: ranges of a file
 * by segment key, and whole files by normalized URL. A whole file stands for
 * every range of it, which is how a request for a range of a `SegmentBase`
 * file is known though the core never reads that file's index.
 */
type NonStreamSegments = {
  readonly ranges: ReadonlySet<string>;
  readonly files: ReadonlySet<string>;
};

function nonStreamSegmentsOf(
  locations: readonly SegmentLocation[],
): NonStreamSegments {
  const ranges = new Set<string>();
  const files = new Set<string>();
  for (const { url, byteRange } of locations) {
    if (byteRange) ranges.add(segmentKey(url, byteRange));
    else files.add(normalizeUrl(url));
  }
  return { ranges, files };
}

export class ManifestRegistry {
  private readonly streams = new Map<string, MutableStream>();
  private readonly logger = debug("p2pml-core:registry");

  /**
   * @param segmentFilter - Decides whether a segment is shared, each time a
   * manifest lists it; a segment it keeps off P2P is passed through. The core
   * passes the stream type's `segmentFilter`.
   */
  constructor(
    private readonly segmentFilter?: (context: SegmentFilterContext) => boolean,
  ) {}
  /**
   * Playlists a master named as carrying no video or audio — subtitle
   * renditions, I-frame playlists — by URL with the query stripped. A media
   * playlist arriving at one is not a stream; see `resolveStreamKey`.
   */
  private readonly excludedPlaylists = new Set<string>();
  /**
   * The segments the manifests list outside any stream, by segment key, for
   * each manifest that lists them: an HLS playlist that is no stream under
   * its URL with the query stripped, and the MPD under `MPD_KEY`, since a
   * core plays one presentation. Each parse replaces its manifest's set, so
   * a live list keeps to its window.
   */
  private readonly nonStreamSegments = new Map<string, NonStreamSegments>();

  getStreams(): readonly RegistryStream[] {
    return Array.from(this.streams.values());
  }

  hasStreams(): boolean {
    return this.streams.size > 0;
  }

  getStream(key: string): RegistryStream | undefined {
    return this.streams.get(key);
  }

  /** Every stream as it now stands, for a caller that needs the whole picture. */
  describeAll(): RegistryUpdate[] {
    return this.getStreams().map(describe);
  }

  /**
   * Applies one parsed manifest. Idempotent: re-applying an unchanged
   * manifest changes nothing and reports no updates.
   *
   * @param text - The manifest as fetched, which a `streamIdBuilder` reads
   * for a stream this manifest declares.
   */
  apply(manifest: ParsedManifest, text = ""): RegistryApplyResult {
    const updates: RegistryUpdate[] = [];
    const ignored: string[] = [];
    // Every master's word is kept: a player that chose a subtitle track keeps
    // refreshing its playlist under the name the master it read gave it,
    // whatever a re-fetched master calls it now. The set grows by one name
    // per excluded playlist per master refresh under rotated paths, which is
    // the growth the registry already accepts for the streams themselves.
    for (const url of manifest.excludedPlaylists ?? []) {
      this.excludedPlaylists.add(stripQuery(url));
    }
    if (manifest.nonStreamSegments) {
      this.nonStreamSegments.set(
        MPD_KEY,
        nonStreamSegmentsOf(manifest.nonStreamSegments),
      );
    }
    // What a `streamIdBuilder` sees of the manifest that declared a stream.
    // Only a refresh that registers a new stream needs it, so it is built for
    // the first stream this manifest registers, if any.
    let declaration: RegistryStream["manifest"];
    const declarationOf = () =>
      (declaration ??= {
        url: manifest.requestedUrl ?? manifest.url,
        text,
        streams: manifest.streams.map((s) => ({
          runtimeId: s.key,
          streamType: s.type,
          defaultStreamId: s.streamId ?? s.type,
          index: s.index,
          properties: s.properties,
        })),
      });

    for (const parsed of manifest.streams) {
      const key = this.resolveStreamKey(parsed, manifest);
      if (key === undefined) {
        ignored.push(parsed.key);
        this.nonStreamSegments.set(
          stripQuery(parsed.key),
          nonStreamSegmentsOf([
            ...(parsed.segments ?? []),
            ...(parsed.initSegments ?? []),
          ]),
        );
        continue;
      }
      const stream = this.upsertStream(key, parsed, declarationOf);
      if (!parsed.segments) {
        // A stream whose segments live in an external index is still reported
        // — how live it is, and what it holds so far — so a caller learns of
        // a presentation it has to place before the index has been read. Its
        // segments are not touched: they are the index's, not this
        // manifest's, and a refresh listing none of them means only that the
        // manifest never lists them.
        if (stream.indexSource.kind === "external") {
          updates.push(describe(stream));
        }
        continue;
      }

      updates.push(
        this.applySegments(
          stream,
          parsed.segments,
          manifest.protocol,
          parsed.skippedSegments,
        ),
      );
    }

    return { updates, ignored };
  }

  /**
   * Whether this key is the initialization segment of a registered stream.
   *
   * Asked rather than remembered: an initialization segment rotates on a
   * discontinuity, a new period or an ad break, and the registry holds the
   * one a stream currently declares. A core that instead kept every key it
   * had ever seen would grow for the life of a live session and go on
   * recognising URLs no stream declares any more.
   */
  isInitSegment(key: string): boolean {
    for (const stream of this.streams.values()) {
      for (const initSegment of stream.initSegments) {
        if (segmentKey(initSegment.url, initSegment.byteRange) === key) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Whether this key is a segment the core recognises and does not share,
   * so that a request for it passes through without a registry miss, like
   * one for an initialization segment. Three kinds: a segment a manifest lists
   * outside any stream — of a subtitle or I-frame playlist, or of a DASH text
   * AdaptationSet or trick-mode Representation — a DASH segment of a stream
   * that is too short for an ID of its own (`sharesId`), and a segment the
   * `segmentFilter` keeps off P2P. See specs/manifest-registry.md.
   */
  isPassThroughSegment(key: string): boolean {
    const file = fileOfSegmentKey(key);
    for (const { ranges, files } of this.nonStreamSegments.values()) {
      if (ranges.has(key) || files.has(file)) return true;
    }
    for (const stream of this.streams.values()) {
      if (
        stream.unshared.has(key) ||
        stream.segments.get(key)?.shared === false
      ) {
        return true;
      }
    }
    return false;
  }

  /** Streams whose external index a request for this URL and range would fetch. */
  streamsAwaitingIndex(
    url: string,
    byteRange: ByteRange | undefined,
  ): RegistryStream[] {
    const wanted = normalizeUrl(url);
    const result: RegistryStream[] = [];
    for (const stream of this.streams.values()) {
      const source = stream.indexSource;
      if (source.kind !== "external") continue;
      if (normalizeUrl(source.url) !== wanted) continue;
      if (!rangeCovers(byteRange, source.byteRange)) continue;
      result.push(stream);
    }
    return result;
  }

  /**
   * Lays a stream's segments out from its `sidx` box the way ISO BMFF defines
   * it, which is the layout the player requests: the first subsegment starts
   * `firstOffset` bytes after the end of the `sidx` box itself — not after the
   * declared index range, which may hold further boxes — and the rest follow
   * each other. Presentation time accumulates from the period start in the
   * box's timescale. References to further index boxes are not followed.
   */
  resolveExternalIndex(
    url: string,
    byteRange: ByteRange | undefined,
    sidx: SidxBox,
  ): RegistryUpdate[] {
    const updates: RegistryUpdate[] = [];
    for (const stream of this.streamsAwaitingIndex(url, byteRange)) {
      const source = stream.indexSource;
      if (source.kind !== "external") continue;

      const segments: ParsedSegment[] = [];
      // The box was found at `boxOffset` within a response that began at the
      // requested range's start, so this is its position in the file.
      const boxEnd = (byteRange?.start ?? 0) + sidx.boxOffset + sidx.boxSize;
      let start = boxEnd + sidx.firstOffset;
      // From the start of the period, by accumulated duration. Neither the
      // box's earliest presentation time nor the MPD's presentation time
      // offset is applied; that is an identity decision, recorded in
      // specs/segment-identity.md, and changing it is a protocol bump.
      let presentationTime = source.periodStart;
      const dash = { periodStart: source.periodStart };
      for (const reference of sidx.references) {
        const duration = reference.subsegmentDuration / sidx.timescale;
        // A reference to a subordinate index is not a segment, but its bytes
        // and its span sit between the segments around it all the same.
        if (reference.referenceType === 1) {
          start += reference.referencedSize;
          presentationTime += duration;
          continue;
        }
        segments.push({
          url: source.url,
          byteRange: { start, end: start + reference.referencedSize - 1 },
          duration,
          sequence: segments.length,
          presentationTime,
          dash,
        });
        start += reference.referencedSize;
        presentationTime += duration;
      }

      const mutable = this.streams.get(stream.key);
      if (!mutable) continue;
      updates.push(this.applySegments(mutable, segments, "dash"));
    }
    return updates;
  }

  private upsertStream(
    key: string,
    parsed: ParsedStream,
    declarationOf: () => RegistryStream["manifest"],
  ): MutableStream {
    const existing = this.streams.get(key);

    // The first manifest to register a stream decides its identity and its
    // type, and nothing changes them afterwards: a stream's identity is its
    // swarm, and a live packager republishing its master with a variant
    // added or removed would otherwise move a playing stream to a swarm with
    // no peers in it. A media playlist processed before its master
    // registers an anonymous stream, and the master arriving later does not
    // identify it: no player produces that order (the master is the first
    // manifest a player fetches, and the adapters are in the path from the
    // start), and it is not supported. See specs/manifest-registry.md.
    const carriesIdentity = !existing;
    // Only a manifest that declares the stream among others gives it an ID.
    const declared = parsed.streamId !== undefined;
    const declaration =
      carriesIdentity && declared ? declarationOf() : undefined;

    const stream: MutableStream = {
      key,
      type: existing?.type ?? parsed.type,
      properties: carriesIdentity ? parsed.properties : existing.properties,
      streamId: carriesIdentity
        ? (parsed.streamId ?? parsed.type)
        : existing.streamId,
      index: carriesIdentity ? parsed.index : existing.index,
      manifest: carriesIdentity ? declaration : existing.manifest,
      identified: carriesIdentity ? declared : existing.identified,
      indexSource: parsed.indexSource,
      initSegments: parsed.initSegments?.length
        ? parsed.initSegments
        : (existing?.initSegments ?? []),
      isLive: parsed.isLive ?? existing?.isLive,
      // Each parse that lists segments says it afresh; one that lists none —
      // a master, or a `SegmentBase` stream before its index — leaves it.
      declaredWindow: parsed.segments
        ? parsed.declaredWindow
        : existing?.declaredWindow,
      segments: existing?.segments ?? new Map<string, RegistrySegment>(),
      timeline: existing?.timeline ?? new Map<number, number>(),
      unshared: existing?.unshared ?? new Set<string>(),
    };
    this.streams.set(key, stream);
    return stream;
  }

  /**
   * An HLS media playlist is matched to the stream its master declared by
   * URL, tolerating a differing query string (signed tokens rotate) and a
   * redirect (the master named what was asked for, not where the response
   * came from). No match means a media playlist loaded directly, which is a
   * single anonymous stream.
   *
   * A match by URL with the query stripped is taken only where one declared
   * stream matches: a master that tells its variants apart by query string
   * alone leaves every one of them matching, and attaching the playlist to
   * whichever came first would register one rendition's segments under
   * another's identity — peers would then serve the wrong bytes by sequence
   * number. The playlist is an anonymous stream instead, shared only if it is
   * alone of its type. An anonymous stream already registered at the same
   * stripped URL is that stream on its next load, whatever token it carries;
   * counted among the matches, it would make every load ambiguous and leave
   * a stream behind on each one.
   *
   * An unmatched playlist is known by what was asked for rather than by where
   * the response came from: a CDN that answers each request from somewhere
   * else would otherwise leave a new stream behind on every refresh.
   *
   * A media playlist a master named as a subtitle rendition or an I-frame
   * playlist is not a stream of this presentation, and resolves to no key:
   * registered anonymously, its WebVTT segments would answer segment lookups.
   * Only a playlist no stream claims by its exact URL — a master naming one
   * URL as both a variant and a subtitle is malformed, and the variant it
   * declared keeps it. Query aside, though, an excluded name is never matched
   * to a declared stream: the playlist could as well be the rendition's, and
   * attaching it would put WebVTT segments under a video stream's identity.
   * That ignores a variant's own refresh under a rotated token too, for the
   * one master that tells its variant from its subtitles by query alone.
   */
  private resolveStreamKey(
    parsed: ParsedStream,
    manifest: ParsedManifest,
  ): string | undefined {
    if (this.streams.has(parsed.key)) return parsed.key;
    if (manifest.protocol !== "hls") return parsed.key;
    if (!parsed.segments) return this.resolveDeclaredKey(parsed, manifest);

    // The playlist is its own stream's key, so the URL asked for is the only
    // other name it can be known by.
    const requested =
      parsed.key === manifest.url ? manifest.requestedUrl : undefined;
    if (requested !== undefined && this.streams.has(requested)) {
      return requested;
    }

    const names = [parsed.key, requested]
      .filter((name): name is string => name !== undefined)
      .map(stripQuery);
    for (const wanted of names) {
      if (this.excludedPlaylists.has(wanted)) continue;
      const declared: string[] = [];
      let anonymous: string | undefined;
      for (const [key, stream] of this.streams) {
        if (stripQuery(key) !== wanted) continue;
        if (stream.identified) declared.push(key);
        else anonymous ??= key;
      }
      if (declared.length === 1) return declared[0];
      if (anonymous !== undefined) return anonymous;
    }
    if (names.some((name) => this.excludedPlaylists.has(name))) {
      return undefined;
    }
    return requested ?? parsed.key;
  }

  /**
   * A stream a master declares under a URL a registered stream already has,
   * query aside, is that stream: a media playlist loaded first under one
   * token and named by the master under another, or a master re-fetched
   * with its playlist tokens rotated. Registered beside it, the master's
   * stream would take the playlist's next refresh and leave the first behind
   * with a stale segment set and no P2P. Only a sole such stream, and only
   * where the master declares one stream at that URL: a master telling its
   * variants apart by query alone cannot say which of them a stream was. An
   * identified stream keeps the identity its first master gave it.
   */
  private resolveDeclaredKey(
    parsed: ParsedStream,
    manifest: ParsedManifest,
  ): string {
    const wanted = stripQuery(parsed.key);
    const declaredHere = manifest.streams.filter(
      (s) => stripQuery(s.key) === wanted,
    );
    if (declaredHere.length !== 1) return parsed.key;

    let match: string | undefined;
    for (const key of this.streams.keys()) {
      if (stripQuery(key) !== wanted) continue;
      if (match !== undefined) return parsed.key;
      match = key;
    }
    return match ?? parsed.key;
  }

  private applySegments(
    stream: MutableStream,
    segments: readonly ParsedSegment[] = [],
    protocol: ParsedManifest["protocol"],
    skippedSegments = 0,
  ): RegistryUpdate {
    const next = new Map<string, RegistrySegment>();
    // The `EXT-X-MAP` in effect, for the segments listed without one.
    let initSegment: ParsedInitSegment | undefined;
    if (skippedSegments > 0 && segments.length) {
      initSegment = this.keepSkipped(
        stream,
        segments[0].sequence,
        skippedSegments,
        next,
      );
    }
    const unshared = new Set<string>();
    const times = this.layoutTimeline(stream, segments, protocol);

    segments.forEach((s, i) => {
      const key = segmentKey(s.url, s.byteRange);
      if (protocol === "dash" && !sharesId(s)) {
        if (!stream.unshared.has(key) && !unshared.has(key)) {
          diagnostics?.count("Segment:unshared-too-short");
        }
        unshared.add(key);
        next.delete(key);
        return;
      }
      if (unshared.has(key)) return;
      initSegment = s.initSegment ?? initSegment;
      const startTime = times[i];
      const endTime = startTime + s.duration;
      // A key listed twice is shared only if no listing keeps it off P2P;
      // its last listing is where it sits.
      const listedOff = next.get(key)?.shared === false;
      const noted = listedOff || stream.segments.get(key)?.shared === false;
      const passes = this.passesFilter(stream, s, noted, startTime, endTime);
      next.set(key, {
        key,
        url: s.url,
        byteRange: s.byteRange,
        externalId: externalIdOf(s, protocol),
        startTime,
        endTime,
        shared: passes && !listedOff,
        initSegment,
      });
    });
    if (skippedSegments > 0) {
      // Segments share the object of the map that applies to them, so a set
      // leaves only a few to compare by key.
      const inEffect = new Set<ParsedInitSegment>();
      for (const segment of next.values()) {
        if (segment.initSegment) inEffect.add(segment.initSegment);
      }
      stream.initSegments = distinctInitSegments(Array.from(inEffect));
    }

    // Every segment of a stream has an ID of its own: the store and the
    // peers know a segment by it, so a repeat is a defect in how IDs are
    // made. Reported when one of the two is new, once, since a live refresh
    // lists the same segments again and again. Only while the ledger records:
    // the bundles, where it is compiled out, leave the whole check out.
    if (diagnostics?.isOn()) {
      const owners = new Map<number, string>();
      for (const [key, segment] of next) {
        const owner = owners.get(segment.externalId);
        if (owner === undefined) {
          owners.set(segment.externalId, key);
        } else if (!stream.segments.has(key) || !stream.segments.has(owner)) {
          diagnostics.anomaly(
            `Registry segments ${shortKey(owner)} and ${shortKey(key)} of stream ${shortKey(stream.key)} share ID ${segment.externalId}`,
          );
        }
      }
    }

    let added = 0;
    let removed = 0;
    for (const key of stream.segments.keys()) {
      if (!next.has(key)) removed++;
    }
    for (const key of next.keys()) {
      if (!stream.segments.has(key)) added++;
    }
    // Filled anew, so the segments are in the playlist's order also where a
    // new one goes before one already held.
    stream.segments.clear();
    for (const [key, segment] of next) stream.segments.set(key, segment);
    // Like the segment list, the parse that lists them says them afresh.
    stream.unshared = unshared;

    return { ...describe(stream), added, removed };
  }

  /**
   * Puts into `next` the segments a delta update skips and the stream holds,
   * as an earlier playlist listed them. One that is not held stays missing
   * until a whole playlist lists it: the player does not know it either.
   *
   * @returns The initialization segment in effect just before the first
   * listed segment.
   */
  private keepSkipped(
    stream: MutableStream,
    firstListed: number,
    skippedSegments: number,
    next: Map<string, RegistrySegment>,
  ): ParsedInitSegment | undefined {
    let initSegment: ParsedInitSegment | undefined;
    for (const [key, segment] of stream.segments) {
      if (segment.externalId >= firstListed) continue;
      ({ initSegment } = segment);
      if (segment.externalId >= firstListed - skippedSegments) {
        next.set(key, segment);
      }
    }
    diagnostics?.count(
      next.size === skippedSegments
        ? "ManifestParse:delta-merged"
        : "ManifestParse:delta-incomplete",
    );
    return initSegment;
  }

  /**
   * Whether the integrator's filter lets a segment be shared. It is asked
   * each time a manifest lists the segment, and decides from the segment
   * alone. A throw keeps the segment off P2P: a bug in the filter must not
   * stop the manifest from being read. The counters and the log note a
   * segment once, when it first goes off P2P.
   */
  private passesFilter(
    stream: MutableStream,
    s: ParsedSegment,
    noted: boolean,
    startTime: number,
    endTime: number,
  ): boolean {
    if (!this.segmentFilter) return true;
    try {
      const shared = this.segmentFilter({
        streamType: stream.type,
        runtimeId: stream.key,
        url: s.url,
        byteRange: s.byteRange,
        startTime,
        endTime,
        hls: s.hls,
        dash: s.dash,
      });
      if (!shared && !noted) diagnostics?.count("Segment:filtered");
      return shared;
    } catch (error) {
      if (!noted) {
        diagnostics?.count("Segment:filter-failed");
        this.logger("segmentFilter failed for %s: %O", s.url, error);
      }
      return false;
    }
  }

  /**
   * Start times that mean the same thing across refreshes.
   *
   * - DASH: presentation time, already stable.
   * - HLS with `EXT-X-PROGRAM-DATE-TIME`: the tokenizer extrapolates it to
   *   every segment; wall-clock seconds are the timeline.
   * - HLS without it: anchor on media sequence. Lay out from a sequence
   *   number already placed; if none overlaps, continue from the last known
   *   end, or start at zero. The zero point never leaves the core.
   */
  private layoutTimeline(
    stream: MutableStream,
    segments: readonly ParsedSegment[],
    protocol: ParsedManifest["protocol"],
  ): number[] {
    if (protocol === "dash") {
      return segments.map((s) => s.presentationTime ?? 0);
    }
    const { timeline } = stream;
    const dates = segments.map((s) => s.programDateTime);
    if (dates.every((date): date is number => date !== undefined)) {
      // Remembered by sequence all the same: a packager that drops its
      // programme dates mid-session — a failover to another origin — would
      // otherwise have the next refresh anchor on nothing and lay its
      // segments out from zero, beside the ones already at wall-clock time.
      const times = dates.map((date) => date / 1000);
      this.remember(stream, segments, times);
      return times;
    }

    const anchorIndex = segments.findIndex((s) => timeline.has(s.sequence));
    const times = new Array<number>(segments.length);

    if (anchorIndex === -1) {
      let start = 0;
      if (timeline.size) {
        const lastSequence = Math.max(...timeline.keys());
        start =
          (timeline.get(lastSequence) ?? 0) +
          (this.durationOf(stream, lastSequence) ?? 0);
      }
      for (let i = 0; i < segments.length; i++) {
        times[i] = start;
        start += segments[i].duration;
      }
    } else {
      times[anchorIndex] = timeline.get(segments[anchorIndex].sequence) ?? 0;
      for (let i = anchorIndex + 1; i < segments.length; i++) {
        times[i] = times[i - 1] + segments[i - 1].duration;
      }
      for (let i = anchorIndex - 1; i >= 0; i--) {
        times[i] = times[i + 1] - segments[i].duration;
      }
    }

    this.remember(stream, segments, times);
    return times;
  }

  /** Records where each sequence number sits, for the next refresh to anchor on. */
  private remember(
    stream: MutableStream,
    segments: readonly ParsedSegment[],
    times: readonly number[],
  ) {
    // A refresh with no segments — a packager restarting, an event boundary
    // — says nothing about where the timeline sits, and pruning against it
    // would forget every anchor there is.
    if (segments.length === 0) return;
    const { timeline } = stream;
    segments.forEach((s, i) => timeline.set(s.sequence, times[i]));
    // Sequence numbers that slid out of the window are never revisited.
    if (timeline.size > segments.length * 4) {
      const keep = new Set(segments.map((s) => s.sequence));
      for (const sequence of timeline.keys()) {
        if (!keep.has(sequence)) timeline.delete(sequence);
      }
    }
  }

  private durationOf(
    stream: MutableStream,
    sequence: number,
  ): number | undefined {
    for (const segment of stream.segments.values()) {
      if (segment.externalId === sequence) {
        return segment.endTime - segment.startTime;
      }
    }
    return undefined;
  }
}

function externalIdOf(
  s: ParsedSegment,
  protocol: ParsedManifest["protocol"],
): number {
  // See specs/segment-identity.md: HLS media sequence is canonical; a DASH
  // segment number is not available in every addressing mode, so DASH uses
  // presentation time in 100 ms units — fine enough to separate real
  // segments, coarse enough to keep peer announcements compact. A segment
  // too short for a unit of its own is not shared (`sharesId`).
  return protocol === "dash" ? dashUnitOf(s.presentationTime ?? 0) : s.sequence;
}

/**
 * A presentation time in the 100 ms units of a DASH segment ID, rounded:
 * the one rounding both the ID and `sharesId` use, which the uniqueness of
 * the IDs rests on. `margin`, in units, is taken off before rounding.
 */
function dashUnitOf(seconds: number, margin = 0): number {
  return Math.round(seconds * 10 - margin);
}

/**
 * How far past a unit boundary, in 100 ms units, a segment's end must be for
 * the next segment's start to round above it: 0.1 ms. The parser computes
 * each start on its own, as `periodStart + t / timescale`, so the next start
 * and this end can differ in their last bits, and at a `.5` boundary round
 * to different units. That difference is below 1e-5 units even at epoch-scale
 * live times.
 */
const UNIT_BOUNDARY_MARGIN = 0.001;

/**
 * Whether a DASH segment has an ID no other segment of its stream can have:
 * its end is clearly in a later 100 ms unit than its start. A segment that
 * starts and ends in one unit has the ID of the segment after it. Such a
 * segment is usually shorter than 100 ms, at an ad splice or a period end,
 * but the rule reads the units, not the duration. The store and the peers
 * know a segment by its ID, so they would give one segment for the other.
 * Each peer decides from the segment alone, so every peer leaves out the same
 * ones. See specs/segment-identity.md.
 */
function sharesId(s: ParsedSegment): boolean {
  // No length to judge: the whole file of a `SegmentBase` stream with no
  // index range, in a live MPD or one with no duration. It is its stream's
  // only segment, so its ID is its own.
  if (!Number.isFinite(s.duration)) return true;
  const start = s.presentationTime ?? 0;
  return (
    dashUnitOf(start + s.duration, UNIT_BOUNDARY_MARGIN) > dashUnitOf(start)
  );
}

/**
 * A segment or stream key as a record may show it: the file name of its URL,
 * without the path or the query, which can carry a viewer's signed token,
 * and the byte range, if any.
 */
function shortKey(key: string): string {
  const file = fileOfSegmentKey(key);
  const range = key.slice(file.length);
  return (stripQuery(file).split("/").pop() ?? file) + range;
}

/** A stream's current state, with nothing added or removed. */
function describe(stream: RegistryStream): RegistryUpdate {
  let start = Infinity;
  let end = -Infinity;
  for (const segment of stream.segments.values()) {
    start = Math.min(start, segment.startTime);
    end = Math.max(end, segment.endTime);
  }
  const segmentCount = stream.segments.size;
  return {
    streamKey: stream.key,
    type: stream.type,
    isLive: stream.isLive === true,
    start: segmentCount ? start : 0,
    end: segmentCount ? end : 0,
    segmentCount,
    declaredWindow: stream.declaredWindow,
    added: 0,
    removed: 0,
  };
}

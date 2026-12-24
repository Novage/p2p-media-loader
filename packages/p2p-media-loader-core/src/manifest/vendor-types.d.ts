/**
 * Minimal typings for the manifest tokenizers, which ship none. Only the
 * fields the core reads are declared; everything else is deliberately absent
 * so that a new dependency on parser output has to be added here, visibly.
 */

declare module "m3u8-parser" {
  /**
   * `offset` is absent where the manifest wrote none: an `EXT-X-MAP` whose
   * BYTERANGE is a bare length. The parser fills it in for media segments
   * only, from the end of the previous one.
   */
  export type M3u8ByteRange = { length: number; offset?: number };

  export type M3u8Segment = {
    uri: string;
    duration: number;
    byterange?: M3u8ByteRange;
    /** Milliseconds since the epoch; present or extrapolated when any PDT tag exists. */
    programDateTime?: number;
    timeline: number;
    map?: { uri: string; byterange?: M3u8ByteRange };
    /** `EXT-X-DISCONTINUITY` before this segment. */
    discontinuity?: boolean;
    /** The value of an `EXT-X-CUE-OUT` before this segment; may be empty. */
    cueOut?: string;
    /** The value of an `EXT-X-CUE-OUT-CONT` before this segment; may be empty. */
    cueOutCont?: string;
    /** The value of an `EXT-X-CUE-IN` before this segment; may be empty. */
    cueIn?: string;
  };

  export type M3u8PlaylistAttributes = {
    BANDWIDTH?: number;
    CODECS?: string;
    RESOLUTION?: { width: number; height: number };
    "FRAME-RATE"?: number;
    "VIDEO-RANGE"?: string;
    AUDIO?: string;
    VIDEO?: string;
    NAME?: string;
  };

  export type M3u8Playlist = {
    uri: string;
    attributes: M3u8PlaylistAttributes;
    timeline: number;
  };

  export type M3u8MediaGroupItem = {
    default: boolean;
    language?: string;
    uri?: string;
  };

  export type M3u8Manifest = {
    playlists?: M3u8Playlist[];
    /**
     * `EXT-X-I-FRAME-STREAM-INF` entries; kept apart from `playlists`. The
     * parser only warns on a missing URI, so an entry may have none.
     */
    iFramePlaylists?: { uri?: string }[];
    mediaGroups?: {
      AUDIO?: Record<string, Record<string, M3u8MediaGroupItem>>;
      VIDEO?: Record<string, Record<string, M3u8MediaGroupItem>>;
      SUBTITLES?: Record<string, Record<string, M3u8MediaGroupItem>>;
    };
    segments?: M3u8Segment[];
    mediaSequence?: number;
    endList?: boolean;
    playlistType?: "VOD" | "EVENT";
    /** Set by `EXT-X-I-FRAMES-ONLY` on a media playlist. */
    iFramesOnly?: boolean;
    /** Set by `EXT-X-SKIP`: the playlist is a delta update. */
    skip?: { skippedSegments?: number };
  };

  export class Parser {
    manifest: M3u8Manifest;
    push(chunk: string): void;
    end(): void;
    /**
     * Adds a line for each line that matches `expression`: the parser parses
     * the original line and then the mapped one.
     */
    addTagMapper(mapper: {
      expression: RegExp;
      map: (line: string) => string;
    }): void;
  }
}

declare module "mpd-parser" {
  export type MpdByteRange = { length: number; offset?: number };

  export type MpdSegment = {
    uri: string;
    resolvedUri: string;
    duration: number;
    /** Zero-based index into the current parse; NOT the DASH $Number$. */
    number: number;
    /** Seconds on the presentation timeline; stable across refreshes. */
    presentationTime: number;
    byterange?: MpdByteRange;
    map?: { uri: string; resolvedUri: string; byterange?: MpdByteRange };
    timeline: number;
  };

  export type MpdPlaylistAttributes = {
    NAME?: string;
    BANDWIDTH?: number;
    CODECS?: string;
    RESOLUTION?: { width: number; height: number };
    "FRAME-RATE"?: number;
    AUDIO?: string;
  };

  export type MpdSidx = {
    uri: string;
    resolvedUri: string;
    byterange: MpdByteRange;
    duration?: number;
    /** The period start the index's segments lay out from. */
    timeline?: number;
    map?: { uri: string; resolvedUri: string; byterange?: MpdByteRange };
  };

  export type MpdPlaylist = {
    attributes: MpdPlaylistAttributes;
    uri: string;
    resolvedUri: string;
    segments: MpdSegment[];
    sidx?: MpdSidx;
    endList?: boolean;
    mediaSequence?: number;
    timeline: number;
  };

  export type MpdMediaGroupItem = {
    language?: string;
    default: boolean;
    playlists: MpdPlaylist[];
  };

  export type MpdManifest = {
    playlists: MpdPlaylist[];
    mediaGroups: {
      AUDIO?: Record<string, Record<string, MpdMediaGroupItem>>;
      SUBTITLES?: Record<string, Record<string, MpdMediaGroupItem>>;
    };
    endList?: boolean;
    duration?: number;
    uri?: string;
  };

  export function parse(
    manifestString: string,
    options: { manifestUri: string },
  ): MpdManifest;

  export function addSidxSegmentsToPlaylist(
    playlist: MpdPlaylist,
    sidx: unknown,
    baseUrl: string,
  ): MpdPlaylist;

  /**
   * The DOM step of `parse`, exported by mpd-parser for custom pipelines:
   * the `MPD` element itself, not the document around it. Throws on
   * malformed XML.
   */
  export function stringToMpdXml(manifestString: string): Element;
  /**
   * The remaining steps of `parse`, exported by mpd-parser for custom
   * pipelines: `parse` is `toM3u8` over `toPlaylists` over
   * `inheritAttributes` over `stringToMpdXml`. Their intermediate values are
   * opaque here except for what a Representation inherits about time, which
   * is read to tell when its segment list follows from the clock.
   */
  export type MpdRepresentationInfo = {
    /** MPD, Period, AdaptationSet and Representation attributes, merged. */
    attributes: {
      /** The Representation id. */
      id?: string;
      /** Epoch seconds. */
      availabilityStartTime?: number;
      /** Seconds from the availability start. */
      periodStart?: number;
      /** `Period@duration` in seconds, where the MPD gives one. */
      periodDuration?: number;
      /** Seconds. */
      timeShiftBufferDepth?: number;
      /** Seconds. */
      minimumUpdatePeriod?: number;
      /** `MPD@type`: `static` or `dynamic`. */
      type?: string;
      /** `MPD@mediaPresentationDuration` in seconds, or 0. */
      sourceDuration?: number;
    };
    segmentInfo: {
      template?: MpdSegmentInfo & {
        /** In `timescale` units. */
        presentationTimeOffset?: number;
        /** The media URL template. */
        media?: string;
      };
      /** `SegmentList`, used where there is no `SegmentTemplate` or `SegmentBase`. */
      list?: MpdSegmentInfo;
      /** `SegmentBase`, used where there is no `SegmentTemplate`. */
      base?: MpdSegmentInfo;
      segmentTimeline?: MpdTimelineEntry[];
    };
  };
  /** One `S` of a `SegmentTimeline`, in `timescale` units. */
  export type MpdTimelineEntry = { t?: number; d?: number; r?: number };
  /** What a `SegmentTemplate`, `SegmentList` or `SegmentBase` says of timing. */
  export type MpdSegmentInfo = {
    /** In `timescale` units. */
    duration?: number;
    timescale?: number;
    /** Kept as written. */
    endNumber?: string;
    /** Seconds; where given, mpd-parser reads it over the MPD's own. */
    timeShiftBufferDepth?: number;
  };
  export type MpdInheritedAttributes = {
    representationInfo: MpdRepresentationInfo[];
    locations?: unknown;
    contentSteeringInfo?: unknown;
    eventStream?: unknown;
  };
  export function inheritAttributes(
    mpd: Element,
    options?: {
      manifestUri?: string;
      /** The present, in epoch milliseconds; `Date.now()` by default. */
      NOW?: number;
    },
  ): MpdInheritedAttributes;
  export function toPlaylists(representationInfo: unknown): unknown;
  export function toM3u8(args: {
    dashPlaylists: unknown;
    locations?: unknown;
    contentSteering?: unknown;
    sidxMapping?: unknown;
    previousManifest?: unknown;
    eventStream?: unknown;
  }): ReturnType<typeof parse>;
}

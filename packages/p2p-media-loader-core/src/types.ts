import { SegmentStorage } from "./segment-storage/index.js";
import type {
  DashSegmentMarkers,
  HlsSegmentMarkers,
  ManifestParser,
} from "./manifest/types.js";

/** Represents the types of streams available, either primary (main) or secondary. */
export type StreamType = "main" | "secondary";

/** Represents a range of bytes, used for specifying a segment of data to download. */
export type ByteRange = {
  /** The starting byte index of the range. */
  readonly start: number;
  /** The ending byte index of the range. */
  readonly end: number;
};

/** Describes a media segment with its unique identifiers, location, and timing information. */
export type Segment = {
  /**
   * The registry key: the segment's absolute URL, with telemetry query
   * parameters (`CMCD`) removed, followed by `|start-end` when a byte range
   * applies. Local to this process, never on the wire.
   */
  readonly runtimeId: string;

  /**
   * The segment's identity within its stream, as sent to peers: the media
   * sequence number for HLS, the presentation time in 100 ms units for
   * MPEG-DASH. See specs/segment-identity.md.
   */
  readonly externalId: number;

  /** The URL from which the segment can be downloaded. */
  readonly url: string;

  /** An optional property specifying the range of bytes that represent the segment. */
  readonly byteRange?: ByteRange;

  /**
   * Start of the segment, in seconds, on the stream's manifest timeline.
   *
   * The timeline is whatever the manifest provides — wall-clock time from
   * `EXT-X-PROGRAM-DATE-TIME`, presentation time for DASH (which counts from
   * the MPD's availability start, often 1970 for live), or a zero-based
   * anchor on the media sequence when HLS carries no date tags. Its zero
   * point is arbitrary: only differences between values of the same stream
   * carry meaning. Never compare it with the media element's `currentTime`.
   * See specs/manifest-registry.md, "Timeline stability".
   */
  readonly startTime: number;

  /** End of the segment, in seconds, on the same timeline as `startTime`. */
  readonly endTime: number;
};

/**
 * Raw stream properties as the core read them from the manifest's variant or
 * rendition metadata. They do not enter the default stream ID; a
 * `streamIdBuilder` receives them to build an ID of its own (see
 * specs/segment-identity.md).
 */
export type StreamProperties = {
  /**
   * Bits per second: the HLS variant's `BANDWIDTH`, or the DASH
   * Representation's `@bandwidth`. An audio rendition has 0. An origin may
   * recompute it on every request.
   */
  bitrate?: number | null;
  /**
   * The codec string as the manifest writes it, not normalized: an HLS
   * variant's whole `CODECS` list, video and audio together, or a DASH
   * Representation's `@codecs`. An HLS alternate video rendition has the
   * codecs of the variant that refers to its group; an audio rendition's tag
   * states none, so it has none.
   */
  codecs?: string | null;
  /** Video width in pixels: HLS `RESOLUTION`, or DASH `@width`. */
  width?: number | null;
  /** Video height in pixels: HLS `RESOLUTION`, or DASH `@height`. */
  height?: number | null;
  /**
   * The language tag as the manifest writes it: an HLS rendition's
   * `LANGUAGE`, or the DASH `@lang` of an audio stream.
   */
  language?: string | null;
  /**
   * The audio channels: an HLS rendition's `CHANNELS`, or the DASH
   * `AudioChannelConfiguration` value under the MPEG scheme. Not set for a
   * vendor scheme, because its value is not a plain count.
   */
  channels?: string | number | null;
  /**
   * An HLS rendition's `NAME`, or a DASH audio Representation's `@id`. It is
   * what tells an alternate rendition apart from the variant it copies.
   */
  name?: string | null;
  /** Video frame rate as the manifest states it: HLS `FRAME-RATE`, or DASH `@frameRate`. */
  frameRate?: number | string | null;
  /** HLS `VIDEO-RANGE` (for example `SDR` or `PQ`). The DASH parser does not set it. */
  videoRange?: string | null;
};

/** Represents a media stream with various defining characteristics. */
export type Stream = {
  /**
   * The manifest-derived stream key: the media playlist URL for HLS, the
   * Representation id for DASH. Local to this process, never on the wire.
   */
  readonly runtimeId: string;

  /** Stream type. */
  readonly type: StreamType;

  /** Raw stream properties as the core read them from the manifest. */
  readonly properties: Readonly<StreamProperties>;

  /**
   * The swarm ID the stream was registered with: the configured `swarmId`,
   * what a `swarmId` function returned for this source, or, if not set, the
   * URL of the first manifest that registered a stream — the URL that was
   * requested, where the adapter reports it — with its query string
   * discarded. Resolved once at registration.
   */
  readonly swarmId: string;

  /**
   * What tells the stream from the content's other streams: by default, for
   * HLS its type and its index among the master's streams of that type
   * (`main0`), for DASH its type and Representation `@id` (`main-video-720`);
   * or what a `streamIdBuilder` returned. The same for all peers regardless
   * of the player in use. See specs/segment-identity.md.
   */
  readonly streamId: string;

  /**
   * The pre-hash string that defines which P2P swarm the stream belongs to:
   * `${peerProtocolVersion}-${swarmId}-${streamId}`. Computed once at
   * registration.
   */
  readonly streamSwarmId: string;

  /**
   * The infohash announced to trackers for the stream's swarm:
   * a 20-character ASCII string derived from the stream swarm ID.
   * Computed once at registration.
   */
  readonly infoHash: string;
};

/** Represents a defined Core configuration with specific settings for the main and secondary streams. */
export type DefinedCoreConfig = CommonCoreConfig & {
  /** Configuration for the main stream. */
  mainStream: StreamConfig;
  /** Configuration for the secondary stream. */
  secondaryStream: StreamConfig;
};

/** Represents a set of properties that can be dynamically modified at runtime. */
export type DynamicStreamProperties =
  | "urgentBufferThreshold"
  | "httpDownloadInitialTimeoutMs"
  | "httpDownloadTimeWindow"
  | "p2pDownloadTimeWindow"
  | "simultaneousHttpDownloads"
  | "simultaneousP2PDownloads"
  | "webRtcMaxMessageSize"
  | "p2pNotReceivingBytesTimeoutMs"
  | "p2pMaxSegmentSize"
  | "p2pInactiveLoaderDestroyTimeoutMs"
  | "httpNotReceivingBytesTimeoutMs"
  | "httpFirstByteTimeoutMs"
  | "httpErrorRetries"
  | "p2pErrorRetries"
  | "validateP2PSegment"
  | "validateHTTPSegment"
  | "httpRequestSetup"
  | "isP2PDisabled"
  | "isP2PUploadDisabled"
  | "p2pMaxPeers"
  | "p2pChurnMaxPeersMultiplier"
  | "p2pChurnCleanupIntervalMs"
  | "p2pChurnGracePeriodMs"
  | "webRtcOffersCount"
  | "webRtcOfferTimeoutMs"
  | "webRtcIceGatheringTimeoutMs"
  | "webRtcConnectionTimeoutMs"
  | "rtcConfig";

/**
 * Represents a dynamically modifiable configuration, allowing updates to selected CoreConfig properties at runtime.
 *
 * Note that `swarmId`, `streamIdBuilder` and `segmentFilter` cannot be
 * changed at runtime: stream identity is decided once, when a stream is
 * registered, and the filter that decides whether a segment is shared is
 * the one the core was made with.
 * Of the common settings, `segmentMemoryStorageLimit` and
 * `customSegmentStorageFactory` take effect from the next segment storage the
 * core creates — on the first segment request, or the first after `destroy()`
 * — and `trackerClientVersionPrefix` not at all.
 *
 * @example
 * ```typescript
 * import type { DynamicCoreConfig } from "p2p-media-loader-core";
 *
 * const dynamicConfig: DynamicCoreConfig = {
 *   isP2PUploadDisabled: true, // stop uploading to peers
 *   mainStream: {
 *     urgentBufferThreshold: 20,
 *     p2pDownloadTimeWindow: 6000,
 *   },
 *   secondaryStream: {
 *     urgentBufferThreshold: 10,
 *     p2pDownloadTimeWindow: 3000,
 *   }
 * };
 * ```
 */
export type DynamicCoreConfig = Partial<
  Pick<CoreConfig, DynamicStreamProperties>
> &
  Partial<CommonCoreConfig> & {
    /** Optional dynamic configuration for the main stream. */
    mainStream?: DynamicStreamConfig;
    /** Optional dynamic configuration for the secondary stream. */
    secondaryStream?: DynamicStreamConfig;
  };

/** Represents a partial configuration for a stream with dynamic properties. */
export type DynamicStreamConfig = Partial<
  Pick<StreamConfig, DynamicStreamProperties>
>;

/** Represents the configuration for the Core functionality that is common to all streams. */
export type CommonCoreConfig = {
  /**
   * Defines the memory storage limit for media segments (in MiB).
   *
   * @default
   * ```typescript
   * segmentMemoryStorageLimit: undefined
   * ```
   *
   * - When `undefined`, the default limit is determined based on the device type and browser:
   *    - Desktop: 4096 MiB
   *    - Android: 2048 MiB
   *    - iOS: 1024 MiB
   *    - Android WebView: 1024 MiB
   *    - iOS WebView: 1024 MiB
   *
   * Read when the segment storage is created, on the first segment request
   * and the first after `Core.destroy()`: a change through
   * `applyDynamicConfig` applies from the next storage, not to the one in use.
   */
  segmentMemoryStorageLimit: number | undefined;

  /**
   * An optional custom storage factory for the segment storage. Called on
   * the first segment request, and again on the first after `Core.destroy()`;
   * `isLive` is derived from the manifests processed so far (see
   * specs/manifest-registry.md, "Live detection"). A change through
   * `applyDynamicConfig` applies from the next call, not to the storage in use.
   *
   * @default
   * ```typescript
   * customSegmentStorageFactory: undefined
   * ```
   */
  customSegmentStorageFactory?: (isLive: boolean) => SegmentStorage;

  /**
   * The prefix to use for the WebTorrent client version during tracker communications.
   *
   * Read once, when the core is constructed: a change through
   * `applyDynamicConfig` has no effect.
   *
   * @default
   * ```typescript
   * trackerClientVersionPrefix: `-PM${formattedPackageVersion}-`
   * ```
   */
  trackerClientVersionPrefix: string;
};

/**
 * Represents a set of configuration parameters that can be used to override or extend the
 * default configuration settings for a specific stream (main or secondary).
 *
 * @example Configuration for basic video stream
 *
 * ```typescript
 * import type { CoreConfig } from "p2p-media-loader-core";
 *
 * const config: CoreConfig = {
 *  urgentBufferThreshold: 15,
 *  httpDownloadTimeWindow: 30,
 *  p2pDownloadTimeWindow: 6000,
 *  swarmId: "custom swarm ID for video stream",
 * }
 * ```
 *
 * @example Configuration for advanced video stream
 *
 * ```typescript
 * import type { CoreConfig } from "p2p-media-loader-core";
 *
 * const config: CoreConfig = {
 *  // Configuration for both streams
 *  urgentBufferThreshold: 20,
 *  httpDownloadTimeWindow: 30,
 *  p2pDownloadTimeWindow: 6000,
 *  mainStream: {
 *   // Optional configuration for the main stream
 *   swarmId: "custom swarm ID for video stream",
 *  },
 *  secondaryStream: {
 *   // Optional configuration for the secondary stream
 *   swarmId: "custom swarm ID for audio stream",
 *  },
 * }
 * ```
 */
export type CoreConfig = Partial<StreamConfig> &
  Partial<CommonCoreConfig> & {
    /** Optional configuration for the main stream. */
    mainStream?: Partial<StreamConfig>;
    /** Optional configuration for the secondary stream. */
    secondaryStream?: Partial<StreamConfig>;
    /**
     * Manifest parsers the core may use, selected statically by the
     * integration so a bundle carries only the protocols it plays:
     *
     * ```ts
     * import { hlsManifestParser } from "p2p-media-loader-core/hls";
     * new Core({ manifestParsers: [hlsManifestParser] });
     * ```
     *
     * Not part of the merged configuration returned by `getConfig()`.
     * See specs/packaging.md.
     */
    manifestParsers?: readonly ManifestParser[];
  };

/** Configuration options for the Core functionality, including network and processing parameters. */
export type StreamConfig = {
  /**
   * Controls whether peer-to-peer uploading is disabled for the stream.
   * If `true`, the stream will only download segments and will not upload to other peers.
   *
   * @default
   * ```typescript
   * isP2PUploadDisabled: false
   * ```
   */
  isP2PUploadDisabled: boolean;
  /**
   * Controls whether all peer-to-peer functionality is disabled for the stream.
   *
   * @default
   * ```typescript
   * isP2PDisabled: false
   * ```
   */
  isP2PDisabled: boolean;
  /**
   * The buffer (in seconds) below which a player request is urgent. An urgent
   * request is fetched over HTTP at once; a request made with more buffer
   * than this waits for P2P while the buffer drains. Nothing but a player
   * request is ever urgent.
   *
   * @default
   * ```typescript
   * urgentBufferThreshold: undefined
   * ```
   *
   * - When `undefined`, the threshold is derived: 15 seconds on VOD, and on a
   *   live stream half of what the player buffers ahead of the playhead —
   *   at least one segment, at most 15 seconds — so that the rest of the
   *   buffer is the time peers have to fill the player's requests (see
   *   specs/playback-contract.md, "The urgency threshold").
   * - A number is the threshold on VOD. On live it is capped at half the
   *   player's buffer, which the live window's geometry sizes and no
   *   configuration here changes: up to that cap the number is the threshold
   *   as given — above the derived value or below a segment alike — and past
   *   it the cap is. A threshold as high as that buffer would make every
   *   request urgent, leaving nothing for peers; `isP2PDisabled` is how to
   *   ask for that deliberately.
   * - The threshold scales with the playback rate: a request is urgent when
   *   the buffer is below the threshold times the last non-zero rate the
   *   player reported (1 before any), so at 2× it takes twice the buffer.
   */
  urgentBufferThreshold: number | undefined;

  /**
   * Defines the time window (in seconds) for HTTP segment downloads. This property specifies the duration,
   * from the segment the player requested last, over which media segments are preemptively fetched using HTTP requests.
   *
   * The window is the lead the elected owner of a segment gets: it fetches the
   * segment before the other peers' players ask for it, so that they find it
   * on P2P. A few segments of lead are enough; more does not raise the P2P
   * share, and on VOD it spends CDN traffic on segments a viewer who leaves
   * never plays. The window starts at the player's last request, so it adds
   * to the player's own buffer. On live the playlist bounds it, and the
   * placement keeps the request next to the live edge, so it changes nothing
   * there. A stream with segments of 15 s or more may want a larger window.
   *
   * NOTE: This setting only takes effect if there is at least one peer connection, and the connected peer
   * does not have the requested segments available to share via P2P.
   *
   * @default
   * ```typescript
   * httpDownloadTimeWindow: 30
   * ```
   */
  httpDownloadTimeWindow: number;

  /**
   * The delay (in milliseconds) before falling back to HTTP for the very first segments.
   * This allows the tracker time to discover peers when playback first begins.
   * A higher value provides a better opportunity to download initial segments via P2P, thereby improving the overall P2P ratio.
   * However, setting this value too high can increase playback startup time or stall playback if peers are not immediately available.
   * If set to `0`, the HTTP fallback will occur immediately.
   *
   * @default
   * ```typescript
   * httpDownloadInitialTimeoutMs: 0
   * ```
   */
  httpDownloadInitialTimeoutMs: number;

  /**
   * Defines the time window (in seconds), from the segment the player requested last, dedicated to preemptively fetching media segments via Peer-to-Peer (P2P) downloads.
   * This duration determines how much content is downloaded in advance via P2P connections to ensure smooth playback and reduce reliance on HTTP downloads.
   *
   * To achieve a higher P2P ratio, it is recommended to set this time window higher than `httpDownloadTimeWindow` to maximize P2P usage.
   *
   * A P2P download never costs the origin, but on a long VOD this window can
   * fill the segment storage and spend the viewer's data on minutes that are
   * never played. A mobile app, or a long film, may lower it.
   *
   * @default
   * ```typescript
   * p2pDownloadTimeWindow: 6000
   * ```
   */
  p2pDownloadTimeWindow: number;

  /**
   * The maximum number of simultaneous HTTP downloads allowed.
   *
   * @default
   * ```typescript
   * simultaneousHttpDownloads: 2
   * ```
   */
  simultaneousHttpDownloads: number;

  /**
   * The maximum number of simultaneous P2P downloads allowed.
   *
   * @default
   * ```typescript
   * simultaneousP2PDownloads: 3
   * ```
   */
  simultaneousP2PDownloads: number;

  /**
   * The maximum message size for WebRTC communications, in bytes.
   *
   * @default
   * ```typescript
   * webRtcMaxMessageSize: 64 * 1024 - 1
   * ```
   */
  webRtcMaxMessageSize: number;

  /**
   * The timeout duration (in milliseconds) for not receiving bytes from a P2P connection.
   *
   * @default
   * ```typescript
   * p2pNotReceivingBytesTimeoutMs: 2000
   * ```
   */
  p2pNotReceivingBytesTimeoutMs: number;

  /**
   * The largest segment, in bytes, that a peer may say it sends when the size
   * is not yet known from the manifest's byte range or from HTTP. A peer that
   * says more is closed, and the segment loads from another source. Without a
   * bound, a peer could send bytes for as long as it liked, and the tab would
   * hold them all until the segment was complete. This tab also does not
   * upload a segment larger than the bound that has no byte range: a peer
   * with the same bound would close it. Raise it for streams whose segments
   * are larger.
   *
   * @default
   * ```typescript
   * p2pMaxSegmentSize: 256 * 1024 * 1024
   * ```
   */
  p2pMaxSegmentSize: number;

  /**
   * The timeout duration (in milliseconds) before destroying the P2P loader if it remains inactive.
   *
   * @default
   * ```typescript
   * p2pInactiveLoaderDestroyTimeoutMs: 30 * 1000
   * ```
   */
  p2pInactiveLoaderDestroyTimeoutMs: number;

  /**
   * The timeout duration (in milliseconds) for not receiving bytes from an HTTP download,
   * counted from the response's headers and then from each chunk of its body. The wait for
   * the headers has a limit of its own, `httpFirstByteTimeoutMs`.
   *
   * @default
   * ```typescript
   * httpNotReceivingBytesTimeoutMs: 3000
   * ```
   */
  httpNotReceivingBytesTimeoutMs: number;

  /**
   * The timeout duration (in milliseconds) for an HTTP download to receive the response's
   * headers, counted from the start of the request. A connection made at page start, a slow
   * network, or a CDN filling its cache can take seconds to answer, and an answer that has
   * not started is not a transfer that stalled.
   *
   * @default
   * ```typescript
   * httpFirstByteTimeoutMs: 10000
   * ```
   */
  httpFirstByteTimeoutMs: number;

  /**
   * The number of HTTP attempts a prefetch gets, the first included: `3` is one attempt and
   * two retries, and `1` allows no retry. A failure on a peer's data does not count.
   * A retry waits 1 s after the first failure and twice as long after each next one, up to 30 s;
   * a peer may send the segment meanwhile.
   *
   * A request the player makes gets one HTTP attempt, whatever this is above 0: after it
   * fails at the origin, and one attempt from a peer that has the segment where there is
   * one, the request fails with a `CoreRequestError` that carries the HTTP status, and the
   * player retries by its own policy: each request of the player costs the origin one
   * request, as without P2P. `0` turns HTTP off, for prefetch and the player alike, and a
   * peer's failure then ends the player's request.
   *
   * @default
   * ```typescript
   * httpErrorRetries: 3
   * ```
   */
  httpErrorRetries: number;

  /**
   * The number of retries allowed following a P2P error.
   *
   * @default
   * ```typescript
   * p2pErrorRetries: 3
   * ```
   */
  p2pErrorRetries: number;

  /**
   * A list of URLs to the WebTorrent trackers used for announcing and discovering peers (i.e., WebRTC signaling).
   * The stream is announced to every tracker in the list.
   *
   * @default
   * The default trackers used are:
   * ```typescript
   * [
   *   "wss://tracker.novage.com.ua",
   *   "wss://tracker.webtorrent.dev",
   *   "wss://tracker.openwebtorrent.com",
   * ]
   * ```
   */
  announceTrackers: string[];

  /**
   * The configuration for the RTC layer, utilized during WebRTC communication.
   * This configuration specifies the STUN/TURN servers used by WebRTC to establish connections through NATs and firewalls.
   *
   * @see https://developer.mozilla.org/en-US/docs/Web/API/RTCConfiguration
   *
   * @default
   * ```json
   * {
   *   "rtcConfig": {
   *     "iceServers": [
   *       { "urls": "stun:stun.l.google.com:19302" },
   *       { "urls": "stun:global.stun.twilio.com:3478" }
   *     ]
   *   }
   * }
   * ```
   */
  rtcConfig: RTCConfiguration;

  /**
   * An optional unique identifier for the swarm, used to isolate peer pools by media stream.
   * If left undefined, the URL of the first manifest that registers a stream —
   * the URL the player requested, before any redirect, where the adapter
   * reports it, as every bundled adapter does — names the swarm, with its
   * query string discarded. Set it when that URL differs between viewers of
   * the same content, for example a per-viewer host or a token in the path
   * (see specs/segment-identity.md).
   *
   * Set it also when one URL gives viewers different streams — an A/B test of
   * the ladder, a query parameter that selects the streams, renditions
   * filtered by device: give each set of streams its own `swarmId`. A stream
   * ID names a stream only among the streams of its own manifest, so two
   * manifests with different streams under one `swarmId` put different
   * renditions in one swarm, and peers exchange segments of the wrong one.
   *
   * The natural value is the identifier the surrounding system already has for
   * the content — a database row key, an asset id — rather than another URL:
   * it only has to be the same for every viewer of that content and unique to
   * it. It names the whole set of streams the manifest declares, so a
   * deployment that configures one should hand the core the master or the MPD.
   *
   * A string names every source the core plays. A core that plays several
   * videos — a playlist, or a player reused for the next item — gives each
   * its own swarm with a function: the core calls it once for each source,
   * when the source registers its first stream, with the source's manifest
   * URL, and again for the next source after `destroy()`. It must give every
   * viewer of the same content the same non-empty string; a throw or an empty
   * string fails the stream's registration (`onStreamRegistrationError`), and
   * the stream plays without P2P.
   *
   * This property cannot be changed at runtime: stream identity is derived
   * from it once, when a stream is registered.
   *
   * @default
   * ```typescript
   * swarmId: undefined
   * ```
   *
   * @example
   * ```typescript
   * import type { CoreConfig } from "p2p-media-loader-core";
   *
   * const config: CoreConfig = {
   *   // One player for a playlist: each video's own identifier, here the
   *   // `id` of a URL such as /play/master.m3u8?id=42.
   *   swarmId: ({ requestedUrl }) =>
   *     `video-${new URL(requestedUrl).searchParams.get("id")}`,
   * };
   * ```
   */
  swarmId?: string | ((context: SwarmIdContext) => string);

  /**
   * An optional function that builds a custom stream ID: the part of the
   * stream swarm ID that tells the stream from the content's other streams.
   * The core composes `` `${peerProtocolVersion}-${swarmId}-${streamId}` ``
   * from it and hashes that into the infohash announced to trackers.
   *
   * The default stream ID comes from the manifest: for HLS the stream's type
   * and its index among the master's streams of that type (`main0`,
   * `secondary1`), for DASH the type and the Representation `@id`
   * (`main-video-720`). A server predicts it with `buildStreamSwarmId` and
   * `computeInfoHash` from `p2p-media-loader-core/server`. Use a builder
   * where that default is wrong: an HLS master that lists its streams in a
   * different order on each request or for each viewer, or DASH `@id`s that
   * differ from viewer to viewer. See specs/segment-identity.md.
   *
   * The function must be deterministic and identical across all peers of the
   * swarm, and every distinct stream must map to a distinct ID: peers whose
   * streams resolve to the same infohash exchange segments with each other,
   * and the core does not check it. Build the ID from
   * properties every viewer reads alike — not `bitrate`, which an origin may
   * recompute on every request — and include enough of them to tell the
   * streams apart: resolution alone collides on ladders with several bitrates
   * at the same resolution. `context.manifest.streams` shows the streams the
   * ID must be unique among.
   *
   * Called once per stream at registration. This property cannot be changed
   * at runtime.
   *
   * @param context - The stream's type, properties, default stream ID and
   * place in the manifest.
   * @returns The stream ID, or `undefined` to use `context.defaultStreamId`.
   *
   * @default
   * ```typescript
   * streamIdBuilder: undefined
   * ```
   *
   * @example
   * ```typescript
   * import type { CoreConfig } from "p2p-media-loader-core";
   *
   * const config: CoreConfig = {
   *   // A master that shuffles its variants: name each by what it carries.
   *   // Streams equal in all of these — two rungs that differ only in
   *   // bitrate, or HLS audio renditions of two groups alike in name,
   *   // language and channels — would get one ID: tell them apart by
   *   // something every viewer reads alike, such as an unsigned file name in
   *   // `runtimeId` or a rendition's GROUP-ID in `manifest.text`.
   *   streamIdBuilder: ({ streamType, properties: p }) =>
   *     [streamType, p.codecs, p.width, p.height, p.name, p.language, p.channels]
   *       .map((value) => value ?? "")
   *       .join("-"),
   * };
   * ```
   */
  streamIdBuilder?: (context: StreamIdBuilderContext) => string | undefined;

  /**
   * An optional function that keeps chosen segments off P2P, such as
   * personalised ads that a server inserts into a shared playlist. The core
   * does not download a segment it rejects and never uploads it. The player
   * loads it itself over HTTP, and no registry miss is reported.
   *
   * It receives what the core read about the segment from the manifest: its
   * URL, byte range, stream and times. It also receives the tags that can
   * mark an ad break: HLS `EXT-X-DISCONTINUITY`, `EXT-X-CUE-OUT`,
   * `EXT-X-CUE-OUT-CONT` and `EXT-X-CUE-IN`, and the DASH period start.
   * `true` shares the segment, and `false` keeps it off P2P. A throw keeps
   * the segment off P2P too.
   *
   * It must be synchronous, and decide from the segment alone. It is asked
   * each time a manifest lists the segment; the core keeps no decision, so a
   * segment whose facts change is judged anew. Every peer of a swarm must
   * decide the same way: a segment one peer shares and another does not is
   * only shared less.
   *
   * A filter keeps ads off P2P; it does not make personalised playlists safe
   * to share. Ads of different lengths can shift the content's sequence
   * numbers or times for different viewers. Then the content segments have
   * different IDs per viewer. One master URL must give every viewer the same
   * streams (see specs/segment-identity.md).
   *
   * This property cannot be changed at runtime.
   *
   * @default
   * ```typescript
   * segmentFilter: undefined
   * ```
   *
   * @example
   * ```typescript
   * import type { CoreConfig } from "p2p-media-loader-core";
   *
   * const config: CoreConfig = {
   *   // Ads served from their own path stay off P2P.
   *   segmentFilter: ({ url }) => !new URL(url).pathname.startsWith("/ads/"),
   * };
   * ```
   */
  segmentFilter?: (context: SegmentFilterContext) => boolean;

  /**
   * An optional function to validate a P2P segment before fully integrating it into the playback buffer.
   *
   * A download that holds a peer's bytes belongs to that peer, whichever
   * source finishes it: one that HTTP goes on from is validated with this
   * function too, and a failure closes the connection to that peer. A peer
   * does not go on from another peer's bytes; it starts again from byte 0.
   * Unless `validateHTTPSegment` is set, HTTP is trusted: a download of HTTP
   * bytes only is not validated, and a peer that goes on from HTTP bytes
   * takes on the download.
   *
   * The promise must settle: every byte is held while it runs, so no
   * timeout ends the download, and the player waits for it.
   *
   * @param url The URL of the segment to validate.
   * @param byteRange The optional byte range of the segment.
   * @param data The downloaded segment data.
   * @returns A promise that resolves to a boolean indicating whether the segment is valid.
   *
   * @default
   * ```typescript
   * validateP2PSegment: undefined
   * ```
   */
  validateP2PSegment?: (
    url: string,
    byteRange: ByteRange | undefined,
    data: ArrayBuffer,
  ) => Promise<boolean>;

  /**
   * An optional function to validate a segment downloaded over HTTP, for a
   * deployment whose HTTP sources are not trusted: mirrors or webseeds that
   * other parties run, which `httpRequestSetup` sends requests to.
   *
   * A segment whose bytes all came over HTTP is validated with this function
   * before the player gets it or a peer is offered it. A failure clears the
   * bytes and fails the attempt with `http-segment-validation-failed`, which
   * counts against `httpErrorRetries` like any HTTP failure; the next attempt
   * starts again from byte 0, where `httpRequestSetup` can choose another
   * source. While it is set, no source goes on from another source's bytes —
   * HTTP from a peer's, or a peer from HTTP's — so a failed check names one
   * kind of source. HTTP still resumes its own bytes after a response that
   * broke off, with a `Range` past the segment's start: send that request to
   * the same server, or a failed check cannot tell which server was wrong. A
   * download that holds a peer's bytes is validated with `validateP2PSegment`.
   *
   * Leave it unset where the origin is trusted: a segment the origin sends
   * is what the player plays without P2P, and a retry from it rarely helps.
   *
   * The promise must settle: every byte is held while it runs, so no
   * timeout ends the download, and the player waits for it.
   *
   * @param url The URL of the segment to validate.
   * @param byteRange The optional byte range of the segment.
   * @param data The downloaded segment data.
   * @returns A promise that resolves to a boolean indicating whether the segment is valid.
   *
   * @default
   * ```typescript
   * validateHTTPSegment: undefined
   * ```
   */
  validateHTTPSegment?: (
    url: string,
    byteRange: ByteRange | undefined,
    data: ArrayBuffer,
  ) => Promise<boolean>;

  /**
   * An optional function to customize the setup of HTTP requests for segment downloads.
   * @param segmentUrl The URL of the segment.
   * @param segmentByteRange The range of bytes requested for the segment.
   * @param requestAbortSignal An abort signal to cancel the request if needed (will be `undefined` if `AbortController` is not supported by the browser).
   * @param requestByteRange An additional byte range for partial requests, if required.
   * @returns A promise that resolves to the configured request, or `undefined` if no customization is necessary.
   *
   * @default
   * ```typescript
   * httpRequestSetup: undefined
   * ```
   */
  httpRequestSetup?: (
    segmentUrl: string,
    segmentByteRange: ByteRange | undefined,
    requestAbortSignal: AbortSignal | undefined,
    requestByteRange: { start: number; end?: number } | undefined,
  ) => Promise<Request | undefined | null>;

  /**
   * The maximum number of active peer-to-peer connections for the stream.
   * If this limit is reached, the client will stop accepting new incoming offers
   * and cease requesting new peers from the tracker until the connection count drops.
   *
   * @default
   * ```typescript
   * p2pMaxPeers: 50
   * ```
   */
  p2pMaxPeers: number;

  /**
   * The multiplier applied to `p2pMaxPeers` to determine the hard limit for accepting incoming connections.
   * To keep the P2P swarm healthy and well-mixed, incoming connection offers are accepted up to this hard limit,
   * and a background cleanup process will periodically prune the worst-performing peers if the total count exceeds `p2pMaxPeers`.
   *
   * @default
   * ```typescript
   * p2pChurnMaxPeersMultiplier: 1.5
   * ```
   */
  p2pChurnMaxPeersMultiplier: number;

  /**
   * The interval (in milliseconds) at which the background churning process evaluates and prunes the worst-performing
   * peers if the total connection count exceeds `p2pMaxPeers`.
   * A value below 1000 is treated as 1000.
   *
   * @default
   * ```typescript
   * p2pChurnCleanupIntervalMs: 30000
   * ```
   */
  p2pChurnCleanupIntervalMs: number;

  /**
   * The duration (in milliseconds) of the grace period granted to new peers.
   * During this time, newly connected peers are protected from being dropped by the churning logic,
   * allowing them time to establish connections and prove their bandwidth.
   *
   * @default
   * ```typescript
   * p2pChurnGracePeriodMs: 15000
   * ```
   */
  p2pChurnGracePeriodMs: number;

  /**
   * The number of WebRTC offers to generate and send to the tracker per announce request.
   * This controls how aggressively the client attempts to discover new peers.
   * It is the most offers an announce sends. The tracker gives each offer to a
   * different peer. So the client sends one offer for each other peer that the
   * tracker counts. When it is alone in a new swarm, its first announces send
   * none, and each periodic announce sends at least one. A peer at its peer
   * limit sends no offers, and neither does a value of 0.
   *
   * @default
   * ```typescript
   * webRtcOffersCount: 5
   * ```
   */
  webRtcOffersCount: number;

  /**
   * The duration (in milliseconds) to keep a pending WebRTC offer alive while waiting for an answer from a remote peer.
   *
   * @default
   * ```typescript
   * webRtcOfferTimeoutMs: 50000
   * ```
   */
  webRtcOfferTimeoutMs: number;

  /**
   * The maximum duration (in milliseconds) to wait for ICE candidates to gather before sending an offer.
   *
   * @default
   * ```typescript
   * webRtcIceGatheringTimeoutMs: 5000
   * ```
   */
  webRtcIceGatheringTimeoutMs: number;

  /**
   * The maximum duration (in milliseconds) to wait for the actual RTCDataChannel to open after signaling has completed.
   * A peer that answers an offer waits 5 seconds more: its wait starts when it
   * sends the answer, before the tracker delivers it to the other peer.
   *
   * @default
   * ```typescript
   * webRtcConnectionTimeoutMs: 15000
   * ```
   */
  webRtcConnectionTimeoutMs: number;
};

/** What a `segmentFilter` receives about a segment. */
export type SegmentFilterContext = {
  /** The type of the segment's stream. */
  streamType: StreamType;

  /**
   * The stream key (`Stream.runtimeId`): the media playlist URL for HLS, the
   * Representation id for DASH.
   */
  runtimeId: string;

  /** The segment's URL, as the player will request it. */
  url: string;

  /** The segment's bytes within `url`, where it is part of a larger file. */
  byteRange: ByteRange | undefined;

  /**
   * Where the segment starts on the stream's timeline, in seconds. For DASH
   * and for HLS with `EXT-X-PROGRAM-DATE-TIME` every viewer has the same
   * timeline; for HLS without it, the timeline starts where this viewer
   * joined, so a filter that decides by time decides differently per viewer.
   */
  startTime: number;

  /** Where the segment ends on the stream's timeline, in seconds; see `startTime`. */
  endTime: number;

  /**
   * HLS: the tags before the segment that can mark an ad break, as written;
   * `undefined` where there are none. Only `cueOut` and `cueOutCont` mark an
   * ad segment by themselves. Some packagers mark a break with
   * `EXT-X-CUE-OUT` and `EXT-X-CUE-IN` only; recognise their ads by URL.
   * `EXT-X-DATERANGE` and `EXT-OATCLS-SCTE35` are not given.
   */
  hls: HlsSegmentMarkers | undefined;

  /** DASH: where the segment's period starts, where known. */
  dash: DashSegmentMarkers | undefined;
};

/** A stream of the manifest, as `StreamIdBuilderContext.manifest` lists it. */
export type ManifestStreamInfo = {
  /**
   * The stream's key in this manifest: the media playlist URL for HLS, the
   * Representation id for DASH. See `StreamIdBuilderContext.runtimeId`.
   */
  runtimeId: string;

  /** Stream type. */
  streamType: StreamType;

  /**
   * The stream ID the core derives from the manifest: `main0` for HLS,
   * `main-<@id>` for DASH.
   */
  defaultStreamId: string;

  /**
   * HLS only: the stream's index among the master's streams of its type.
   * `undefined` for DASH.
   */
  index: number | undefined;

  /** Raw stream properties from the manifest. */
  properties: Readonly<StreamProperties>;
};

/** What a `swarmId` function receives about the source it names. */
export type SwarmIdContext = {
  /**
   * The URL that names the source's swarm when no `swarmId` is configured:
   * the URL of the first manifest that registered a stream — the URL that
   * was requested, where the adapter reports it — with its query string
   * discarded, or the one `setManifestResponseUrl` gave.
   */
  manifestUrl: string;

  /**
   * The same URL with its query string, for a source that only the query
   * tells apart (`master.m3u8?id=42`). A query can also carry what differs
   * from viewer to viewer — a token, a session — which must not enter the
   * swarm ID: read only the part every viewer of the content shares.
   */
  requestedUrl: string;
};

/** The stream identity data passed to a custom `streamIdBuilder`. */
export type StreamIdBuilderContext = {
  /**
   * The swarm ID of the stream: the configured `swarmId`, what a `swarmId`
   * function returned for this source, or, if unset, the URL of the first
   * manifest that registered a stream — the URL that was requested, where
   * the adapter reports it — with its query string discarded. The core adds
   * it to the stream swarm ID; do not repeat it in the stream ID.
   */
  swarmId: string;

  /**
   * The stream key (`Stream.runtimeId`): the media playlist URL for HLS, the
   * Representation id for DASH. A playlist URL may differ from viewer to
   * viewer (CDN host, signed path or query) — use only a part every viewer
   * has alike, such as an unsigned file name.
   */
  runtimeId: string;

  /** Stream type. */
  streamType: StreamType;

  /** Raw stream properties from the manifest. */
  properties: Readonly<StreamProperties>;

  /**
   * The stream ID the core uses if the builder returns `undefined`: for HLS
   * `main0`, `secondary1`, for DASH `main-<@id>`, `secondary-<@id>`, and
   * `main` for a media playlist the core found no master for.
   */
  defaultStreamId: string;

  /**
   * HLS only: the stream's index among the master's streams of its type.
   * `undefined` for DASH and for a media playlist with no master.
   */
  index: number | undefined;

  /**
   * The manifest that declared the stream: its URL, its text, and all its
   * streams in the order the core reads them (for HLS, the order of the
   * indexes). `undefined` for a media playlist with no master. The URL may
   * differ from viewer to viewer (CDN host, signed query) — avoid it in the
   * ID.
   */
  manifest:
    | {
        /** The URL of the HLS master or the MPD. */
        readonly url: string;
        /**
         * The HLS master or the MPD as the player handed it to the core; the
         * Shaka and dash.js integrations first remove an MPD's
         * `PatchLocation`. A
         * builder reads from it what the properties leave out, such as the
         * `GROUP-ID` of an HLS audio rendition or the codecs of its group.
         * Use only what every viewer gets alike: not a signed URL or a
         * session token.
         */
        readonly text: string;
        /** All the streams of the manifest, in the order the core reads them. */
        readonly streams: readonly Readonly<ManifestStreamInfo>[];
      }
    | undefined;
};

/**
 * Specifies the source of a download within a media streaming context.
 *
 * "http" - Indicates that the segment was downloaded using the HTTP protocol.
 *
 * "p2p"- Indicates that the segment was downloaded through a peer-to-peer network.
 */
export type DownloadSource = "http" | "p2p";

/** Fields common to all segment event payloads. */
export type SegmentEventDetails = {
  /** The segment that the event is about. */
  segment: Segment;

  /** The source of the download. */
  downloadSource: DownloadSource;

  /**
   * The peer the segment is downloaded from. For an HTTP attempt that failed
   * on a peer's data (see `SegmentErrorDetails`), that peer.
   */
  peerId: string | undefined;

  /** The info hash of the swarm that the segment belongs to. */
  infoHash: string;

  /** The type of stream that the segment is associated with. */
  streamType: StreamType;
};

/** Represents details about a segment event. */
export type SegmentStartDetails = SegmentEventDetails;

/** Represents details about a segment error event. */
export type SegmentErrorDetails = SegmentEventDetails & {
  /**
   * The error that occurred during the segment download.
   *
   * With `downloadSource: "http"`, the type `p2p-segment-validation-failed`
   * or `p2p-segment-size-mismatch` means that the origin is not at fault: the
   * HTTP attempt went on from a peer's bytes, and they failed
   * `validateP2PSegment`, or HTTP gave another size than that peer did.
   * `peerId` names that peer, and its connection is closed.
   */
  error: RequestError;
};

/** Represents details about a segment abort event. */
export type SegmentAbortDetails = Omit<
  SegmentEventDetails,
  "downloadSource"
> & {
  /** The source of the download, if it was determined before the abort. */
  downloadSource: DownloadSource | undefined;
};

/** Represents the details about a loaded segment. */
export type SegmentLoadDetails = SegmentEventDetails & {
  /** The length of the segment in bytes. */
  bytesLength: number;
};

/** Represents the details of a peer in a peer-to-peer network. */
export type PeerDetails = {
  /** The unique identifier for a peer in the network. */
  peerId: string;
  /** The info hash of the swarm that the peer is part of. */
  infoHash: string;
  /** The type of stream that the peer is connected to. */
  streamType: StreamType;
  /** The tracker URL that the peer was discovered from. */
  trackerUrl: string;
};

/** Represents the types of errors that can occur during a peer connection. */
export type PeerErrorType =
  | "transport-error"
  | "protocol-violation"
  | "bytes-length-mismatch"
  | "validation-failed"
  | "timeout"
  | "connection-lost";

/**
 * Base class for all errors and warnings emitted by the library, carrying a
 * machine-readable `type` discriminator. Use `instanceof TypedError` to catch
 * any library error regardless of its specific class.
 */
export abstract class TypedError<T extends string> extends Error {
  /**
   * The error that caused this one, if any — for example the `PeerError`
   * behind a `"peer-closed"` `RequestError`. Set by the constructor, because
   * `ErrorOptions.cause` is not available before ES2022.
   */
  readonly cause?: unknown;

  constructor(
    /**
     * Machine-readable kind of the error. Switch on it to handle each case;
     * the `message` is for people, not for code.
     */
    readonly type: T,
    message?: string,
    cause?: unknown,
  ) {
    super(message);
    // Explicit assignment for ES6 compatibility (ErrorOptions with cause is ES2022)
    this.cause = cause;
  }
}

/** Represents an error that occurred during a peer connection. */
export class PeerError extends TypedError<PeerErrorType> {
  /** Always `"PeerError"`; logs and stack traces show it in place of the generic `"Error"`. */
  readonly name = "PeerError";
}

/** Represents the details of a peer error event. */
export type PeerErrorDetails = PeerDetails & {
  /** The error that occurred during the peer-to-peer connection. */
  error: PeerError;
};

/** Represents the types of warnings that can occur during a peer connection. */
export type PeerWarningType = "timeout-strike";

/** Represents a warning that occurred during a peer connection. */
export class PeerWarning extends TypedError<PeerWarningType> {
  /** Always `"PeerWarning"`; logs and stack traces show it in place of the generic `"Error"`. */
  readonly name = "PeerWarning";
}

/** Represents the details of a peer warning event. */
export type PeerWarningDetails = PeerDetails & {
  /** The warning that occurred during the peer-to-peer connection. */
  warning: PeerWarning;
};

/** Fields common to all tracker event payloads. */
export type TrackerEventDetails = {
  /** The tracker URL. */
  trackerUrl: string;
  /** The info hash of the swarm that the tracker is for. */
  infoHash: string;
  /** The type of stream that the tracker is for. */
  streamType: StreamType;
};

/** Represents the details of a tracker error event. */
export type TrackerErrorDetails = TrackerEventDetails & {
  /** The error that occurred during the tracker request. */
  error: TrackerError;
};

/** Represents the details of a tracker warning event. */
export type TrackerWarningDetails = TrackerEventDetails & {
  /** The warning that occurred during the tracker request. */
  warning: TrackerWarning;
};

/** Represents the types of errors that can occur during the tracker request process. */
export type TrackerErrorType =
  "announce-failed" | "parse-error" | "tracker-response" | "signaling-failed";

/** Represents an error that occurred during a tracker request. */
export class TrackerError extends TypedError<TrackerErrorType> {
  /** Always `"TrackerError"`; logs and stack traces show it in place of the generic `"Error"`. */
  readonly name = "TrackerError";
}

/** Represents the types of warnings that can occur during the tracker request process. */
export type TrackerWarningType = "tracker-response" | "offer-failed";

/** Represents a warning that occurred during a tracker request. */
export class TrackerWarning extends TypedError<TrackerWarningType> {
  /** Always `"TrackerWarning"`; logs and stack traces show it in place of the generic `"Error"`. */
  readonly name = "TrackerWarning";
}

/** Represents the types of errors that can occur during the peer connection process. */
export type PeerConnectErrorType = "connection-failed";

/** Represents an error that occurred while establishing a peer connection. */
export class PeerConnectError extends TypedError<PeerConnectErrorType> {
  /** Always `"PeerConnectError"`; logs and stack traces show it in place of the generic `"Error"`. */
  readonly name = "PeerConnectError";
}

/** Represents the details of a peer connection error event. */
export type PeerConnectErrorDetails = PeerDetails & {
  /** The error that occurred during the peer-to-peer connection. */
  error: PeerConnectError;
};

/** Represents the details of a stream registration failure. */
export type StreamRegistrationErrorDetails = {
  /** Key of the stream that failed to register (see `Stream.runtimeId`). */
  runtimeId: string;

  /** Stream type. */
  streamType: StreamType;

  /** Raw stream properties the core read from the manifest. */
  properties: Readonly<StreamProperties>;

  /** The error that caused the registration to fail. */
  error: Error;
};

/** Represents the details about a registered stream. */
export type StreamAddedDetails = {
  /**
   * The registered stream with its computed identity.
   *
   * A snapshot taken at registration, detached from the core's internal
   * stream state. The identity fields never change after registration, so
   * the snapshot stays accurate for the stream's lifetime.
   */
  stream: Stream;
};

/**
 * What a processed manifest described, for each stream it listed segments
 * for. A master playlist lists none and yields no entries; a media playlist
 * yields one; an MPD yields one per Representation.
 */
export type ProcessedStream = {
  /** The stream key (see `Stream.runtimeId`). */
  readonly key: string;
  /** Stream type. */
  readonly type: StreamType;
  /**
   * Whether the stream is live. The built-in parsers say so for an HLS
   * playlist with no `EXT-X-ENDLIST` and no `EXT-X-PLAYLIST-TYPE:VOD`, and
   * for a dynamic MPD.
   */
  readonly isLive: boolean;
  /** Start of the earliest listed segment on the stream's manifest timeline. */
  readonly start: number;
  /** End of the latest listed segment on the same timeline. */
  readonly end: number;
  /**
   * How many segments the stream now lists, with those a `segmentFilter`
   * keeps off P2P. `start` and `end` are 0 when this is 0.
   */
  readonly segmentCount: number;
  /**
   * The live window the manifest declares, in seconds, where the span from
   * `start` to `end` is not a stable measure of it — a DASH
   * `SegmentTemplate@duration`, whose span changes by a segment with the
   * moment of the parse. `liveDelayFor` sizes a placement from it.
   */
  readonly declaredWindow?: number;
};

/** The outcome of `Core.processManifest` for a manifest a parser accepted. */
export type ProcessedManifest = {
  /** One entry for each stream described; see `ProcessedStream` for which streams appear. */
  readonly streams: readonly ProcessedStream[];
};

/**
 * A segment request the registry could not resolve. See
 * specs/manifest-registry.md, "Divergence between core and the player".
 */
export type SegmentRegistryMissDetails = {
  /** The URL the player requested. */
  url: string;

  /** The byte range the player requested, if any. */
  byteRange?: ByteRange;
};

/**
 * The CoreEventMap defines a comprehensive suite of event handlers crucial for monitoring and controlling the lifecycle
 * of segment downloading and uploading processes.
 */
export type CoreEventMap = {
  /**
   * Invoked when a stream is registered in the Core, once per stream.
   * The stream carries its computed identity, including the infohash
   * announced to trackers for its swarm.
   *
   * @param params - Contains the registered stream.
   */
  onStreamAdded: (params: StreamAddedDetails) => void;

  /**
   * Invoked when a stream fails to register in the Core: a custom
   * `streamIdBuilder` returned an invalid stream ID (not a non-empty string
   * or `undefined`), or threw.
   * The stream stays unknown to the core — its segments load through the
   * player's default path without P2P; other streams are unaffected.
   *
   * Subscribe to surface `streamIdBuilder` misconfigurations: without a
   * listener the failure is only visible in debug logs.
   *
   * @param params - Contains the failed registration and the error.
   */
  onStreamRegistrationError: (params: StreamRegistrationErrorDetails) => void;

  /**
   * Invoked when the player requests a segment the registry does not know.
   * The request falls back to the player's own loader and plays without P2P;
   * this event makes the disagreement between the core's manifest parse and
   * the player's observable rather than silent. Initialization segments,
   * external segment indexes (a DASH `SegmentBase` stream's `sidx` range),
   * the segments of subtitles and trick play, DASH segments too short for an
   * ID of their own (they start and end in one 100 ms unit), and segments a
   * `segmentFilter` keeps off P2P are recognised and never reported.
   *
   * @param params - The URL and byte range that missed.
   */
  onSegmentRegistryMiss: (params: SegmentRegistryMissDetails) => void;

  /**
   * Invoked when a segment is fully downloaded and available for use.
   *
   * @param params - Contains information about the loaded segment.
   */
  onSegmentLoaded: (params: SegmentLoadDetails) => void;

  /**
   * Triggered when an error occurs during the download of a segment.
   *
   * @param params - Contains information about the errored segment.
   */
  onSegmentError: (params: SegmentErrorDetails) => void;

  /**
   * Called if the download of a segment is aborted before completion.
   *
   * @param params - Contains information about the aborted segment.
   */
  onSegmentAbort: (params: SegmentAbortDetails) => void;

  /**
   * Fired at the beginning of a segment download process.
   *
   * @param params - Provides details about the segment being downloaded.
   */
  onSegmentStart: (params: SegmentStartDetails) => void;

  /**
   * Occurs when a new peer-to-peer connection is established.
   *
   * @param params - Contains details about the peer that the event is about.
   */
  onPeerConnect: (params: PeerDetails) => void;

  /**
   * Triggered when an error occurs while establishing a peer-to-peer connection.
   *
   * @param params - Contains details about the connection error and the peer.
   */
  onPeerConnectError: (params: PeerConnectErrorDetails) => void;

  /**
   * Triggered when an existing peer-to-peer connection is closed.
   *
   * @param params - Contains details about the peer that the event is about.
   */
  onPeerClose: (params: PeerDetails) => void;

  /**
   * Triggered when an error occurs during a peer-to-peer connection.
   *
   * @param params - Contains details about the error and the peer that the event is about.
   */
  onPeerError: (params: PeerErrorDetails) => void;

  /**
   * Called when a warning occurs during a peer-to-peer connection.
   *
   * @param params - Contains information about the peer warning.
   */
  onPeerWarning: (params: PeerWarningDetails) => void;

  // Positional parameters instead of an object to avoid allocation on every
  // chunk — this is a high-frequency event and allocations increase GC pressure.
  /**
   * Invoked after a chunk of data from a segment has been successfully downloaded.
   *
   * @param bytesLength - The size of the downloaded chunk in bytes.
   * @param downloadSource - The source of the download.
   * @param peerId - The peer ID of the peer that the event is about, if applicable.
   * @param streamType - The type of stream that the chunk belongs to.
   * @param infoHash - The info hash of the swarm that the chunk belongs to.
   */
  onChunkDownloaded: (
    bytesLength: number,
    downloadSource: DownloadSource,
    peerId: string | undefined,
    streamType: StreamType,
    infoHash: string,
  ) => void;

  // Positional parameters instead of an object to avoid allocation on every
  // chunk — this is a high-frequency event and allocations increase GC pressure.
  /**
   * Called when a chunk of data has been successfully uploaded to a peer.
   *
   * @param bytesLength - The size of the uploaded chunk in bytes.
   * @param peerId - The ID of the peer the chunk was uploaded to.
   * @param streamType - The type of stream that the chunk belongs to.
   * @param infoHash - The info hash of the swarm that the chunk belongs to.
   */
  onChunkUploaded: (
    bytesLength: number,
    peerId: string,
    streamType: StreamType,
    infoHash: string,
  ) => void;

  /**
   * Called when an error occurs during the tracker request process.
   *
   * @param params - Contains information about the tracker error.
   */
  onTrackerError: (params: TrackerErrorDetails) => void;

  /**
   * Called when a warning occurs during the tracker request process.
   *
   * @param params - Contains information about the tracker warning.
   */
  onTrackerWarning: (params: TrackerWarningDetails) => void;
};

/** Defines the types of errors that can occur during a request abortion process. */
export type RequestAbortErrorType = "abort" | "bytes-receiving-timeout";

/**
 * Defines the types of errors specific to HTTP requests. An HTTP attempt can
 * also fail with `p2p-segment-validation-failed` or
 * `p2p-segment-size-mismatch`, on a peer's data it went on from; see
 * `SegmentErrorDetails`.
 */
export type HttpRequestErrorType =
  | "http-error"
  | "http-bytes-mismatch"
  | "http-unexpected-status-code"
  /** The segment failed `validateHTTPSegment`. */
  | "http-segment-validation-failed";

/** Defines the types of errors specific to peer-to-peer requests. */
export type PeerRequestErrorType =
  | "peer-segment-absent"
  | "peer-closed"
  | "p2p-segment-validation-failed"
  /** HTTP gave another size than the peer whose bytes it went on from. */
  | "p2p-segment-size-mismatch"
  /**
   * A peer gave another size than another peer whose bytes it went on from.
   * Nothing tells which is right; neither is closed, and the next attempt
   * starts at byte 0.
   */
  | "p2p-segment-size-conflict";

/** Enumerates all possible request error types, including HTTP and peer-related errors. */
export type RequestErrorType =
  RequestAbortErrorType | PeerRequestErrorType | HttpRequestErrorType;

/**
 * Represents an error that can occur during the request process, with a timestamp for when the error occurred.
 * @template T - The specific type of request error.
 */
export class RequestError<
  T extends RequestErrorType = RequestErrorType,
> extends TypedError<T> {
  /** Always `"RequestError"`; logs and stack traces show it in place of the generic `"Error"`. */
  readonly name = "RequestError";

  /** Error timestamp. */
  readonly timestamp: number;

  /**
   * The status of an HTTP response the core refused for its status — a 404,
   * a 503 — to a request for the segment as the playlist gives it. Prefetch
   * makes such requests too: `CoreRequestError.httpStatus` is the status for
   * the player. Absent otherwise: a timeout, a network error, a body of the
   * wrong length, a segment that failed `validateHTTPSegment`, a peer's
   * failure, and any answer to a range the core asked for to go on from
   * bytes it held (a `416`, a `403`), or to a byte range answered with
   * another status than `206`.
   */
  readonly httpStatus?: number;

  /**
   * Constructs a new RequestError.
   * @param type - The specific error type.
   * @param message - Optional message describing the error.
   * @param cause - Optional underlying cause of the error.
   * @param httpStatus - The status of the HTTP response refused for it.
   */
  constructor(type: T, message?: string, cause?: unknown, httpStatus?: number) {
    super(type, message, cause);
    this.timestamp = performance.now();
    this.httpStatus = httpStatus;
  }
}

/** Represents the response from a segment request, including the data and measured bandwidth. */
export type SegmentResponse = {
  /**
   * Segment data as an ArrayBuffer.
   *
   * The caller's own copy, never the buffer the core keeps in segment storage
   * for P2P upload. It may be modified, and transferred to a worker the way
   * players transmux — doing so detaches it here and leaves what peers are
   * served untouched.
   */
  data: ArrayBuffer;

  /** Measured bandwidth for the segment download, in bits per second. */
  bandwidth: number;

  /**
   * The type of the segment's stream. The core measures `bandwidth` for each
   * stream type in its own way: a player that estimates its bandwidth from
   * every segment it loads counts the main stream only, as HLS.js does.
   */
  streamType: StreamType;
};

/**
 * Custom error class for errors that occur during core network requests.
 *
 * A `"failed"` request is most often one whose HTTP attempt failed at the
 * origin: the core makes one for each request of the player, after a peer
 * that has the segment was tried where there was one, and leaves the
 * retries to the player. Its `cause` is then that attempt's `RequestError`.
 * A request also fails with no HTTP attempt, and then has no `cause` and no
 * `httpStatus`: when the segment storage throws, when the loader cannot
 * start, and, with HTTP off (`httpErrorRetries` 0), when a peer fails it.
 */
export class CoreRequestError extends TypedError<"failed" | "aborted"> {
  /** Always `"CoreRequestError"`; logs and stack traces show it in place of the generic `"Error"`. */
  readonly name = "CoreRequestError";

  /**
   * The status of the HTTP response that failed the request, for an
   * integration to report to its player as the player's own loader would —
   * a player retries by it. Absent where the failure has no such status: a
   * timeout, a network error, a body of the wrong length, a segment that
   * failed `validateHTTPSegment`, or an answer to a range the core asked for
   * itself (see `RequestError.httpStatus`). Absent
   * too where the request joined an HTTP download that prefetch had started
   * before the player asked: a live segment fetched as soon as the playlist
   * lists it can meet a 404 that the player's own, later request would not.
   */
  readonly httpStatus?: number;

  /**
   * @param type - The specific error type.
   * @param message - Optional message describing the error.
   * @param cause - Optional underlying cause of the error.
   * @param httpStatus - The status for the player to retry by.
   */
  constructor(
    type: "failed" | "aborted",
    message?: string,
    cause?: unknown,
    httpStatus?: number,
  ) {
    super(type, message, cause);
    this.httpStatus = httpStatus;
  }
}

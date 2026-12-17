import { diagnostics } from "./diagnostics.js";
import { HttpRequestExecutor } from "./http-loader.js";
import { runAll } from "./run-all.js";
import { CoreEventMap, DownloadSource, StreamConfig } from "./types.js";
import {
  Playback,
  BandwidthCalculators,
  EngineCallbacks,
  StreamDetails,
  SegmentWithStream,
  StreamWithSegments,
} from "./internal-types.js";
import { P2PLoadersContainer } from "./p2p/loaders-container.js";
import { RequestsContainer } from "./requests/request-container.js";
import { EngineRequest } from "./requests/engine-request.js";
import { failedOnPeerData, type Request } from "./requests/request.js";
import * as QueueUtils from "./utils/queue.js";
import * as LoggerUtils from "./utils/logger.js";
import * as Utils from "./utils/utils.js";
import * as ElectionUtils from "./utils/election.js";
import { PlaybackTimeWindowsConfig } from "./utils/stream.js";
import {
  urgentBufferThresholdFor,
  playerBufferFor,
  type LiveDelay,
} from "./live-delay.js";
import debug from "debug";
import { QueueItem } from "./utils/queue.js";
import { EventTarget } from "./utils/event-target.js";
import { SegmentStorage } from "./segment-storage/index.js";
import { WebTorrentSocketPool } from "./webtorrent/webtorrent-socket-pool/index.js";
import { PlaybackTracker } from "./playback-tracker.js";
import type { PlaybackState } from "./playback.js";

const PEER_UPDATE_LATENCY = 1000;
/** Weight of the newest sample in the running estimate of a stream's segment size. */
const SEGMENT_BYTES_EWMA_ALPHA = 0.3;
/**
 * An HTTP download the yield to an urgent request leaves to finish: one that
 * needs at most this long. Sharing the link with it delays the urgent request
 * by about that much, within the core's own cost that release test 4 allows.
 */
const YIELD_KEEP_SECONDS = 0.25;

export class HybridLoader {
  private readonly requests: RequestsContainer;
  private engineRequest?: EngineRequest;
  private readonly p2pLoaders: P2PLoadersContainer;
  private readonly playbackTracker = new PlaybackTracker();
  private readonly logger: debug.Debugger;
  private levelChangedTimestamp?: number;
  private lastQueueProcessingTimeStamp?: number;
  private prefetchTimerId?: number;
  private readonly diagnosticsToken = diagnostics?.open("HybridLoader");
  /** Running estimate of segment size per stream, from segments already loaded. */
  private readonly segmentBytesByStream = new Map<string, number>();
  private initialHttpDelayTimeoutId?: number;
  private isProcessQueueMicrotaskCreated = false;
  /** A pass scheduled by `requestProcessQueueMicrotask` is running. */
  private isPassRunning = false;
  /** A request settled during the running pass: one more pass follows. */
  private isPassRequestedDuringPass = false;
  /** The urgency threshold last logged, so the log says when it moves. */
  private loggedThreshold?: { threshold: number; source: string };
  private destroyed = false;
  /**
   * The engine request the storage is answering, while it is: this loader's
   * to abort meanwhile, and not the queue's to start a download for.
   */
  private readingFromStorage?: EngineRequest;
  private readonly createdAt = performance.now();
  /** Downloads a yield left to finish, so that each is counted once. */
  private readonly keptForUrgent = new WeakSet<Request>();

  constructor(
    private lastRequestedSegment: Readonly<SegmentWithStream>,
    private readonly streamDetails: Required<Readonly<StreamDetails>>,
    private readonly config: StreamConfig,
    private readonly bandwidthCalculators: BandwidthCalculators,
    private readonly segmentStorage: SegmentStorage,
    private readonly webTorrentSocketPool: WebTorrentSocketPool,
    private readonly eventTarget: EventTarget<CoreEventMap>,
    private readonly peerId: string,
  ) {
    const activeStream = this.lastRequestedSegment.stream;
    this.requests = new RequestsContainer(
      this.requestProcessQueueMicrotask,
      this.bandwidthCalculators,
      this.eventTarget,
    );

    this.p2pLoaders = new P2PLoadersContainer(
      this.lastRequestedSegment.stream,
      this.requests,
      this.segmentStorage,
      this.config,
      this.webTorrentSocketPool,
      this.eventTarget,
      this.peerId,
      this.requestProcessQueueMicrotask,
      // The segment requested last. Its ID is on the scale of the other
      // renditions of its type too: time for DASH, and for HLS the media
      // sequence, which aligned renditions share.
      () => this.lastRequestedSegment.externalId,
    );

    this.logger = debug(`p2pml-core:hybrid-loader-${activeStream.type}`);
    this.logger.color = "coral";

    this.notifyStoragePosition();
    this.setIntervalLoading();
  }

  /**
   * A backup's deadline, and the moment a waiting request becomes urgent,
   * pass with no queue event behind them — a paused player reports nothing,
   * and a report ages between two others — so both are re-checked on a timer
   * as well. Its period is one to two seconds whatever the swarm's size: the
   * deadlines it judges are sub-second multiples of a fetch time, and a
   * period that grew with the peer count would let a request become urgent
   * unfetched with the timer still tens of seconds off.
   * The jitter spreads the passes of peers that started together.
   *
   * Every tick elects, and while a request waits, every tick runs a whole
   * pass, which judges the request again. The election reads the player's
   * last report, the connected peers, the bandwidth samples behind the
   * fetch-time estimate and the HTTP slots in use, and any of them can move
   * with no pass to show for it; tracking which one did would cost more
   * bookkeeping than the passes it saves.
   * A queue is a walk over the stream's segment map up to the segment last
   * requested — sub-millisecond at any length a stream has — and a reporting
   * player already drives that walk once a second through its reports.
   */
  private setIntervalLoading() {
    const period = PEER_UPDATE_LATENCY * (1 + Math.random());
    this.prefetchTimerId = window.setTimeout(() => {
      // `destroy()` clears this timer; a tick after it is one it missed.
      if (this.destroyed) {
        diagnostics?.anomaly("HybridLoader prefetch tick after destroy");
      }
      try {
        if (this.engineRequest?.status === "pending") {
          this.processQueue();
        } else {
          this.prefetchThroughHttp();
        }
      } catch (error) {
        // A custom segment storage is the integrator's code and may throw
        // once; the timer outlives it — for a paused player or a proxy it is
        // all that elects, and a chain ended here would end for the session.
        this.logger("prefetch tick failed: %O", error);
      } finally {
        if (!this.destroyed) this.setIntervalLoading();
      }
    }, period);
  }

  // api method for engines
  async loadSegment(
    segment: Readonly<SegmentWithStream>,
    callbacks: EngineCallbacks,
  ) {
    this.logger(`requests: ${LoggerUtils.getSegmentString(segment)}`);
    const { stream } = segment;
    // Created first, and everything else done inside the try: the request has
    // to be able to fail. A throw from here on — a custom segment storage is
    // the integrator's own code — would otherwise settle nothing, and the
    // player would wait on that promise for ever.
    const engineRequest = new EngineRequest(segment, callbacks);

    try {
      if (stream !== this.lastRequestedSegment.stream) {
        this.logger(`stream changed to ${LoggerUtils.getStreamString(stream)}`);
        this.p2pLoaders.changeCurrentLoader(stream);
        // The active rendition follows from the requested segment; bandwidth
        // measured before the switch says nothing about the new one.
        this.levelChangedTimestamp = performance.now();
      }
      // Every request moves the position, whatever kind it is: one that
      // continues the stream, the first after a seek, or one for media the
      // player holds. See specs/playback-contract.md, "The position".
      this.lastRequestedSegment = segment;
      this.notifyStoragePosition();
      // This loader's request from here, before the storage is read: a
      // custom storage answers asynchronously, and an abort arriving while
      // it does must find the request to abort — or the bytes would be
      // delivered to a player that has moved on, and counted as buffered.
      this.engineRequest?.abort();
      this.engineRequest = engineRequest;

      // The player's request starts with no failed attempts, whatever the
      // prefetch did: the request ends with its own first origin failure,
      // not an earlier one. The attempt under way is not among them, and its
      // tag stays with it. Cleared before the storage is read, so that a
      // failure of that attempt during the read stays the request's.
      const underWay = this.requests.get(segment);
      underWay?.failedAttempts.clear();
      engineRequest.joinedHttpDownload =
        underWay?.status === "loading" && underWay.downloadSource === "http";

      this.segmentStorage.onSegmentRequested(
        stream.swarmId,
        stream.streamSwarmId,
        segment.externalId,
        segment.startTime,
        segment.endTime,
        stream.type,
        this.streamDetails.isLive,
      );

      const hasSegment = this.segmentStorage.hasSegment(
        stream.swarmId,
        stream.streamSwarmId,
        segment.externalId,
      );

      if (hasSegment) {
        this.readingFromStorage = engineRequest;
        let data: ArrayBuffer | undefined;
        try {
          data = await this.segmentStorage.getSegmentData(
            stream.swarmId,
            stream.streamSwarmId,
            segment.externalId,
          );
        } finally {
          if (this.readingFromStorage === engineRequest) {
            this.readingFromStorage = undefined;
          }
        }
        // Aborted while the storage was read: settled, and let go of.
        if (engineRequest.status !== "pending") return;
        // Byte length as well as presence: a stored segment that reads back
        // empty is a storage that let its buffer be detached, and serving it
        // would hand the player nothing while looking like a hit. Load it
        // again instead — at once, because the queue still counts the segment
        // as held and would leave this request waiting on nothing — and say so
        // loudly enough to be found.
        if (data?.byteLength === 0) {
          this.logger(
            `storage returned an empty segment for ${LoggerUtils.getSegmentString(segment)}; loading it again`,
          );
          engineRequest.markAsShouldBeStartedImmediately();
        }

        if (data && data.byteLength > 0) {
          const { queueDownloadRatio } = this.generateQueue();
          engineRequest.resolve(data, this.getBandwidth(queueDownloadRatio));
          this.engineRequest = undefined;
          return;
        }
      }

      this.judgeUrgencyOnArrival(engineRequest);
    } catch (error) {
      this.logger(
        `request failed for ${LoggerUtils.getSegmentString(segment)} in ${LoggerUtils.getStreamString(stream)}`,
        error,
      );
      engineRequest.reject();
      if (this.engineRequest === engineRequest) this.engineRequest = undefined;
    } finally {
      this.requestProcessQueueMicrotask();
    }
  }

  private requestProcessQueueMicrotask = (force = true) => {
    if (this.destroyed) return;
    if (this.isPassRunning) {
      // A request settled during the pass — a peer that completes or fails
      // a download at once. The pass handled the settled requests before
      // it started that download, so the request would wait for some other
      // event to start a pass: one more pass follows this one.
      if (force) this.isPassRequestedDuringPass = true;
      return;
    }
    const now = performance.now();
    if (
      (!force &&
        this.lastQueueProcessingTimeStamp !== undefined &&
        now - this.lastQueueProcessingTimeStamp <= 1000) ||
      this.isProcessQueueMicrotaskCreated
    ) {
      return;
    }
    this.schedulePass(false);
  };

  /**
   * Runs a pass in a microtask. A request that settles during it gets one
   * more pass, but a pass run for that reason gets none: a peer whose channel
   * is closing can fail a download in every pass, and passes that each ask
   * for the next would block the page. A request that succeeded, and that no
   * pass has handled, always gets one: the player may be waiting for it, and
   * successes cannot repeat without end, since a pass stores and removes
   * each one.
   */
  private schedulePass(isAfterPass: boolean) {
    this.isProcessQueueMicrotaskCreated = true;
    const now = performance.now();
    Utils.queueMicrotask(() => {
      let isPassRequested: boolean;
      try {
        // A request settling schedules a pass; an adapter tearing the core
        // down in the same task destroys this loader before it runs. The
        // pass would otherwise reach a storage and P2P loaders already torn
        // down — an integrator's storage that released its backend throws.
        if (this.destroyed) return;
        this.isPassRunning = true;
        this.processQueue();
        this.lastQueueProcessingTimeStamp = now;
      } finally {
        this.isPassRunning = false;
        this.isProcessQueueMicrotaskCreated = false;
        isPassRequested = this.isPassRequestedDuringPass;
        this.isPassRequestedDuringPass = false;
      }
      if (!isPassRequested) return;
      if (isAfterPass && !this.hasUnhandledSuccess()) {
        diagnostics?.count("QueuePass:after-settle:limited");
        return;
      }
      diagnostics?.count("QueuePass:after-settle");
      this.schedulePass(true);
    });
  }

  /** Whether a request succeeded that no pass has handled yet. */
  private hasUnhandledSuccess(): boolean {
    for (const request of this.requests.items()) {
      if (request.status === "succeed" && !request.isHandledByProcessQueue) {
        return true;
      }
    }
    return false;
  }

  /** @returns Whether a segment was stored, which moves the storage usage. */
  private processRequests(
    queueSegmentIds: Set<string>,
    queueDownloadRatio: number,
  ): boolean {
    const { stream } = this.lastRequestedSegment;
    const { httpErrorRetries } = this.config;
    const now = performance.now();
    let stored = false;
    const partials: Request[] = [];
    for (const request of this.requests.items()) {
      const {
        downloadSource: type,
        status,
        segment,
        isHandledByProcessQueue,
      } = request;
      const engineRequest =
        this.engineRequest?.segment === segment
          ? this.engineRequest
          : undefined;

      switch (status) {
        case "loading":
          if (!queueSegmentIds.has(segment.runtimeId) && !engineRequest) {
            // Removed in this pass, so the "aborted" case never sees it.
            if (request.attemptTag === "peer-after-http-failure") {
              diagnostics?.count(
                "SegmentRequest:peer-after-http-failure:aborted",
              );
            }
            request.cancel();
            this.requests.remove(request);
          }
          break;

        case "succeed": {
          if (!type) break;
          const httpFailures = request.failedAttempts.httpAttemptsCount;
          if (request.lastAttemptTag === "peer-after-http-failure") {
            // The player's own attempt after its HTTP failure.
            diagnostics?.count("SegmentRequest:peer-after-http-failure:served");
          } else if (
            type === "p2p" &&
            httpFailures > 0 &&
            httpFailures < httpErrorRetries
          ) {
            // A peer sent the segment after an origin failure, while an HTTP
            // attempt was still allowed: an upper bound of what the wait
            // gave it time for, since the election may have given the retry
            // to another peer meanwhile. Not after the HTTP attempts are
            // spent.
            diagnostics?.count("HttpRetry:served-by-peer");
          }
          if (type === "http") {
            this.p2pLoaders.currentLoader.broadcastAnnouncement();
          }
          if (engineRequest) {
            engineRequest.resolve(
              request.data,
              this.getBandwidth(queueDownloadRatio),
            );
            this.engineRequest = undefined;
          }
          this.requests.remove(request);
          this.noteSegmentBytes(segment, request.data.byteLength);
          this.p2pLoaders.noteDownloadedBytes(
            segment.stream,
            request.data.byteLength,
          );

          this.logger(
            `succeed: ${LoggerUtils.getSegmentString(segment)} (byteLength: ${request.data.byteLength})`,
          );

          // Under the stream the request was made for, which is not always
          // the one last requested: a request of the previous rendition that
          // settles after a switch would otherwise be filed under the new
          // one's identity, and served to the player and to peers as it.
          void this.segmentStorage.storeSegment(
            segment.stream.swarmId,
            segment.stream.streamSwarmId,
            segment.externalId,
            request.data,
            segment.startTime,
            segment.endTime,
            segment.stream.type,
            this.streamDetails.isLive,
          );
          stored = true;
          break;
        }

        case "failed":
          if (type === "http" && !isHandledByProcessQueue) {
            this.p2pLoaders.currentLoader.broadcastAnnouncement();
          }
          if (
            !isHandledByProcessQueue &&
            request.lastAttemptTag === "peer-after-http-failure"
          ) {
            diagnostics?.count("SegmentRequest:peer-after-http-failure:failed");
          }
          // The player's request is ended, or given its peer attempt, by
          // `processEngineRequest`, later in this pass.
          if (
            !engineRequest &&
            !stream.segments.has(request.segment.runtimeId)
          ) {
            request.endKept("left-queue");
            this.requests.remove(request);
            break;
          }
          // Its bytes, from a peer that sent some and stalled, are kept as
          // those of a stopped download are: while the segment is wanted,
          // and within the same limit. A VOD segment stays listed for good,
          // so the request stays after, for its failures, without them.
          if (request.loadedBytes === 0) break;
          if (engineRequest || queueSegmentIds.has(segment.runtimeId)) {
            if (request.keep()) diagnostics?.count("PartialRequest:kept");
            partials.push(request);
          } else {
            request.endKept("left-queue");
            request.clearLoadedBytes();
          }
          break;

        case "not-started":
          this.requests.remove(request);
          break;

        case "aborted":
          if (
            !isHandledByProcessQueue &&
            request.lastAttemptTag === "peer-after-http-failure"
          ) {
            diagnostics?.count(
              "SegmentRequest:peer-after-http-failure:aborted",
            );
          }
          // A download stopped with bytes in hand — to give an urgent
          // request the link, or a slot — is paused, not given up: the next
          // download of the segment, over HTTP or from a peer, goes on from
          // those bytes. Kept while the segment is still wanted.
          if (
            request.loadedBytes > 0 &&
            queueSegmentIds.has(segment.runtimeId)
          ) {
            if (request.keep()) diagnostics?.count("PartialRequest:kept");
            partials.push(request);
            break;
          }
          request.endKept("left-queue");
          this.requests.remove(request);
          break;
      }

      request.markHandledByProcessQueue();
      request.failedAttempts.clearIfStale(now);
    }
    this.limitPartialRequests(partials);
    return stored;
  }

  /**
   * Keeps at most as many paused or failed downloads with bytes as there are
   * download slots, nearest first. Their bytes are held outside the segment
   * storage and its limit, and a download paused far ahead may wait long for
   * the prefetch to reach it. A failed one let go keeps its failures.
   */
  private limitPartialRequests(partials: Request[]) {
    const { simultaneousHttpDownloads, simultaneousP2PDownloads } = this.config;
    const limit = simultaneousHttpDownloads + simultaneousP2PDownloads;
    if (partials.length <= limit) return;
    partials.sort((a, b) => a.segment.startTime - b.segment.startTime);
    for (const request of partials.slice(limit)) {
      request.endKept("dropped-over-limit");
      if (request.status === "failed") request.clearLoadedBytes();
      else this.requests.remove(request);
    }
  }

  private processQueue() {
    const {
      queue,
      queueSegmentIds,
      queueDownloadRatio,
      availableStorageCapacityPercent,
    } = this.generateQueue();
    const stored = this.processRequests(queueSegmentIds, queueDownloadRatio);

    const { simultaneousP2PDownloads } = this.config;

    const initialHttpWaitLeftMs = this.initialHttpWaitLeftMs();
    if (initialHttpWaitLeftMs > 0) {
      this.initialHttpDelayTimeoutId ??= window.setTimeout(() => {
        if (this.destroyed) {
          diagnostics?.anomaly("HybridLoader initial HTTP delay after destroy");
        }
        this.initialHttpDelayTimeoutId = undefined;
        this.requestProcessQueueMicrotask();
      }, initialHttpWaitLeftMs);
    }

    this.processEngineRequest();

    // Prefetch over P2P: a segment in the P2P window from any peer that has
    // it. Nothing in the queue is urgent; HTTP prefetching is the owner's
    // job, decided below.
    for (const { segment, statuses } of queue) {
      if (!statuses.isP2PDownloadable) continue;
      if (this.requests.executingP2PCount >= simultaneousP2PDownloads) break;
      const status = this.requests.get(segment)?.status;
      if (status === "succeed" || status === "loading") continue;
      this.loadThroughP2P(segment);
    }

    // A queue pass runs on every playlist refresh, so the owner of a segment
    // that just appeared fetches it now rather than on the next timer tick.
    // The capacity was measured before the requests that settled this pass
    // were stored; where any was, the brake on prefetching reads it afresh.
    // Exact for the memory storage, which stores synchronously; a custom
    // storage that writes asynchronously may not have landed the bytes yet,
    // and the brake then reads what it would have read anyway. During the
    // start-of-stream wait it returns at once, before it measures the
    // storage.
    this.prefetchThroughHttp(
      queue,
      stored ? undefined : availableStorageCapacityPercent,
    );
  }

  /**
   * The player's request, judged by its urgency. See
   * specs/playback-contract.md, "Urgency".
   *
   * - Urgent: over HTTP at once, with the link to itself: every other HTTP
   *   download of this loader stops, except one about to finish
   *   (`yieldHttpPrefetchTo`), so with kept downloads more than
   *   `simultaneousHttpDownloads` can run. A P2P download of it moves to
   *   HTTP.
   * - Not urgent, with no peer connected, or one the storage answered with
   *   no bytes: over HTTP at once, in a free slot or one taken from the HTTP
   *   download furthest ahead (`freeSlotFor`). Nobody can give the segment,
   *   and no election runs. Nothing else stops.
   * - Not urgent: from a peer that has it. If none has it, the election
   *   decides who fetches it over HTTP (`prefetchThroughHttp`), or it waits;
   *   the buffer drains while it waits, and it becomes urgent in time.
   *
   * The request gets one HTTP attempt, the one it joined included. After it
   * fails at the origin, one attempt goes to a peer that has the segment
   * (`tryPeerAfterHttpFailure`), whatever the urgency, and then the request
   * ends with that failure: retrying is the player's, by its own policy, so
   * each request of the player costs the origin one request, as without P2P.
   */
  private processEngineRequest() {
    const { engineRequest } = this;
    // Not while the storage is answering it: the request is this loader's
    // from before the read so that an abort meanwhile finds it, and a
    // download started for it here would run beside the bytes the storage
    // is about to hand over.
    if (
      engineRequest?.status !== "pending" ||
      engineRequest === this.readingFromStorage
    ) {
      return;
    }
    const { segment } = engineRequest;
    const request = this.requests.get(segment);
    const urgent = this.isUrgent();
    if (urgent && engineRequest.waitingNotUrgent) {
      engineRequest.waitingNotUrgent = false;
      diagnostics?.count("SegmentRequest:became-urgent");
      this.logger(
        `became urgent: ${LoggerUtils.getSegmentString(segment)} (buffer ${this.playbackTracker.bufferAhead().toFixed(2)}s)`,
      );
    }

    const { simultaneousP2PDownloads } = this.config;
    const p2pLoader = this.p2pLoaders.currentLoader;
    const canLoadThroughHttp = this.canStartHttp(request);

    if (request?.status === "loading") {
      if (!urgent) return;
      // Completing from the bytes held: no link to give, nothing to move.
      if (request.isCompletingFromHeldBytes) return;
      if (request.downloadSource === "http") {
        // Already coming over HTTP — perhaps fetched as the owner's prefetch
        // before it was urgent: it has the link to itself from now on.
        this.yieldHttpPrefetchTo(segment);
      } else if (
        canLoadThroughHttp &&
        request.attemptTag !== "peer-after-http-failure"
      ) {
        request.cancel();
        this.yieldHttpPrefetchTo(segment);
        this.loadThroughHttp(segment, "high");
      }
      return;
    }
    if (request?.status === "succeed") return;

    // Every byte is held already — an attempt failed or stopped after its
    // last chunk: complete from them, as the source that sent them, before
    // any source is chosen. Otherwise a P2P attempt would be counted, and a
    // download stopped to free a peer, for bytes HTTP had sent.
    if (request && this.completeFromHeldBytes(request)) {
      diagnostics?.count("SegmentRequest:completed-from-held-bytes");
      return;
    }

    // The origin failed it since the player asked — the player's arrival
    // cleared older failures: a peer that has it gets one attempt, and then
    // the request ends, with the failure the player retries by. Also when
    // that attempt was stopped rather than failed: the request has had its
    // one HTTP attempt.
    const httpFailure = request?.failedAttempts.lastHttpFailure;
    if (request && httpFailure) {
      if (this.tryPeerAfterHttpFailure(request)) return;
      this.engineRequest = undefined;
      engineRequest.reject(httpFailure);
      return;
    }
    // With HTTP off (`httpErrorRetries` 0), a failure from a peer since the
    // player asked ends the request: it has no HTTP attempt to wait for.
    if (
      request?.status === "failed" &&
      request.failedAttempts.lastAttempt &&
      this.config.httpErrorRetries === 0
    ) {
      this.engineRequest = undefined;
      engineRequest.reject();
      return;
    }

    if (urgent && canLoadThroughHttp) {
      this.yieldHttpPrefetchTo(segment);
      this.loadThroughHttp(segment, "high");
      return;
    }
    const startNow =
      urgent ||
      p2pLoader.connectedPeerCount === 0 ||
      engineRequest.shouldBeStartedImmediately;
    if (startNow && canLoadThroughHttp && this.freeSlotFor(segment, "http")) {
      this.loadThroughHttp(segment, "high");
      return;
    }

    // Not urgent, or no HTTP for it — before the initial HTTP delay ends, or
    // with HTTP off: from a peer that has it. Only a request that must start
    // now takes a slot from prefetch to do so.
    if (
      p2pLoader.isSegmentLoadingOrLoadedBySomeone(segment) &&
      (startNow
        ? this.freeSlotFor(segment, "p2p")
        : this.requests.executingP2PCount < simultaneousP2PDownloads)
    ) {
      this.loadThroughP2P(segment);
    }
  }

  /**
   * Gives a player's request whose HTTP attempt failed at the origin its one
   * P2P attempt, before the request ends: a peer that has all of the segment
   * sends it, and the player is not left to its retries while a peer has the
   * segment. One attempt per request: a peer that fails too delays the
   * player by one P2P timeout at most. A peer that is still downloading the
   * segment is not asked; it is the one most likely to fail. See
   * specs/playback-contract.md, "Urgency".
   *
   * The attempt is tagged, so an urgent pass knows it from a P2P prefetch,
   * which it moves to HTTP as any other: a P2P prefetch can follow a failed
   * HTTP prefetch, and the failed attempts alone would not tell them apart.
   * The tag stays in the failed attempts, which the player's next request
   * for the segment clears, so that request has an attempt of its own.
   *
   * @returns Whether the P2P attempt started.
   */
  private tryPeerAfterHttpFailure(request: Request): boolean {
    const { failedAttempts } = request;
    if (
      request.status !== "failed" ||
      failedAttempts.lastAttempt?.downloadSource !== "http" ||
      // Failed on a peer's bytes or size, not at the origin: no peer
      // attempt, and the request ends.
      failedOnPeerData(failedAttempts.lastAttempt) ||
      failedAttempts.hasTag("peer-after-http-failure")
    ) {
      return false;
    }
    // Each way this ends is counted; a request whose attempt does not start
    // ends at once.
    const { segment } = request;
    const p2pLoader = this.p2pLoaders.currentLoader;
    if (!p2pLoader.isSegmentLoadedBySomeone(segment)) {
      diagnostics?.count("SegmentRequest:peer-after-http-failure:no-peer");
      return false;
    }
    if (p2pLoader.freePeerFor(segment)) {
      diagnostics?.count("Prefetch:peer-freed-for-player");
    }
    if (
      !this.freeSlotFor(segment, "p2p") ||
      !p2pLoader.downloadSegment(segment, "peer-after-http-failure")
    ) {
      diagnostics?.count("SegmentRequest:peer-after-http-failure:no-free-peer");
      return false;
    }
    diagnostics?.count("SegmentRequest:peer-after-http-failure");
    this.logger(
      `HTTP failed for the player's ${LoggerUtils.getSegmentString(segment)}; trying a peer that has it`,
    );
    // A peer whose channel is closing fails the attempt at once. This pass
    // has handled the settled requests already, and a request that settles
    // during a pass starts no other: the request ends now, and the failure
    // is counted here.
    if (failedAttempts.hasTag("peer-after-http-failure")) {
      diagnostics?.count("SegmentRequest:peer-after-http-failure:failed");
      return false;
    }
    return true;
  }

  /**
   * Gives the link to an urgent request: stops every HTTP download of this
   * loader that is not for `segment`, except one that will finish within
   * `YIELD_KEEP_SECONDS` at its speed so far. An owner's prefetch keeps its
   * HTTP slots busy, and beside it the player's request downloads slower than
   * it would without P2P. A stopped download keeps its bytes, so the stop is a
   * pause. P2P downloads go on — they are what P2P is for, and a peer's
   * upload rarely fills a viewer's link. See specs/playback-contract.md,
   * "Urgency".
   */
  private yieldHttpPrefetchTo(segment: SegmentWithStream) {
    let stopped = false;
    for (const request of this.requests.loadingHttpRequests()) {
      // One that completes from its bytes uses no link: stopping it would
      // only start the same validation again.
      if (request.segment === segment || request.isCompletingFromHeldBytes) {
        continue;
      }
      // One about to finish keeps going: stopped, its segment would be
      // missing from the store when the player asks for it next, and that
      // request would be urgent in turn.
      const secondsLeft = request.secondsToComplete;
      if (secondsLeft !== undefined && secondsLeft <= YIELD_KEEP_SECONDS) {
        if (!this.keptForUrgent.has(request)) {
          this.keptForUrgent.add(request);
          diagnostics?.count("Prefetch:kept-for-urgent");
          this.logger(
            `kept ${LoggerUtils.getSegmentString(request.segment)} for the urgent ${LoggerUtils.getSegmentString(segment)}: ${secondsLeft.toFixed(2)}s left`,
          );
        }
        continue;
      }
      request.cancel();
      stopped = true;
      diagnostics?.count("Prefetch:yielded-to-urgent");
      this.logger(
        `stopped ${LoggerUtils.getSegmentString(request.segment)} for the urgent ${LoggerUtils.getSegmentString(segment)}`,
      );
    }
    // Peers wait on a segment this peer announced as loading; tell them it
    // stopped. Announcements in one task go out as one.
    if (stopped) this.p2pLoaders.currentLoader.broadcastAnnouncement();
  }

  /**
   * Whether the player's urgent request is downloading over HTTP: the HTTP
   * prefetch then starts nothing until it ends.
   */
  private isUrgentRequestOnHttp(): boolean {
    const { engineRequest } = this;
    if (engineRequest?.status !== "pending") return false;
    const request = this.requests.get(engineRequest.segment);
    return (
      request?.status === "loading" &&
      request.downloadSource === "http" &&
      this.isUrgent()
    );
  }

  /** Whether a slot of `source` is free for `segment`, freeing one if not. */
  private freeSlotFor(
    segment: SegmentWithStream,
    source: DownloadSource,
  ): boolean {
    const executing =
      source === "http"
        ? this.requests.executingHttpCount
        : this.requests.executingP2PCount;
    const limit =
      source === "http"
        ? this.config.simultaneousHttpDownloads
        : this.config.simultaneousP2PDownloads;
    return executing < limit || this.abortFurthestDownloadFor(segment, source);
  }

  /**
   * Whether a request the player makes now is urgent: its buffer is below the
   * urgency threshold, at the rate it plays. See specs/playback-contract.md,
   * "Urgency".
   */
  private isUrgent(): boolean {
    return (
      this.playbackTracker.bufferAhead() <
      this.urgentBufferThreshold() * this.playbackTracker.rate()
    );
  }

  /**
   * Counts and logs the urgency of a request the storage cannot serve, as it
   * arrives; a request that is not urgent is remembered, to count it again
   * if it becomes urgent while it waits.
   */
  private judgeUrgencyOnArrival(engineRequest: EngineRequest) {
    const urgent = this.isUrgent();
    diagnostics?.count(
      urgent ? "SegmentRequest:urgent" : "SegmentRequest:not-urgent",
    );
    engineRequest.waitingNotUrgent = !urgent;
    this.logger(
      `${urgent ? "urgent" : "not urgent"}: ${LoggerUtils.getSegmentString(engineRequest.segment)} (buffer ${this.playbackTracker.bufferAhead().toFixed(2)}s, threshold ${this.urgentBufferThreshold().toFixed(2)}s)`,
    );
  }

  // api method for engines
  abortSegmentRequest(segmentRuntimeId: string) {
    if (this.engineRequest?.segment.runtimeId !== segmentRuntimeId) return;
    this.engineRequest.abort();
    this.logger(
      "abort: ",
      LoggerUtils.getSegmentString(this.engineRequest.segment),
    );
    this.engineRequest = undefined;
    this.requestProcessQueueMicrotask();
  }

  /**
   * Completes `request` from the bytes it holds, if it holds all of them: as
   * HTTP's, validated only where `validateHTTPSegment` is set, for HTTP bytes
   * only; as the owning peer's, validated, for a peer's — a failure closes
   * that peer.
   *
   * @returns Whether the request was complete and is being completed.
   */
  private completeFromHeldBytes(request: Request): boolean {
    return request.tryCompleteByLoadedBytes(
      undefined,
      { onAbort: () => undefined },
      this.config,
      (peerId, cause) =>
        this.p2pLoaders.closePeer(request.segment.stream, peerId, cause),
    );
  }

  /**
   * @param priority - `"high"` for a segment the player has requested, so
   * that the browser serves it before prefetch where it can: on HTTP/2 and
   * HTTP/3 it gets the bandwidth first, and on any protocol it leaves the
   * browser's queue for the host first. `"low"` for prefetch.
   */
  private loadThroughHttp(
    segment: SegmentWithStream,
    priority: RequestPriority,
  ) {
    const request = this.requests.getOrCreateRequest(segment);
    // An attempt started now is the player's own: its status is the player's.
    if (this.engineRequest?.segment === segment) {
      this.engineRequest.joinedHttpDownload = false;
    }
    // Only prefetch retries: a player's request ends with its HTTP failure.
    if (request.failedAttempts.httpAttemptsCount > 0) {
      diagnostics?.count("HttpRetry:after-wait");
    }
    const executor = new HttpRequestExecutor(
      request,
      this.config,
      this.eventTarget,
      priority,
      // A peer whose bytes this download went on from, found wrong once
      // HTTP finished it: its connection is closed, as for its own download.
      (peerId, cause) =>
        this.p2pLoaders.closePeer(segment.stream, peerId, cause),
    );
    executor.execute();
    this.p2pLoaders.currentLoader.broadcastAnnouncement();
  }

  /**
   * Whether an HTTP attempt may start for the request now, as far as the
   * request goes: not during the start-of-stream wait, not once its HTTP
   * attempts are spent (`httpErrorRetries`), and not while a retry waits.
   * The wait and the limit above 1 are prefetch's: a player's request ends
   * with its first origin failure, and starts with none; a limit of 0 keeps
   * it off HTTP too. Every HTTP start of a request asks this; free slots, the
   * link an urgent request holds and the election are each caller's own.
   */
  private canStartHttp(request: Request | undefined): boolean {
    return (
      !this.isInitialHttpWait() &&
      (request?.failedAttempts.httpAttemptsCount ?? 0) <
        this.config.httpErrorRetries &&
      !this.isHttpRetryWaiting(request)
    );
  }

  /**
   * Whether HTTP is still held back at the start of the stream, for
   * `httpDownloadInitialTimeoutMs`, so that the peers met in that time can
   * serve the first segments.
   */
  private isInitialHttpWait(): boolean {
    return this.initialHttpWaitLeftMs() > 0;
  }

  /** How long the start-of-stream wait has left: zero or less once it is over. */
  private initialHttpWaitLeftMs(): number {
    return (
      this.config.httpDownloadInitialTimeoutMs -
      (performance.now() - this.createdAt)
    );
  }

  /**
   * Whether the request's next HTTP attempt must still wait after an HTTP
   * failure (`httpRetryAt`). A queue pass, or the prefetch timer every one to
   * two seconds, starts it once the wait is over.
   */
  private isHttpRetryWaiting(request: Request | undefined): boolean {
    const retryAt = request?.failedAttempts.httpRetryAt;
    return retryAt !== undefined && performance.now() < retryAt;
  }

  private loadThroughP2P(segment: SegmentWithStream) {
    this.p2pLoaders.currentLoader.downloadSegment(segment);
  }

  /**
   * HTTP prefetching of segments nobody has yet: fetches the ones this peer
   * owns before its player asks. Each candidate has one elected owner among
   * the connected peers (see specs/prefetch.md); the owner fetches at once,
   * everyone else waits for its announcement and takes the segment over P2P.
   * The others are ranked as backups by the same scores. A backup acts only
   * on the segment its own player has requested, and steps in only when
   * waiting any longer would risk the request becoming urgent first — judged
   * from the time left until then and the fetch time this peer expects.
   * Before the request there is no deadline to judge: the core keeps no
   * playhead to measure one from.
   *
   * @param queue - The queue of the pass this runs at the end of. Generating
   * one walks the stream's segments from the first to the one last requested,
   * which is the length of the stream on a long VOD, so a pass generates one
   * queue and uses it twice. The prefetch timer has no pass behind it and
   * passes nothing.
   * @param capacityPercent - The storage capacity the pass measured for that
   * queue; measuring walks the whole segment cache, so a pass measures once.
   */
  private prefetchThroughHttp(
    queue?: readonly QueueItem[],
    capacityPercent?: number,
  ) {
    // Nothing may start during the start-of-stream wait (`canStartHttp`):
    // return before the storage is measured.
    if (this.isInitialHttpWait()) return;
    // An urgent request has the link to itself while it downloads.
    if (this.isUrgentRequestOnHttp()) return;

    // Nothing to elect without peers — checked before measuring the storage,
    // which walks the whole segment cache.
    const p2pLoader = this.p2pLoaders.currentLoader;
    if (!p2pLoader.connectedPeerCount) return;

    const availableStorageCapacityPercent =
      capacityPercent ?? this.getAvailableStorageCapacityPercent();
    const requested =
      this.engineRequest?.status === "pending"
        ? this.engineRequest.segment.runtimeId
        : undefined;
    // A nearly full storage stops prefetch: the segments the player has not
    // asked for. The one it has asked for is fetched all the same — the
    // storage makes room for it — and still by the election: left out, a
    // request that is not urgent would wait for its buffer to drain, and so
    // would every peer that waits for this one as its owner.
    const onlyRequested = availableStorageCapacityPercent <= 10;
    if (onlyRequested && requested === undefined) return;

    const { simultaneousHttpDownloads } = this.config;
    const peerIds = Array.from(p2pLoader.connectedPeerIds);
    const { http } = this.bandwidthCalculators;
    const measuredBandwidth = Math.max(
      http.getBandwidthLoadingOnly(10),
      http.getBandwidthLoadingOnly(30),
    );
    const items =
      queue ??
      QueueUtils.generateQueue(
        this.lastRequestedSegment,
        this.playback(),
        this.timeWindows(),
        p2pLoader,
        availableStorageCapacityPercent,
      );

    for (const { segment, statuses } of items) {
      if (this.requests.executingHttpCount >= simultaneousHttpDownloads) break;
      if (onlyRequested && segment.runtimeId !== requested) continue;
      if (
        !statuses.isHttpDownloadable ||
        statuses.isP2PDownloadable ||
        this.segmentStorage.hasSegment(
          segment.stream.swarmId,
          segment.stream.streamSwarmId,
          segment.externalId,
        )
      ) {
        continue;
      }
      const request = this.requests.get(segment);
      if (request?.status === "loading" || request?.status === "succeed") {
        continue;
      }
      if (!this.canStartHttp(request)) continue;

      const rank = ElectionUtils.rankForSegment(
        this.peerId,
        peerIds,
        segment.externalId,
      );
      if (rank > 0) {
        if (segment.runtimeId !== requested) continue;
        const secondsLeft = ElectionUtils.secondsToUrgent(
          this.playbackTracker.bufferAhead(),
          this.urgentBufferThreshold(),
          this.playbackTracker.rate(),
        );
        const estimatedFetchSeconds = this.estimateFetchSeconds(
          segment,
          measuredBandwidth,
        );
        if (
          !ElectionUtils.shouldFetchNow({
            rank,
            secondsLeft,
            estimatedFetchSeconds,
          })
        ) {
          continue;
        }
      }

      this.logger(
        `prefetch ${LoggerUtils.getSegmentString(segment)} as ${rank === 0 ? "owner" : `backup #${rank}`}`,
      );
      // The player's own segment comes before prefetch, also against the
      // other stream's loader and the browser's queue for the host.
      this.loadThroughHttp(
        segment,
        segment.runtimeId === requested ? "high" : "low",
      );
    }
  }

  /**
   * Expected wall-clock seconds to fetch the segment over HTTP: its size,
   * estimated from segments of the same stream already loaded or else from
   * the stream's bitrate, over the throughput HTTP transfers have achieved.
   * With no transfer measured yet the link is assumed to run at the stream's
   * bitrate, which errs on the side of stepping in early.
   *
   * @param measured - HTTP throughput measured for the pass, the same for
   * every segment it elects.
   */
  private estimateFetchSeconds(
    segment: SegmentWithStream,
    measured: number,
  ): number {
    const { stream } = segment;
    const duration = Math.max(0, segment.endTime - segment.startTime);
    const bitrate = stream.properties.bitrate ?? 0;

    const bytes =
      this.segmentBytesByStream.get(stream.runtimeId) ??
      (bitrate * duration) / 8;
    if (bytes <= 0) return duration;

    const bandwidth = measured > 0 ? measured : bitrate;
    if (bandwidth <= 0) return duration;

    return (bytes * 8) / bandwidth;
  }

  private noteSegmentBytes(segment: SegmentWithStream, bytes: number) {
    if (bytes <= 0) return;
    const key = segment.stream.runtimeId;
    const previous = this.segmentBytesByStream.get(key);
    this.segmentBytesByStream.set(
      key,
      previous === undefined
        ? bytes
        : previous + SEGMENT_BYTES_EWMA_ALPHA * (bytes - previous),
    );
  }

  /**
   * Frees a slot for the player's request that must start now: aborts the
   * loading download of `source` furthest ahead that is not for `segment`.
   */
  private abortFurthestDownloadFor(
    segment: SegmentWithStream,
    source: DownloadSource,
  ): boolean {
    let furthest: Request | undefined;
    for (const request of this.requests.items()) {
      // One completing from the bytes held frees no peer and no link.
      if (
        request.downloadSource !== source ||
        request.status !== "loading" ||
        request.isCompletingFromHeldBytes ||
        request.segment === segment
      ) {
        continue;
      }
      if (!furthest || request.segment.startTime > furthest.segment.startTime) {
        furthest = request;
      }
    }
    if (!furthest) return false;
    furthest.cancel();
    return true;
  }

  private getAvailableStorageCapacityPercent(): number {
    const { totalCapacity, usedCapacity } = this.segmentStorage.getUsage();
    return 100 - (usedCapacity / totalCapacity) * 100;
  }

  /** The two windows a pass prefetches by. */
  private timeWindows(): PlaybackTimeWindowsConfig {
    const { httpDownloadTimeWindow, p2pDownloadTimeWindow } = this.config;
    return { httpDownloadTimeWindow, p2pDownloadTimeWindow };
  }

  /** Where the windows are measured from, and the rate that sizes them. */
  private playback(): Playback {
    return {
      position: this.lastRequestedSegment.startTime,
      rate: this.playbackTracker.rate(),
    };
  }

  /**
   * The buffer below which a request is urgent. It is derived from the live
   * placement where none is configured — half of what the player buffers, see
   * `urgentBufferThresholdFor` — and the derivation is logged when it first
   * resolves and whenever it moves, so a stream that shares little can be
   * read against the geometry it was judged on.
   */
  private urgentBufferThreshold(): number {
    const configured = this.config.urgentBufferThreshold;
    const target = this.streamDetails.isLive
      ? this.streamDetails.liveTarget
      : undefined;
    const threshold = urgentBufferThresholdFor(configured, target);
    this.logThreshold(threshold, configured, target);
    return threshold;
  }

  /**
   * Says where the threshold came from, not merely whether a number was
   * configured: on live the geometry caps what an integrator asks for, and
   * this line is the only place that is visible. Reporting a capped threshold
   * as theirs is what would send someone looking for the bug in their own
   * configuration.
   */
  private logThreshold(
    threshold: number,
    configured: number | undefined,
    target: LiveDelay | undefined,
  ) {
    const seconds = (value: number) => Number(value.toFixed(2));
    // `urgentBufferThresholdFor` returns the configured number itself where
    // it stands, so anything else is the geometry having capped it.
    let source: string;
    if (configured === undefined) source = target ? "derived" : "default";
    else if (threshold === configured) source = "configured";
    else source = `configured ${seconds(configured)}s, capped by the window`;

    const last = this.loggedThreshold;
    // Segment durations are not exact multiples, so a derived threshold
    // drifts by fractions of a second between refreshes; only half a segment
    // is a change of the threshold itself.
    const tolerance = target ? target.segment / 2 : 0;
    if (
      last?.source === source &&
      Math.abs(last.threshold - threshold) <= tolerance
    ) {
      return;
    }
    this.loggedThreshold = { threshold, source };
    if (target) {
      this.logger(
        "urgency threshold %ss (%s): live delay %ss, segment %ss, player buffer %ss",
        seconds(threshold),
        source,
        seconds(target.delay),
        seconds(target.segment),
        seconds(playerBufferFor(target)),
      );
    } else {
      this.logger(
        "urgency threshold %ss (%s), no live window",
        seconds(threshold),
        source,
      );
    }
  }

  private generateQueue() {
    const queue: QueueItem[] = [];
    const queueSegmentIds = new Set<string>();
    let maxPossibleLength = 0;
    let alreadyLoadedCount = 0;

    const availableStorageCapacityPercent =
      this.getAvailableStorageCapacityPercent();
    for (const item of QueueUtils.generateQueue(
      this.lastRequestedSegment,
      this.playback(),
      this.timeWindows(),
      this.p2pLoaders.currentLoader,
      availableStorageCapacityPercent,
    )) {
      maxPossibleLength++;
      const { segment } = item;

      if (
        this.segmentStorage.hasSegment(
          segment.stream.swarmId,
          segment.stream.streamSwarmId,
          segment.externalId,
        ) ||
        this.requests.get(segment)?.status === "succeed"
      ) {
        alreadyLoadedCount++;
        continue;
      }
      queue.push(item);
      queueSegmentIds.add(segment.runtimeId);
    }

    return {
      queue,
      queueSegmentIds,
      maxPossibleLength,
      alreadyLoadedCount,
      queueDownloadRatio:
        maxPossibleLength !== 0 ? alreadyLoadedCount / maxPossibleLength : 0,
      availableStorageCapacityPercent,
    };
  }

  private getBandwidth(queueDownloadRatio: number) {
    const { http, all } = this.bandwidthCalculators;
    const activeLevelBitrate =
      this.lastRequestedSegment.stream.properties.bitrate ?? 0;
    if (activeLevelBitrate === 0) {
      return all.getBandwidthLoadingOnly(3);
    }

    const bandwidth = Math.max(
      all.getBandwidth(30, this.levelChangedTimestamp),
      all.getBandwidth(60, this.levelChangedTimestamp),
      all.getBandwidth(90, this.levelChangedTimestamp),
    );

    if (queueDownloadRatio >= 0.8 || bandwidth >= activeLevelBitrate * 0.9) {
      return Math.max(
        all.getBandwidthLoadingOnly(1),
        all.getBandwidthLoadingOnly(3),
        all.getBandwidthLoadingOnly(5),
      );
    }

    const httpRealBandwidth = Math.max(
      http.getBandwidthLoadingOnly(1),
      http.getBandwidthLoadingOnly(3),
      http.getBandwidthLoadingOnly(5),
    );

    return Math.max(bandwidth, httpRealBandwidth);
  }

  sendBroadcastAnnouncement(sendEmptySegmentsAnnouncement = false) {
    this.p2pLoaders.currentLoader.broadcastAnnouncement(
      sendEmptySegmentsAnnouncement,
    );
  }

  /**
   * Takes the player's report. A request that waits is judged again at once
   * when the report shows it has become urgent; otherwise a pass follows at
   * most once a second, as reports come several times a second.
   *
   * @param at - When the report was made, for a loader created after it.
   */
  updatePlayback(state: PlaybackState, at?: number) {
    const rateChanged = this.playbackTracker.report(state, at);
    if (rateChanged) this.notifyStoragePosition();
    const request = this.engineRequest;
    const becameUrgent =
      request?.status === "pending" &&
      request.waitingNotUrgent &&
      this.isUrgent();
    this.requestProcessQueueMicrotask(becameUrgent || rateChanged);
  }

  /**
   * Tells the store the position: the start of the segment requested last,
   * on the manifest timeline, as its segment times are. See
   * specs/playback-contract.md, "What the segment store receives". A custom
   * storage is the integrator's code and free to throw; a throw here would
   * be a request that never settles, or a loader that never exists.
   */
  private notifyStoragePosition() {
    for (const failure of runAll([
      () =>
        this.segmentStorage.onPlaybackUpdated(
          this.lastRequestedSegment.startTime,
          this.playbackTracker.rate(),
          this.lastRequestedSegment.stream.type,
        ),
    ])) {
      this.logger("the storage refused the position: %O", failure);
    }
  }

  updateStream(stream: StreamWithSegments) {
    if (stream !== this.lastRequestedSegment.stream) return;
    this.logger(`update stream: ${LoggerUtils.getStreamString(stream)}`);
    this.requestProcessQueueMicrotask();
  }

  destroy() {
    diagnostics?.close(this.diagnosticsToken, "destroyed");
    this.destroyed = true;
    clearTimeout(this.prefetchTimerId);
    clearTimeout(this.initialHttpDelayTimeoutId);
    this.engineRequest?.abort();
    this.requests.destroy();
    this.p2pLoaders.destroy();
  }
}

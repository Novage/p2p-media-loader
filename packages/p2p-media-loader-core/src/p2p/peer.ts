import { diagnostics, type DiagnosticsToken } from "../diagnostics.js";
import debug from "debug";
import { AttemptTag, Request, RequestControls } from "../requests/request.js";
import {
  CoreEventMap,
  PeerRequestErrorType,
  RequestError,
  PeerError,
  PeerErrorType,
  PeerWarning,
} from "../types.js";
import { SegmentWithStream } from "../internal-types.js";
import * as Command from "./commands/index.js";
import { PeerProtocol, PeerConfig } from "./peer-protocol.js";
import { EventTarget } from "../utils/event-target.js";
import {
  BandwidthCalculator,
  type BandwidthDownload,
} from "../bandwidth-calculator.js";
const { PeerCommandType } = Command;
type PeerEventHandlers = {
  onSegmentRequested: (
    peer: Peer,
    segmentId: number,
    requestId: number,
    byteFrom?: number,
  ) => void;
  onSegmentsAnnouncement: () => void;
  onWarning: (warning: PeerWarning) => void;
};

export class Peer {
  readonly #peerProtocol;
  #downloadingContext?: {
    request: Request;
    controls: RequestControls;
    isSegmentDataCommandReceived: boolean;
    requestId: number;
  };
  #loadedSegments = new Set<number>();
  #httpLoadingSegments = new Set<number>();
  #consecutiveTimeouts = 0;
  readonly #bandwidthCalculator = new BandwidthCalculator();
  /** The segment download under way, as the calculator measures it. */
  #bandwidthDownload?: BandwidthDownload;
  #cachedDownloadBandwidth = { value: 0, timestamp: 0 };
  #logger = debug("p2pml-core:peer");
  #nextRequestId = 0;
  #latestRequestedUploadRequestId?: number;
  #isDestroyed = false;
  readonly connectedAt = performance.now();

  readonly #closeConnection: (error?: PeerError) => void;
  readonly #diagnosticsToken: DiagnosticsToken | undefined;
  readonly #eventHandlers: PeerEventHandlers;
  readonly #peerConfig: PeerConfig;

  /**
   * This side's `p2pMaxSegmentSize` for the connection, for upload and
   * download, as taken when the connection was made.
   */
  get maxSegmentSize() {
    return this.#peerConfig.p2pMaxSegmentSize;
  }

  get isDestroyed() {
    return this.#isDestroyed;
  }

  constructor(
    public readonly id: string,
    readonly channel: RTCDataChannel,
    closeConnection: (error?: PeerError) => void,
    eventHandlers: PeerEventHandlers,
    peerConfig: PeerConfig,
    readonly eventTarget: EventTarget<CoreEventMap>,
  ) {
    this.#closeConnection = closeConnection;
    this.#diagnosticsToken = diagnostics?.open("Peer", id.slice(-6));
    this.#eventHandlers = eventHandlers;
    this.#peerConfig = peerConfig;

    this.#peerProtocol = new PeerProtocol(
      channel,
      peerConfig,
      {
        onSegmentChunkReceived: this.#onSegmentChunkReceived,
        onCommandReceived: (command) =>
          void this.#onCommandReceived(command).catch((error: unknown) => {
            this.#logger("error processing command %O: %O", command, error);
            this.destroy(
              false,
              new PeerError(
                "protocol-violation",
                error instanceof Error
                  ? error.message
                  : "Error processing command",
                error,
              ),
            );
          }),
        onProtocolError: (error) => {
          this.destroy(
            false,
            new PeerError(
              "protocol-violation",
              error instanceof Error ? error.message : "Protocol error",
              error,
            ),
          );
        },
      },
      eventTarget,
      id,
    );
  }

  get downloadingSegment(): SegmentWithStream | undefined {
    return this.#downloadingContext?.request.segment;
  }

  get isUploadingSegment(): boolean {
    return this.#peerProtocol.getUploadingRequestId() !== undefined;
  }

  getDownloadBandwidth(): number {
    const now = performance.now();
    // Cache the array iteration math for 1000ms to preserve O(1) hot path efficiency during rapid queue segment evaluations
    if (now - this.#cachedDownloadBandwidth.timestamp > 1000) {
      // A window wide enough to span several segments, so one slow chunk does
      // not make a good peer look unusable.
      this.#cachedDownloadBandwidth.value =
        this.#bandwidthCalculator.getBandwidthLoadingOnly(15);
      this.#cachedDownloadBandwidth.timestamp = now;
    }
    return this.#cachedDownloadBandwidth.value;
  }

  getSegmentStatus(
    segment: SegmentWithStream,
  ): "loaded" | "http-loading" | undefined {
    const { externalId } = segment;
    if (this.#loadedSegments.has(externalId)) return "loaded";
    if (this.#httpLoadingSegments.has(externalId)) return "http-loading";
  }

  #onCommandReceived = async (command: Command.PeerCommand) => {
    switch (command.c) {
      case PeerCommandType.SegmentsAnnouncement:
        this.#loadedSegments = new Set(command.l);
        this.#httpLoadingSegments = new Set(command.p);
        this.#eventHandlers.onSegmentsAnnouncement();
        break;

      case PeerCommandType.SegmentRequest:
        this.#latestRequestedUploadRequestId = command.r;
        this.#peerProtocol.stopUploadingSegmentData();
        this.#eventHandlers.onSegmentRequested(
          this,
          command.i,
          command.r,
          command.b,
        );
        break;

      case PeerCommandType.SegmentData:
        {
          if (!this.#downloadingContext) break;
          if (this.#downloadingContext.isSegmentDataCommandReceived) break;

          const { request, requestId } = this.#downloadingContext;
          if (
            request.segment.externalId !== command.i ||
            requestId !== command.r
          ) {
            break;
          }

          // A peer answering with a segment of no bytes at all. Accepting it
          // would store an empty segment, announce it, and pass it on: one
          // peer's defect becomes the swarm's. A peer that has nothing to
          // send says so with SegmentAbsent. Zero is only meaningful as the
          // remainder of a resumed transfer, where the bytes are already here.
          if (command.s === 0 && request.loadedBytes === 0) {
            this.#destroyOnPeerError(
              "bytes-length-mismatch",
              "Peer sent a segment of zero length",
            );
            break;
          }

          // No segment has a negative size. Kept, it would stay on the request
          // for the next attempts.
          if (command.s < 0) {
            this.#destroyOnPeerError(
              "protocol-violation",
              "Peer sent a negative segment size",
              request.heldBytes.hasBytesFrom(this.id),
            );
            break;
          }

          this.#downloadingContext.isSegmentDataCommandReceived = true;

          if (request.totalBytes === undefined) {
            const totalBytes = request.loadedBytes + command.s;
            // Past the bound, the tab would hold whatever the peer goes on
            // sending.
            if (totalBytes > this.#peerConfig.p2pMaxSegmentSize) {
              this.#destroyOnPeerError(
                "protocol-violation",
                "Peer sent a segment size over p2pMaxSegmentSize",
                request.heldBytes.hasBytesFrom(this.id),
              );
              break;
            }
            request.setTotalBytes(totalBytes);
          } else if (request.totalBytes - request.loadedBytes !== command.s) {
            const sizeFrom = request.heldBytes.sizePeer;
            if (sizeFrom !== undefined && sizeFrom !== this.id) {
              // Another peer gave the size, and the two disagree: nothing
              // tells which one is right. Neither is closed; the bytes and
              // the size are dropped, and the next attempt starts at 0.
              this.#sendCancelSegmentRequestCommand(request.segment, requestId);
              request.clearLoadedBytes();
              this.#cancelSegmentDownloading("p2p-segment-size-conflict");
            } else {
              // HTTP or the byte range gave the size, or this peer did: this
              // peer is wrong. Bytes it did not send are kept.
              this.#destroyOnPeerError(
                "bytes-length-mismatch",
                "Peer response bytes length mismatch",
                request.heldBytes.hasBytesFrom(this.id),
              );
            }
          }
        }
        break;

      case PeerCommandType.SegmentDataSendingCompleted: {
        const downloadingContext = this.#downloadingContext;

        if (!downloadingContext?.isSegmentDataCommandReceived) return;

        const { request, controls, requestId } = downloadingContext;

        const isWrongSegment =
          request.segment.externalId !== command.i || requestId !== command.r;

        if (isWrongSegment) {
          this.#destroyOnPeerError(
            "protocol-violation",
            "Peer protocol violation",
          );
          return;
        }

        if (!request.heldBytes.isComplete) {
          this.#destroyOnPeerError(
            "bytes-length-mismatch",
            "Peer response bytes length mismatch",
          );
          return;
        }

        const isValid = await request.validateData(
          this.#peerConfig.validateP2PSegment,
        );

        if (this.#isDestroyed) return;
        if (this.#downloadingContext !== downloadingContext) return;

        if (!isValid) {
          this.#destroyOnPeerError(
            "validation-failed",
            "P2P segment validation failed",
          );
          return;
        }

        this.#consecutiveTimeouts = 0;
        controls.completeOnSuccess();
        this.#stopBandwidthDownload();
        this.#downloadingContext = undefined;
        break;
      }

      case PeerCommandType.SegmentAbsent:
        this.#loadedSegments.delete(command.i);
        if (
          this.#downloadingContext?.request.segment.externalId === command.i &&
          this.#downloadingContext.requestId === command.r
        ) {
          this.#cancelSegmentDownloading("peer-segment-absent");
        }
        break;

      case PeerCommandType.CancelSegmentRequest: {
        if (this.#latestRequestedUploadRequestId === command.r) {
          this.#latestRequestedUploadRequestId = undefined;
        }
        const uploadingRequestId = this.#peerProtocol.getUploadingRequestId();

        if (uploadingRequestId !== command.r) break;

        this.#peerProtocol.stopUploadingSegmentData();
        break;
      }
    }
  };

  #stopBandwidthDownload() {
    if (!this.#bandwidthDownload) return;
    this.#bandwidthCalculator.stopLoading(this.#bandwidthDownload);
    this.#bandwidthDownload = undefined;
  }

  #onSegmentChunkReceived = (chunk: Uint8Array): boolean => {
    if (!this.#downloadingContext?.isSegmentDataCommandReceived) return false;

    const { request, controls } = this.#downloadingContext;

    if (request.heldBytes.wouldOverflowWith(chunk.byteLength)) {
      this.#destroyOnPeerError(
        "bytes-length-mismatch",
        "Peer response bytes length mismatch",
      );
      return false;
    }

    if (this.#bandwidthDownload) {
      this.#bandwidthCalculator.addBytes(
        this.#bandwidthDownload,
        chunk.byteLength,
      );
    }
    this.#cachedDownloadBandwidth.timestamp = 0; // invalidate cache
    controls.addLoadedChunk(chunk);
    return true;
  };

  /**
   * Starts downloading the request's segment from this peer. `tag` says why
   * the attempt was started; it is set as the attempt starts, so it stays
   * with an attempt that settles at once.
   *
   * @returns Whether the attempt started. A destroyed peer starts none.
   */
  downloadSegment(segmentRequest: Request, tag?: AttemptTag): boolean {
    if (this.#isDestroyed) return false;
    if (this.#downloadingContext) {
      throw new Error("Some segment already is downloading");
    }
    if (this.#peerConfig.validateP2PSegment) {
      segmentRequest.dropBytesFromOtherPeers(this.id);
    }

    // All the bytes held: completed as the source that sent them, which with
    // a validator is this peer or HTTP, since another peer's are dropped.
    const completed = segmentRequest.tryCompleteByLoadedBytes(
      tag,
      {
        notReceivingBytesTimeoutMs:
          this.#peerConfig.p2pNotReceivingBytesTimeoutMs,
        onAbort: () => void 0,
      },
      this.#peerConfig,
      (peerId, cause) => {
        if (peerId === this.id) {
          this.#destroyOnPeerError(cause, "P2P segment validation failed");
        }
      },
    );

    if (completed) return true;

    // Where HTTP is checked, a peer does not go on from HTTP bytes, or get
    // judged by a size HTTP gave: a failed check of the whole segment would
    // not say whose bytes were wrong. With the check set no download mixes
    // HTTP and peer bytes, so bytes with no peer among them are HTTP's.
    if (
      this.#peerConfig.validateHTTPSegment &&
      !segmentRequest.heldBytes.hasPeerBytes
    ) {
      segmentRequest.clearLoadedBytes();
    }

    this.#bandwidthDownload = this.#bandwidthCalculator.startLoading();
    this.#nextRequestId = (this.#nextRequestId + 1) % 1000000000;
    this.#downloadingContext = {
      request: segmentRequest,
      requestId: this.#nextRequestId,
      isSegmentDataCommandReceived: false,
      controls: segmentRequest.start(
        { downloadSource: "p2p", peerId: this.id, tag },
        {
          notReceivingBytesTimeoutMs:
            this.#peerConfig.p2pNotReceivingBytesTimeoutMs,
          onAbort: (error) => {
            // Note: This callback is exclusively triggered by Engine-initiated
            // cancellations (e.g., user seeks) or timeouts. It is mutually exclusive
            // from peer-initiated failures, which are handled by #cancelSegmentDownloading.
            if (
              !this.#downloadingContext ||
              this.#downloadingContext.request !== segmentRequest
            ) {
              return;
            }
            const { request, requestId } = this.#downloadingContext;
            this.#sendCancelSegmentRequestCommand(request.segment, requestId);
            this.#stopBandwidthDownload();
            if (error.type !== "abort") {
              this.#bandwidthCalculator.clear();
              this.#cachedDownloadBandwidth.timestamp = 0;
              this.#logger(`cleared bandwidth history due to ${error.type}`);
            }
            this.#downloadingContext = undefined;

            // Only a timeout counts, and only a timeout can close the peer:
            // an abort is the engine's, not the peer's fault.
            if (error.type !== "bytes-receiving-timeout") return;
            this.#consecutiveTimeouts++;

            if (this.#consecutiveTimeouts >= this.#peerConfig.p2pErrorRetries) {
              this.destroy(
                false,
                new PeerError("timeout", "Too many timeout errors"),
              );
            } else {
              this.#eventHandlers.onWarning(
                new PeerWarning(
                  "timeout-strike",
                  `Timeout strike ${this.#consecutiveTimeouts}/${this.#peerConfig.p2pErrorRetries}`,
                ),
              );
            }
          },
        },
      ),
    };
    const command: Command.PeerRequestSegmentCommand = {
      c: PeerCommandType.SegmentRequest,
      r: this.#downloadingContext.requestId,
      i: segmentRequest.segment.externalId,
    };
    if (segmentRequest.loadedBytes) command.b = segmentRequest.loadedBytes;
    if (!this.#sendCommand(command)) {
      this.#cancelSegmentDownloading("peer-closed");
    }
    return true;
  }

  /** Resolves with the bytes sent: all of `data` when the upload completed, 0 otherwise. */
  async uploadSegmentData(
    segment: SegmentWithStream,
    requestId: number,
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-arguments
    data: ArrayBuffer | ArrayBufferView<ArrayBuffer>,
  ): Promise<number> {
    if (this.#isDestroyed) return 0;

    if (requestId !== this.#latestRequestedUploadRequestId) {
      this.#logger(
        `discarding obsolete upload request ${requestId} for segment ${segment.externalId}`,
      );
      return 0;
    }

    const { externalId } = segment;
    this.#logger(
      `send segment ${segment.externalId} to ${this.id} (byteLength: ${data.byteLength})`,
    );
    const command: Command.PeerSendSegmentCommand = {
      c: PeerCommandType.SegmentData,
      i: externalId,
      r: requestId,
      s: data.byteLength,
    };
    if (!this.#sendCommand(command)) return 0;
    try {
      await this.#peerProtocol.splitSegmentDataToChunksAndUploadAsync(
        data,
        requestId,
      );
      if (
        this.isDestroyed ||
        requestId !== this.#latestRequestedUploadRequestId
      ) {
        return 0;
      }
      this.#sendSegmentDataSendingCompletedCommand(segment, requestId);
      this.#logger(`segment ${externalId} has been sent to ${this.id}`);
      return data.byteLength;
    } catch (error) {
      this.#logger(`cancel segment uploading ${externalId}: %O`, error);
      return 0;
    }
  }

  /**
   * @param clearBytes - Whether the bytes held go with this peer: they do
   * unless none of them came from it, as when its first message is wrong.
   */
  #destroyOnPeerError(type: PeerErrorType, message: string, clearBytes = true) {
    if (clearBytes) this.#downloadingContext?.request.clearLoadedBytes();
    const error = new PeerError(type, message);
    this.#cancelSegmentDownloading("peer-closed", error);
    this.destroy(false, error);
  }

  #cancelSegmentDownloading(type: PeerRequestErrorType, cause?: PeerError) {
    if (!this.#downloadingContext) return;
    const { request, controls } = this.#downloadingContext;
    const { segment } = request;
    this.#logger(`cancel segment request ${segment.externalId} (${type})`);
    const error = new RequestError(type, undefined, cause);

    // Note: failWithError DOES NOT trigger the onAbort callback above.
    // We must manually clean up the peer's downloading context and bandwidth state.
    controls.failWithError(error);
    this.#stopBandwidthDownload();

    // Neither an absent segment nor a size another peer gave says anything
    // about this peer's link.
    if (
      type !== "peer-segment-absent" &&
      type !== "p2p-segment-size-conflict"
    ) {
      this.#bandwidthCalculator.clear();
      this.#cachedDownloadBandwidth.timestamp = 0;
      this.#logger(`cleared bandwidth history due to ${error.type}`);
    }

    this.#downloadingContext = undefined;
  }

  sendSegmentsAnnouncementCommand(
    loadedSegmentsIds: number[],
    httpLoadingSegmentsIds: number[],
  ) {
    const command: Command.PeerSegmentAnnouncementCommand = {
      c: PeerCommandType.SegmentsAnnouncement,
      p: httpLoadingSegmentsIds,
      l: loadedSegmentsIds,
    };
    void this.#sendCommand(command);
  }

  sendSegmentAbsentCommand(segmentExternalId: number, requestId: number) {
    void this.#sendCommand({
      c: PeerCommandType.SegmentAbsent,
      i: segmentExternalId,
      r: requestId,
    });
  }

  #sendCancelSegmentRequestCommand(
    segment: SegmentWithStream,
    requestId: number,
  ) {
    void this.#sendCommand({
      c: PeerCommandType.CancelSegmentRequest,
      i: segment.externalId,
      r: requestId,
    });
  }

  #sendSegmentDataSendingCompletedCommand(
    segment: SegmentWithStream,
    requestId: number,
  ) {
    void this.#sendCommand({
      c: PeerCommandType.SegmentDataSendingCompleted,
      r: requestId,
      i: segment.externalId,
    });
  }

  destroy(isConnectionClosed = false, error?: PeerError) {
    if (this.#isDestroyed) return;
    this.#isDestroyed = true;
    diagnostics?.close(this.#diagnosticsToken, "closed");
    diagnostics?.count(
      `PeerClosed:${isConnectionClosed ? "remote" : (error?.type ?? "local")}`,
    );

    this.#cancelSegmentDownloading("peer-closed", error);
    this.#peerProtocol.destroy();

    if (!isConnectionClosed) {
      this.#closeConnection(error);
    }
    this.#logger(`peer closed ${this.id}`);
  }

  #sendCommand(command: Command.PeerCommand): boolean {
    if (this.#isDestroyed) return false;
    try {
      this.#peerProtocol.sendCommand(command);
      return true;
    } catch (error) {
      this.#logger("error sending command %d: %O", command.c, error);
      return false;
    }
  }
}

import debug from "debug";
import { diagnostics } from "../diagnostics.js";
import { CoreEventMap, StreamConfig, StreamType } from "../types.js";
import * as Command from "./commands/index.js";
import { EventTarget } from "../utils/event-target.js";
import { DataChannelSender } from "../webtorrent/data-channel-sender.js";

export type PeerConfig = Pick<
  StreamConfig,
  | "p2pNotReceivingBytesTimeoutMs"
  | "webRtcMaxMessageSize"
  | "p2pErrorRetries"
  | "validateP2PSegment"
  | "validateHTTPSegment"
  | "p2pMaxSegmentSize"
> & { streamType: StreamType; infoHash: string };

export type PeerProtocolEventHandlers = {
  onCommandReceived: (command: Command.PeerCommand) => void;
  /** @returns Whether the chunk was taken into the segment being downloaded. */
  onSegmentChunkReceived: (data: Uint8Array) => boolean;
  onProtocolError: (error: unknown) => void;
};

const logger = debug("p2pml-core:peer-protocol");

export class PeerProtocol {
  #commandChunks?: Command.BinaryCommandChunksJoiner;
  #dataChannelSender: DataChannelSender;
  #uploadingRequestId?: number;
  readonly #onChunkDownloaded: CoreEventMap["onChunkDownloaded"];
  readonly #onChunkUploaded: CoreEventMap["onChunkUploaded"];
  readonly #channel: RTCDataChannel;
  readonly #peerConfig: PeerConfig;
  readonly #eventHandlers: PeerProtocolEventHandlers;
  readonly #peerId: string;

  constructor(
    channel: RTCDataChannel,
    peerConfig: PeerConfig,
    eventHandlers: PeerProtocolEventHandlers,
    eventTarget: EventTarget<CoreEventMap>,
    peerId: string,
  ) {
    this.#channel = channel;
    this.#peerConfig = peerConfig;
    this.#eventHandlers = eventHandlers;
    this.#peerId = peerId;

    this.#dataChannelSender = new DataChannelSender(
      channel,
      peerConfig.webRtcMaxMessageSize,
    );
    this.#onChunkDownloaded =
      eventTarget.getEventDispatcher("onChunkDownloaded");
    this.#onChunkUploaded = eventTarget.getEventDispatcher("onChunkUploaded");

    // The protocol reads every message as an ArrayBuffer, so it sets the
    // channel to deliver them that way rather than refusing one that does
    // not. The WebRTC specification initializes `binaryType` to
    // "arraybuffer", but engines that predate that default — the client
    // supports some — hand over a "blob" channel, and refusing it would leave
    // the peer connected with nothing reading it. Setting it here is in time:
    // the peer is built in the same task its channel opened in, before any
    // message event can run.
    channel.binaryType = "arraybuffer";
    channel.addEventListener("message", this.#onMessageReceived);
  }

  #onMessageReceived = (event: MessageEvent) => {
    try {
      // The protocol sends only binary messages. A text one would be read
      // below as an array length: "4000000000" makes a 4 GB array.
      if (typeof event.data === "string") {
        throw new Error("Text message on the data channel");
      }
      // WebRTC data channel assumed to have binaryType = "arraybuffer"
      const data = new Uint8Array(event.data as ArrayBuffer);
      if (Command.isCommandChunk(data)) {
        this.#receivingCommandBytes(data);
      } else {
        // A chunk with no download to go to — the rest of a cancelled
        // transfer, or one that overflowed — is dropped, so it is not counted
        // as downloaded either.
        if (!this.#eventHandlers.onSegmentChunkReceived(data)) {
          diagnostics?.count("PeerChunk:dropped");
          return;
        }
        this.#onChunkDownloaded(
          data.byteLength,
          "p2p",
          this.#peerId,
          this.#peerConfig.streamType,
          this.#peerConfig.infoHash,
        );
      }
    } catch (err) {
      logger("error handling data channel message: %O", err);
      this.#eventHandlers.onProtocolError(err);
    }
  };

  sendCommand(command: Command.PeerCommand) {
    if (this.#channel.readyState !== "open") {
      throw new Error(
        `cannot send command ${command.c} (channel state: ${this.#channel.readyState})`,
      );
    }

    const binaryCommandBuffers = Command.serializePeerCommand(
      command,
      this.#peerConfig.webRtcMaxMessageSize,
    );
    for (const buffer of binaryCommandBuffers) {
      this.#channel.send(buffer);
    }
  }

  stopUploadingSegmentData() {
    this.#dataChannelSender.cancel();
    this.#uploadingRequestId = undefined;
  }

  getUploadingRequestId() {
    return this.#uploadingRequestId;
  }

  async splitSegmentDataToChunksAndUploadAsync(
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-arguments
    data: ArrayBuffer | ArrayBufferView<ArrayBuffer>,
    requestId: number,
  ) {
    if (this.#uploadingRequestId !== undefined) {
      throw new Error(`Some segment data is already uploading.`);
    }

    this.#uploadingRequestId = requestId;

    try {
      await this.#dataChannelSender.sendData(data, (chunkSize) => {
        this.#onChunkUploaded(
          chunkSize,
          this.#peerId,
          this.#peerConfig.streamType,
          this.#peerConfig.infoHash,
        );
      });
    } finally {
      if (this.#uploadingRequestId === requestId) {
        this.#uploadingRequestId = undefined;
      }
    }
  }

  #receivingCommandBytes(buffer: Uint8Array) {
    this.#commandChunks ??= new Command.BinaryCommandChunksJoiner(
      (commandBuffer) => {
        this.#commandChunks = undefined;
        // Peers are expected to be the same version; a deserialization
        // failure indicates a protocol-violating or buggy peer.
        let command: Command.PeerCommand;
        try {
          command = Command.deserializeCommand(commandBuffer);
        } catch (err) {
          logger("error deserializing command: %O", err);
          // This synchronously triggers Peer.destroy() -> channel.close()
          // from inside the onmessage handler, preventing further chunks from being processed.
          this.#eventHandlers.onProtocolError(err);
          return;
        }
        this.#eventHandlers.onCommandReceived(command);
      },
    );
    try {
      this.#commandChunks.addCommandChunk(buffer);
    } catch (err) {
      // Malformed chunk framing — same rationale as above.
      logger("error receiving command chunks: %O", err);
      this.#commandChunks = undefined;
      // Triggers synchronous teardown inside the onmessage loop
      this.#eventHandlers.onProtocolError(err);
    }
  }

  destroy() {
    this.#channel.removeEventListener("message", this.#onMessageReceived);
    this.#dataChannelSender.cancel();
    this.#commandChunks = undefined;
    this.#uploadingRequestId = undefined;
  }
}

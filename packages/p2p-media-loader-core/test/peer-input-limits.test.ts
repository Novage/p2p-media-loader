import { afterEach, describe, expect, it, vi } from "vitest";
import debug from "debug";
import { diagnostics as compiledLedger } from "../src/diagnostics.js";
import { Peer } from "../src/p2p/peer.js";
import { Request as SegmentRequest } from "../src/requests/request.js";
import { BandwidthCalculator } from "../src/bandwidth-calculator.js";
import { EventTarget } from "../src/utils/event-target.js";
import { Core } from "../src/core.js";
import * as Command from "../src/p2p/commands/index.js";
import type { CoreEventMap, StreamConfig } from "../src/types.js";
import type {
  SegmentWithStream,
  StreamWithSegments,
} from "../src/internal-types.js";

if (!compiledLedger) throw new Error("diagnostics are compiled out");
const ledger = compiledLedger;
// The ledger decides once, at its first record: on, for the whole file.
debug.enable("p2pml:diagnostics");
ledger.snapshot();

const counter = (name: string) => ledger.snapshot()?.counters[name] ?? 0;
const PROTOCOL_VIOLATIONS = "PeerClosed:protocol-violation";

const MAX_MESSAGE_SIZE = Core.DEFAULT_STREAM_CONFIG.webRtcMaxMessageSize;

const stream = {
  runtimeId: "https://cdn.example/v/720p/index.m3u8",
  type: "main",
  properties: { bitrate: 1_000_000 },
  swarmId: "https://cdn.example/v/master.m3u8",
  streamSwarmId: "v3-swarm-main0",
  segments: new Map(),
} as unknown as StreamWithSegments;

const segment = {
  runtimeId: "seg-0",
  externalId: 7,
  url: "https://cdn.example/v/720p/7.ts",
  startTime: 0,
  endTime: 4,
  stream,
} as SegmentWithStream;

/**
 * Enough of an `RTCDataChannel` for the peer protocol: it records what the
 * peer sends and lets the test deliver messages back.
 */
function createChannel() {
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  const sent: Uint8Array[] = [];
  const message = (data: unknown) => {
    for (const listener of listeners.get("message") ?? []) {
      listener({ data });
    }
  };
  return {
    binaryType: "arraybuffer",
    readyState: "open",
    bufferedAmount: 0,
    bufferedAmountLowThreshold: 0,
    send: (data: Uint8Array) => sent.push(data),
    close: () => undefined,
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    removeEventListener: () => undefined,
    sent,
    message,
    /** Delivers a command to the peer the way the data channel would. */
    deliver(command: Command.PeerCommand) {
      for (const chunk of Command.serializePeerCommand(
        command,
        MAX_MESSAGE_SIZE,
      )) {
        message(chunk.buffer.slice(0));
      }
    },
  };
}

/** What each case made, for the teardown to end. */
const made = { peers: [] as Peer[], requests: [] as SegmentRequest[] };

function setup(config: Partial<StreamConfig> = {}) {
  const eventTarget = new EventTarget<CoreEventMap>();
  const channel = createChannel();
  const closeConnection = vi.fn();
  const peer = new Peer(
    "-PM0400-peer",
    channel as unknown as RTCDataChannel,
    closeConnection,
    {
      onSegmentRequested: () => undefined,
      onSegmentsAnnouncement: () => undefined,
      onWarning: () => undefined,
    },
    {
      ...Core.DEFAULT_STREAM_CONFIG,
      ...config,
      streamType: "main",
      infoHash: "infohash",
    },
    eventTarget,
  );
  const request = new SegmentRequest(
    segment,
    () => undefined,
    { all: new BandwidthCalculator(), http: new BandwidthCalculator() },
    eventTarget,
    "infohash",
  );
  made.peers.push(peer);
  made.requests.push(request);
  return { peer, channel, request, closeConnection };
}

/** The command that the chunks join to, or undefined if they do not end one. */
function joinCommand(chunks: Uint8Array[]) {
  let joined: Command.PeerCommand | undefined;
  const joiner = new Command.BinaryCommandChunksJoiner((bytes) => {
    joined = Command.deserializeCommand(bytes);
  });
  for (const chunk of chunks) joiner.addCommandChunk(chunk);
  return joined;
}

/** The request id the peer put in the SegmentRequest command it just sent. */
function sentRequestId(channel: ReturnType<typeof createChannel>) {
  const joined = joinCommand(channel.sent);
  if (joined?.c !== Command.PeerCommandType.SegmentRequest) {
    throw new Error("no segment request was sent");
  }
  return joined.r;
}

/** Starts a download and has the peer answer it with segment size `s`. */
function answerWithSize(s: number, config: Partial<StreamConfig> = {}) {
  const { peer, channel, request, closeConnection } = setup(config);
  peer.downloadSegment(request);
  channel.deliver({
    c: Command.PeerCommandType.SegmentData,
    i: segment.externalId,
    r: sentRequestId(channel),
    s,
  });
  return { request, closeConnection };
}

/** The error type the peer was closed with, or undefined if it was not. */
function closedWith(closeConnection: ReturnType<typeof vi.fn>) {
  const [error] = (closeConnection.mock.calls[0] ?? []) as [
    { type: string } | undefined,
  ];
  return error?.type;
}

const ascii = (text: string) => new TextEncoder().encode(text);

/** One framed command chunk: a 4-byte start, the bytes, a 4-byte end. */
function frame(start: string, bytes: Uint8Array, end: string) {
  const chunk = new Uint8Array(bytes.length + 8);
  chunk.set(ascii(start), 0);
  chunk.set(bytes, 4);
  chunk.set(ascii(end), bytes.length + 4);
  return chunk.buffer;
}

describe("what a peer can make the core hold", () => {
  afterEach(() => {
    try {
      for (const peer of made.peers) peer.destroy();
      for (const request of made.requests) {
        if (request.status === "loading") request.cancel();
      }
      const snapshot = ledger.snapshot();
      expect(snapshot?.open).toEqual([]);
      expect(snapshot?.anomalies).toEqual([]);
    } finally {
      // An anomaly found here is this case's alone, not the next one's too.
      made.peers.length = 0;
      made.requests.length = 0;
      ledger.clearAnomalies();
    }
  });

  it("closes a peer that sends a text message, which would read as an array length", () => {
    const before = counter(PROTOCOL_VIOLATIONS);
    const { channel, closeConnection } = setup();

    // Read as a length, this is 1000 bytes of zeros: no command, and with no
    // download to go to, dropped without a word.
    channel.message("1000");

    expect(closedWith(closeConnection)).toBe("protocol-violation");
    expect(counter(PROTOCOL_VIOLATIONS)).toBe(before + 1);
  });

  it("closes a peer whose command goes on past 1 MiB", () => {
    const { channel, closeConnection } = setup();
    const filler = new Uint8Array(60_000);

    channel.message(frame("cstr", filler, "dend"));
    for (let i = 0; i < 17 && !closeConnection.mock.calls.length; i++) {
      channel.message(frame("dstr", filler, "dend"));
    }

    expect(closedWith(closeConnection)).toBe("protocol-violation");
    const [error] = closeConnection.mock.calls[0] as [Error];
    expect(error.message).toContain("too-long");
  });

  it("joins an announcement of 50,000 segments, well under the bound", () => {
    const loaded = Array.from({ length: 50_000 }, (_, i) => 1_000_000 + i);
    const chunks = Command.serializePeerCommand(
      { c: Command.PeerCommandType.SegmentsAnnouncement, l: loaded, p: [] },
      MAX_MESSAGE_SIZE,
    );
    const bytes = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    expect(bytes).toBeLessThan(256 * 1024);

    const joined = joinCommand(chunks);
    expect(joined).toMatchObject({
      c: Command.PeerCommandType.SegmentsAnnouncement,
      l: loaded,
    });
  });

  it("closes a peer that gives a negative segment size", () => {
    const { request, closeConnection } = answerWithSize(-1);

    expect(closedWith(closeConnection)).toBe("protocol-violation");
    expect(request.totalBytes).toBeUndefined();
    expect(request.status).not.toBe("succeed");
  });

  it.each([
    ["the default", {}, 256 * 1024 * 1024],
    ["a lower configured", { p2pMaxSegmentSize: 1000 }, 1000],
  ])(
    "takes a size up to %s p2pMaxSegmentSize and closes a peer that gives more",
    (_, config, limit) => {
      const over = answerWithSize(limit + 1, config);
      expect(closedWith(over.closeConnection)).toBe("protocol-violation");
      expect(over.request.totalBytes).toBeUndefined();

      const at = answerWithSize(limit, config);
      expect(at.closeConnection).not.toHaveBeenCalled();
      expect(at.request.totalBytes).toBe(limit);
    },
  );
});

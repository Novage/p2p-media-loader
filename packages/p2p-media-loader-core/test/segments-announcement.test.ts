import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import debug from "debug";
import { P2PLoader, type EventTargetMap } from "../src/p2p/loader.js";
import { RequestsContainer } from "../src/requests/request-container.js";
import { WebTorrentSocketPool } from "../src/webtorrent/webtorrent-socket-pool/index.js";
import { BandwidthCalculator } from "../src/bandwidth-calculator.js";
import { EventTarget } from "../src/utils/event-target.js";
import { Core } from "../src/core.js";
import * as Command from "../src/p2p/commands/index.js";
import {
  MAX_SIMILAR_INT_GROUPS,
  similarIntGroup,
} from "../src/p2p/commands/binary-serialization.js";
import { diagnostics as compiledLedger } from "../src/diagnostics.js";
import type { SegmentStorage } from "../src/types.js";
import type { StreamWithSegments } from "../src/internal-types.js";

/** The manager of the loader under test: it connects the peers the test hands it. */
const manager = vi.hoisted(() => ({
  peerConnected: undefined as ((event: unknown) => void) | undefined,
}));

vi.mock("../src/webtorrent/webtorrent-manager/index.js", () => ({
  WebTorrentManager: class {
    addEventListener(name: string, listener: (event: unknown) => void) {
      if (name === "peerConnected") manager.peerConnected = listener;
    }
    start() {}
    destroy() {}
  },
}));

// Absent only in a prebuilt bundle; the tests run on the source.
if (!compiledLedger) throw new Error("diagnostics are compiled out");
const ledger = compiledLedger;
debug.enable("p2pml:diagnostics");
ledger.snapshot();
debug.disable();

const LIMITED = "SegmentsAnnouncement:groups-limited";
const counter = (name: string) => ledger.snapshot()?.counters[name] ?? 0;

/** A data channel that keeps the command chunks the loader's peer sends. */
function createChannel() {
  const chunks: Uint8Array[] = [];
  return {
    binaryType: "arraybuffer",
    readyState: "open",
    bufferedAmount: 0,
    bufferedAmountLowThreshold: 0,
    send: (data: Uint8Array) => {
      if (Command.isCommandChunk(data)) chunks.push(data);
    },
    close: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    chunks,
  };
}

/** The command the chunks join to, read as a receiving peer reads it. */
function receive(chunks: Uint8Array[]) {
  let command: Command.PeerCommand | undefined;
  const joiner = new Command.BinaryCommandChunksJoiner((bytes) => {
    command = Command.deserializeCommand(bytes);
  });
  for (const chunk of chunks) joiner.addCommandChunk(chunk);
  return command;
}

/**
 * A loader whose storage holds `stored`, with the player at `position.id`,
 * and a peer connected to it.
 */
function setup(stored: number[], position: { id: number }) {
  const stream = {
    runtimeId: "https://cdn.example/vod/manifest.mpd",
    type: "main",
    properties: { bitrate: 1_000_000 },
    swarmId: "swarm",
    streamSwarmId: "swarm-main0",
    infoHash: "info-main0",
    streamId: "main0",
    segments: new Map(),
  } as unknown as StreamWithSegments;
  const storage = {
    getStoredSegmentIds: () => stored,
  } as unknown as SegmentStorage;
  const eventTarget = new EventTarget<EventTargetMap>();
  const loader = new P2PLoader(
    stream,
    new RequestsContainer(
      () => {},
      { all: new BandwidthCalculator(), http: new BandwidthCalculator() },
      eventTarget,
    ),
    storage,
    { ...Core.DEFAULT_STREAM_CONFIG },
    new WebTorrentSocketPool(),
    eventTarget,
    "-PM0500-aaaaaaaaaaaa",
    () => {},
    () => position.id,
  );
  const channel = createChannel();
  manager.peerConnected?.({
    peerId: "-PM0500-remote000000",
    channel,
    trackerUrl: "wss://tracker.example/announce",
    close: () => undefined,
  });
  return { loader, channel, eventTarget };
}

/** The announcement a peer gets when it connects. */
function announcementTo(stored: number[], positionId: number) {
  const { loader, channel } = setup(stored, { id: positionId });
  loader.destroy();
  return receive(channel.chunks);
}

/** The IDs an announcement gives as stored. */
function loadedOf(command: Command.PeerCommand | undefined) {
  if (command?.c !== Command.PeerCommandType.SegmentsAnnouncement) {
    throw new Error("no segments announcement");
  }
  return command.l ?? [];
}

const groupCount = (ids: number[]) => new Set(ids.map(similarIntGroup)).size;

/** DASH ids of 2 s segments, in 100 ms units, for `hours` of media. */
const dashIds = (hours: number) =>
  Array.from({ length: hours * 1800 }, (_, i) => i * 20);

describe("the segments a peer announces", () => {
  beforeEach(() => {
    vi.stubGlobal("window", globalThis);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    const snapshot = ledger.snapshot();
    expect(snapshot?.open).toEqual([]);
    expect(snapshot?.anomalies).toEqual([]);
  });

  it("are the 255 groups nearest the position when more are stored, so peers can read them", () => {
    // 2 h of a DASH Representation are some 282 groups: all of them, the
    // count would wrap and the receiver would close this peer.
    const stored = dashIds(2);
    expect(groupCount(stored)).toBeGreaterThan(MAX_SIMILAR_INT_GROUPS);
    const position = 36_000; // 1 h in
    const before = counter(LIMITED);

    const loaded = loadedOf(announcementTo(stored, position));

    expect(groupCount(loaded)).toBe(MAX_SIMILAR_INT_GROUPS);
    expect(loaded).toContain(position);
    expect(loaded).not.toContain(0);
    expect(counter(LIMITED)).toBe(before + 1);
  });

  it("are all the stored segments when their groups fit", () => {
    const stored = dashIds(1);
    const before = counter(LIMITED);

    const command = announcementTo(stored, 0);

    expect(command).toMatchObject({
      c: Command.PeerCommandType.SegmentsAnnouncement,
      l: stored,
    });
    expect(counter(LIMITED)).toBe(before);
  });

  it("move with the position, in each announcement sent on a store", async () => {
    const stored = dashIds(2);
    const position = { id: 36_000 };
    const { loader, channel, eventTarget } = setup(stored, position);
    expect(loadedOf(receive(channel.chunks))).not.toContain(0);

    // The player seeks to the start; the next store announces again.
    position.id = 0;
    channel.chunks.length = 0;
    eventTarget.dispatchEvent("onStorageUpdated-swarm-main0");
    await new Promise((resolve) => setTimeout(resolve, 0));

    const loaded = loadedOf(receive(channel.chunks));
    expect(groupCount(loaded)).toBe(MAX_SIMILAR_INT_GROUPS);
    expect(loaded).toContain(0);
    expect(loaded).not.toContain(stored[stored.length - 1]);
    loader.destroy();
  });
});

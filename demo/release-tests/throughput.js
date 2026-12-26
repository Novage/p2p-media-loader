// Test 2, dash.js's throughput samples (specs/release-testing.md). For each
// segment the core serves, dash.js must take one sample equal to the core's
// bandwidth. Reads both sides in every tab: what the core reported, by a
// wrapper of `core.loadSegment`, and what dash.js stored, from its own events.

import {
  STREAMS as S,
  background,
  go,
  inAll,
  load,
  settle,
  sleep,
  until,
} from "./lib.js";

/* global window, performance */

/** dash.js calls a listener of a higher priority first; its own have 0. */
const FIRST = { priority: 5000 };

const engineUrl = () =>
  performance
    .getEntriesByType("resource")
    .map((e) => e.name)
    .find((n) => /p2p-media-loader-dashjs\/src\/engine\.ts/.test(n));

const keyOf = (url, range) => `${url} ${range ?? ""}`;

/** Wraps `bindPlayer`, so that each player bound from now on is watched. */
export async function installThroughputProbe() {
  if (window.__T) return "already";
  performance.setResourceTimingBufferSize(20000);
  if (!engineUrl()) {
    go({ player: "dashjs" });
    await until(engineUrl, 10000);
  }
  const url = engineUrl();
  if (!url) return "no dash.js engine among the page's resources";
  const { DashJsP2PEngine } = await import(url);
  const T = { rows: [], served: new Map(), version: null };
  window.__T = T;
  const bindPlayer = DashJsP2PEngine.prototype.bindPlayer;
  DashJsP2PEngine.prototype.bindPlayer = function (player) {
    T.rows = [];
    T.served = new Map();
    T.version = player.getVersion();
    watch(T, player, this.core);
    return bindPlayer.call(this, player);
  };
  return "installed";
}

function watch(T, player, core) {
  const loadSegment = core.loadSegment;
  core.loadSegment = async function (url, options) {
    const startedAt = performance.now();
    const result = await loadSegment.call(this, url, options);
    const range = options?.byteRange;
    T.served.set(keyOf(url, range && `${range.start}-${range.end}`), {
      bandwidth: result.bandwidth,
      bytes: result.data.byteLength,
      ms: performance.now() - startedAt,
    });
    return result;
  };
  // dash.js takes the sample inside its own listener of `metricAdded`, so the
  // sample that follows a request's row, if any, is that request's.
  player.on(
    "metricAdded",
    ({ metric, mediaType, value }) => {
      if (metric !== "HttpList") return;
      const core = T.served.get(keyOf(value.url, value.range));
      T.rows.push({
        type: value.type,
        mediaType,
        url: value.url,
        core: value.type === "MediaSegment" ? core : undefined,
        timedByBrowser: performance.getEntriesByName(value.url).length > 0,
        sample: null,
      });
    },
    undefined,
    FIRST,
  );
  player.on("throughputMeasurementStored", ({ throughputValues }) => {
    const row = T.rows.at(-1);
    if (row) row.sample = throughputValues.value;
  });
}

/** What this tab's player made of the segments the core served. */
export function readThroughput() {
  const { rows, version } = window.__T;
  const served = rows.filter((r) => r.core);
  // Compared as download times: the adapter reports whole milliseconds, never
  // 0, which moves the rate of a small segment on a fast network by a lot. A
  // sample is in kbit/s, which is bits per millisecond.
  const agrees = ({ core: { bandwidth, bytes }, sample }) => {
    if (!(bandwidth > 0)) return sample === null;
    if (sample === null) return false;
    const reportedMs = Math.max((bytes * 8000) / bandwidth, 1);
    return Math.abs((bytes * 8) / sample - reportedMs) < 0.6;
  };
  const wrong = served.filter((r) => !agrees(r));
  return {
    me: window.__me,
    dashjs: version,
    served: served.length,
    // the two cases dash.js would measure by itself, and must not
    fromStorage: served.filter((r) => r.core.ms < 5).length,
    timedByBrowser: served.filter((r) => r.timedByBrowser).length,
    unmeasured: served.filter((r) => !(r.core.bandwidth > 0)).length,
    wrong: wrong.length,
    wrongSample: wrong.slice(0, 3).map((r) => ({
      url: r.url.split("/").pop(),
      core: Math.round(r.core.bandwidth / 1000),
      dashjs: r.sample,
      ms: Math.round(r.core.ms),
    })),
  };
}

/** Plays a DASH VOD in dash.js, then in Video.js 10, which has its own copy. */
export function run({
  players = ["dashjs", "videojs10_dashjs"],
  streamUrl = S.BBB,
  count = 2,
  holdMs = 25000,
  name = "throughput",
  tag = `t${Date.now() % 100000}`,
} = {}) {
  return background(name, async (log) => {
    log({ probe: await inAll(count, "installThroughputProbe", [], MODULE) });
    for (const player of players) {
      const swarmId = `rt-${tag}-${player}`;
      await load(count, { player, streamUrl, swarmId });
      const settledMs = await settle(count, 40000);
      await sleep(holdMs);
      const tabs = await inAll(count, "readThroughput", [], MODULE);
      const pass =
        tabs.length === count &&
        tabs.every(
          (t) => t.wrong === 0 && t.fromStorage > 0 && t.timedByBrowser > 0,
        );
      log({ player, settledMs, pass, tabs });
    }
    return "done";
  });
}

const MODULE = "throughput.js";

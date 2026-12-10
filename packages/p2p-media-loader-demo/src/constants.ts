import { Core } from "p2p-media-loader-core";

export const PLAYERS = {
  videojs10_hls: "Video.js 10",
  hlsjs_hls: "HLS.js (raw)",
  dplayer_hls: "DPlayer",
  artplayer_hls: "ArtPlayer",
  reactplayer_hls: "ReactPlayer",
  xgplayer_hls: "xgplayer",
  clappr_hls: "Clappr",
  openPlayer_hls: "OpenPlayerJS",
  mediaElement_hls: "MediaElement",
  hlsjs_indexeddb_hls: "HLS.js IndexedDB example",
  shaka: "Shaka Player (raw)",
  dplayer_shaka: "DPlayer",
  clappr_shaka: "Clappr (DASH only)",
  videojs10_dashjs: "Video.js 10",
  dashjs: "dash.js (raw)",
  dplayer_dashjs: "DPlayer",
  artplayer_dashjs: "ArtPlayer",
  mediaElement_dashjs: "MediaElement",
  videojs: "Video.js 8 (raw)",
} as const;
// The live streams specs/verification.md lists. Every variant a master
// advertises has to exist, or the player errors on startup.
export const DEFAULT_STREAM = "https://live.novage.workers.dev/bbb/live.m3u8";
// Three video renditions, so quality switching can be exercised on live DASH.
const DEFAULT_DASH_STREAM =
  "https://livesim2.dashif.org/livesim2/testpic4_8s/Manifest.mpd";

/**
 * Players that take MPEG-DASH alone, though the engine behind them plays both.
 * Clappr reaches Shaka through the `dash-shaka-playback` plugin, which claims
 * an MPD and leaves an HLS URL to Clappr's own HTML5 playback — where the
 * engine never sees a request.
 */
const DASH_ONLY_PLAYERS = new Set<string>(["clappr_shaka"]);

/**
 * The stream a player can actually play: dash.js players and the DASH-only
 * ones above get the DASH default in place of an HLS URL, HLS.js players the
 * HLS default in place of an MPD. Shaka otherwise plays both and keeps
 * whatever was given, as does any URL whose protocol the extension does not
 * reveal.
 */
export function compatibleStreamUrl(player: string, streamUrl: string) {
  const isDash = /\.mpd(\?|#|$)/i.test(streamUrl);
  const isHls = /\.m3u8(\?|#|$)/i.test(streamUrl);
  const isDashOnly = player.includes("dashjs") || DASH_ONLY_PLAYERS.has(player);
  if (isDashOnly && isHls) return DEFAULT_DASH_STREAM;
  if (player.includes("hls") && isDash) return DEFAULT_STREAM;
  return streamUrl;
}
export const COLORS = {
  yellow: "#faf21b",
  lightOrange: "#ff7f0e",
  lightBlue: "#ADD8E6",
  torchRed: "#ff1745",
};
export const DEFAULT_TRACKERS =
  Core.DEFAULT_STREAM_CONFIG.announceTrackers.join(",");
export const DEBUG_COMPONENT_ENABLED = "true";

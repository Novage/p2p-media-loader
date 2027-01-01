# P2P Media Loader - FAQ

Table of contents:

- [What is tracker?](#what-is-tracker)
- [Don't use public trackers in production](#dont-use-public-trackers-in-production)
- [What are the requirements to share a stream over P2P?](#what-are-the-requirements-to-share-a-stream-over-p2p)
- [Is it possible to have 100% P2P ratio?](#is-it-possible-to-have-100-p2p-ratio)
- [What happens if there are no peers on a stream?](#what-happens-if-there-are-no-peers-on-a-stream)
- [How to configure personal tracker and stun servers?](#how-to-configure-personal-tracker-and-stun-servers)
- [How to manually set swarm ID?](#how-to-manually-set-swarm-id)
- [How to see that P2P is actually working?](#how-to-see-that-p2p-is-actually-working)
- [How to debug?](#how-to-debug)
- [Can I use P2P Media Loader in a native mobile or TV app?](#can-i-use-p2p-media-loader-in-a-native-mobile-or-tv-app)

## What is tracker?

`P2P Media Loader` uses WebTorrent compatible trackers to do [WebRTC](https://en.wikipedia.org/wiki/WebRTC) signaling - exchanging [SDP](https://en.wikipedia.org/wiki/Session_Description_Protocol) data between peers to connect them into a swarm.

Few [public trackers](https://openwebtorrent.com/) are configured in the library by default for easy development and testing but [don't use public trackers in production](#dont-use-public-trackers-in-production).

Any compatible WebTorrent tracker works for `P2P Media Loader`:

- [wt-tracker-rust](https://github.com/Novage/wt-tracker-rust) (recommended) - multi-core WebTorrent tracker by Novage written in Rust, a port of wt-tracker that runs `wss://tracker.novage.com.ua`. A 2-core Oracle Cloud **Free** Tier Ampere A1 instance can serve more than 200k peers, about 120k on average within the free monthly traffic (one WebSocket connection per peer).
- [Aquatic](https://github.com/greatest-ape/aquatic) - A high-performance BitTorrent tracker written in Rust.
- [wt-tracker](https://github.com/Novage/wt-tracker) - high-performance WebTorrent tracker by Novage that uses [uWebSockets.js](https://github.com/uNetworking/uWebSockets.js) for I/O.
- [OpenWebtorrent Tracker](https://github.com/OpenWebTorrent/openwebtorrent-tracker) - multi-threaded WebTorrent tracker in C++ that runs `wss://tracker.openwebtorrent.com`.
- [bittorrent-tracker](https://github.com/webtorrent/bittorrent-tracker) - tracker from WebTorrent project that uses Node.js I/O

## Don't use public trackers in production

[Public trackers](https://openwebtorrent.com/) allow quickly begin development and testing of P2P technologies on the web.
But they support a limited number of peers and can reject connections or even go down on a heavy loads.

That is why they can't be used in production environments. Consider running your personal tracker or buy resources from a tracker provider to go stable.

## What are the requirements to share a stream over P2P?

The requirements to share a stream over P2P are:

- The stream should have the same swarm ID on all the peers. Swarm ID is equal to the stream manifest URL without query parameters by default. If a stream URL is not the same for different peers you can set the swarm ID manually [using configuration](#how-to-manually-set-swarm-id).
- Every peer's manifest should list the same qualities in the same places: for HLS, the same variants and renditions in the same order in the master playlist; for MPEG-DASH, the same Representation `@id`s. A stream's swarm is named by its type and that place — `main0`, `main1`, …; `main-video-720` — not by its codecs, resolution or bitrate, and the URLs of the variant playlists don't matter. An origin that lists the streams in a different order for different viewers needs a `streamIdBuilder` (see [Predicting swarm infohashes](https://github.com/Novage/p2p-media-loader/blob/main/api_documentation.md#predicting-swarm-infohashes-on-a-server)).
- Variants should consist of the same segments at the same positions on all the peers - the same media sequence numbers for HLS (see #EXT-X-MEDIA-SEQUENCE), the same presentation times for MPEG-DASH. URLs of the segments don't matter.
- With HLS content steering, or with each quality listed once for each CDN, each copy of a quality has its own swarm by default. If the CDNs serve the same files, the copies can share one: see [Sharing P2P between CDNs](https://github.com/Novage/p2p-media-loader/blob/main/api_documentation.md#sharing-p2p-between-cdns-hls-content-steering).

## Is it possible to have 100% P2P ratio?

It is possible for a single peer but not possible for a swarm of peers in total.

P2P Media Loader implements approach of P2P assisted video delivery. It means that the stream should be downloaded via HTTP(S) at least once to be shared between peers in a swarm.

For example for 10 peers in the best case the maximum possible P2P ratio is 90% if a stream was downloaded from the source only once.

## What happens if there are no peers on a stream?

P2P Media Loader downloads all the segments from HTTP(S) source in this case. It should not perform worse than a player configured without P2P at all.

## How to configure personal tracker and STUN servers?

```javascript
const config = {
  core: {
    announceTrackers: [
      "wss://personal.tracker1.com",
      "wss://personal.tracker2.com",
    ],
    rtcConfig: {
      iceServers: [
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "stun:global.stun.twilio.com:3478?transport=udp" },
      ],
    },
  },
};

const engineShaka = new ShakaP2PEngine(config, shaka);
// or
const engineHlsJs = new HlsJsP2PEngine(config);
```

```javascript
const HlsWithP2P = HlsJsP2PEngine.injectMixin(Hls);
const hls = new HlsWithP2P({
  p2p: {
    core: {
      announceTrackers: [
        "wss://personal.tracker1.com",
        "wss://personal.tracker2.com",
      ],
      rtcConfig: {
        iceServers: [
          { urls: "stun:stun.l.google.com:19302" },
          { urls: "stun:global.stun.twilio.com:3478?transport=udp" },
        ],
      },
    },
    onHlsJsCreated(hls) {
      // Subscribe to P2P engine and HLS.js events here
      hls.p2pEngine.addEventListener("onSegmentLoaded", (details) => {
        console.log("Segment Loaded:", details);
      });
    },
  },
});
```

## How to manually set swarm ID?

```javascript
const config = {
  core: {
    swarmId: "https://somecdn.com/mystream_12345.m3u8", // any unique string
  },
};

const engineShaka = new ShakaP2PEngine(config, shaka);
// or
const engineHlsJs = new HlsJsP2PEngine(config);
```

```javascript
const HlsWithP2P = HlsJsP2PEngine.injectMixin(Hls);
const hls = new HlsWithP2P({
  p2p: {
    core: {
      swarmId: "https://somecdn.com/mystream_12345.m3u8", // any unique string
    },
    onHlsJsCreated(hls) {
      // Subscribe to P2P engine and HLS.js events here
      hls.p2pEngine.addEventListener("onSegmentLoaded", (details) => {
        console.log("Segment Loaded:", details);
      });
    },
  },
});
```

A string names every video the player plays. A player reused for several
videos — a playlist, or the next item — gives each its own swarm with a
function, which the core calls once for each source:

```javascript
const config = {
  core: {
    // The video's own identifier, from a URL such as /play/master.m3u8?id=42.
    swarmId: ({ requestedUrl }) =>
      `video-${new URL(requestedUrl).searchParams.get("id")}`,
  },
};
```

## How to see that P2P is actually working?

The easiest way is to subscribe to P2P [events](https://novage.github.io/p2p-media-loader/docs/v5.1/types/p2p-media-loader-core.p2p-media-loader-core.CoreEventMap.html) and log them:

```javascript
const engine = new HlsJsP2PEngine();

engine.addEventListener("onSegmentLoaded", (details) => {
  console.log("Segment Loaded:", details);
});
```

```javascript
const HlsWithP2P = HlsJsP2PEngine.injectMixin(Hls);
const hls = new HlsWithP2P({
  p2p: {
    onHlsJsCreated(hls) {
      hls.p2pEngine.addEventListener("onSegmentLoaded", (details) => {
        console.log("Segment Loaded:", details);
      });
    },
  },
});
```

Open few P2P enabled players with the same stream so they can connect.

## How to debug?

The library logs through the [`debug`](https://www.npmjs.com/package/debug) package. Type the namespaces in the browser's console, separated by commas, and reload the webpage:

```js
localStorage.debug = "p2pml-core:*,p2pml-hlsjs:*";
```

| Namespace                                                             | Logs                                                             |
| --------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `p2pml-core:*`                                                        | The core: requests, downloads, peers, trackers, manifests, clock |
| `p2pml-hlsjs:*`, `p2pml-shaka:*`, `p2pml-dashjs:*`, `p2pml-videojs:*` | Each player integration                                          |
| `p2pml:diagnostics`                                                   | Turns the diagnostics ledger on, and logs its anomalies (README) |

To narrow the output, name one logger, for example `localStorage.debug = 'p2pml-core:peer'`. Check the source code for all the possible log types.

## Can I use P2P Media Loader in a native mobile or TV app?

Yes. [P2P Media Loader Native](https://github.com/Novage/p2p-media-loader-native) is a library for native apps on Android, Google TV, iOS, macOS (Apple silicon) and tvOS. It works with Media3 ExoPlayer (HLS and MPEG-DASH), AVPlayer (HLS), and other players that play an HLS URL. [The article](https://novage.com.ua/blog/p2p-media-loader-native) shows how to add it to an app.

The app and the web page share segments with each other when:

- the web page uses P2P Media Loader 5 or later;
- both use at least one tracker in common;
- both play the same quality;
- the stream meets the [requirements to share a stream over P2P](#what-are-the-requirements-to-share-a-stream-over-p2p), which are the same as between two web pages.

For a Samsung Tizen TV web app, use the packages of this repository: see [Using P2P Media Loader in Samsung Tizen TV apps](https://github.com/Novage/p2p-media-loader/blob/main/api_documentation.md#using-p2p-media-loader-in-samsung-tizen-tv-apps).

# P2P Media Loader

[![GitHub ations workflow status](https://img.shields.io/github/actions/workflow/status/Novage/p2p-media-loader/check-pr.yml?logo=github&color=%23347d39)](https://github.com/Novage/p2p-media-loader/actions/workflows/check-pr.yml)
[![npm version](https://img.shields.io/npm/v/p2p-media-loader-core?logo=npm&logoColor=white)](https://npmjs.com/package/p2p-media-loader-core)
[![jsDelivr hits (npm)](https://data.jsdelivr.com/v1/package/npm/p2p-media-loader-core/badge?style=rounded)](https://www.jsdelivr.com/package/npm/p2p-media-loader-core)

**P2P Media Loader** is an open-source JavaScript library that uses modern browser technologies — like HTML5 video and WebRTC — to enable peer-to-peer (P2P) media delivery. It integrates seamlessly with popular HTML5 video players and requires no additional browser plugins or add-ons. Try the [demo](http://novage.com.ua/p2p-media-loader/demo.html) to see it in action.

This library makes it possible to build large-scale P2P mesh networks — often called peer-to-peer content delivery networks (P2P CDN), Hybrid CDN, Multi CDN, peer-to-peer television (P2PTV), or Enterprise Content Delivery Networks (eCDN) — enabling users who are watching the same live or on-demand (VOD) streams via HLS or MPEG-DASH to share traffic in real time.

**Native apps:** [P2P Media Loader Native](https://github.com/Novage/p2p-media-loader-native) gives P2P to native apps on Android, Google TV, iOS, macOS and tvOS. Their viewers share with the viewers of your web page.

## Why Use Hybrid CDN + P2P Delivery?

- **Works Everywhere:**
  P2P Media Loader **supports all modern desktop and mobile browsers** — Chrome, Safari, Edge, Firefox, and Opera — across Windows, macOS, Android, iOS, iPadOS, and Linux. Check out our [guide](https://novage.com.ua/blog/setting-up-p2p-video-on-a-web-page-in-5-minutes-for-free) to set up P2P video in five minutes. You can also package the library in **Samsung Tizen** TV [web apps](https://github.com/Novage/p2p-media-loader/blob/main/api_documentation.md#using-p2p-media-loader-in-samsung-tizen-tv-apps).
- **No Setup Cost and No Server Software Needed:**
  For smaller setups (1,000–2,000 simultaneous viewers), public trackers alone can handle peer connections. This means you **don’t need to install or maintain any additional server-side components** in many cases. **Free** alternatives are available for larger setups that can handle 100k simultaneous peers and above. Check our article on [100k P2P video peers on the Oracle Cloud Always Free Tier](https://novage.com.ua/blog/100k-p2p-video-peers-on-the-oracle-cloud-always-free-tier).
- **Reduced Load on Origin:**
  Offloading requests from the CDN or media server to peers eases the strain on centralized infrastructure, increasing system reliability.
- **Significant Cost Savings:**
  With less bandwidth required from your primary video source, you can dramatically cut CDN or hosting expenses.
- **Enhanced Total Bandwidth:**
  When viewers share video data among themselves, they collectively expand overall network capacity, leading to smoother streaming for everyone.
- **Flexible for Live & VOD:**
  Whether you’re streaming live events or on-demand videos, P2P Media Loader supports both scenarios without added complexity.
- **eCDN (Enterprise Content Delivery Network) Approach:**
  In enterprise environments, you have full control over the internal network. This means peers can easily interconnect with minimal constraints, ensuring reliable, high-quality internal media delivery (e.g., multiple screens, desktops, and mobile devices across an organization) without straining external bandwidth or internal infrastructure.

## Related Software

- [P2P Media Loader Native](https://github.com/Novage/p2p-media-loader-native): P2P for native apps on Android, Google TV, iOS, macOS and tvOS, with Media3 ExoPlayer, AVPlayer and other players that play an HLS URL. It runs the core of this library, so app viewers and web viewers share in one swarm.
- [wt-tracker-rust](https://github.com/Novage/wt-tracker-rust) (recommended): a multi-core WebTorrent tracker in Rust, a port of wt-tracker that runs `wss://tracker.novage.com.ua`. A 2-core Oracle Cloud **Free** Tier Ampere A1 instance can serve more than 200k peers, about 120k on average within the free monthly traffic (one WebSocket connection per peer); [the article](https://novage.com.ua/blog/100k-p2p-video-peers-on-the-oracle-cloud-always-free-tier) tells how.
- [wt-tracker](https://github.com/Novage/wt-tracker): a high-performance WebTorrent tracker for Node.js using [µWebSockets.js](https://github.com/uNetworking/uWebSockets.js).
- [Aquatic](https://github.com/greatest-ape/aquatic): a high-performance WebTorrent and BitTorrent tracker written in Rust.
- [OpenWebtorrent Tracker](https://github.com/OpenWebTorrent/openwebtorrent-tracker): a multi-threaded WebTorrent tracker in C++ that runs `wss://tracker.openwebtorrent.com`.
- [bittorrent-tracker](https://github.com/webtorrent/bittorrent-tracker): official WebTorrent tracker implementation for Node.js.

## Documentation and Important Links

- Guides [for HTML pages and web apps](https://novage.com.ua/blog/setting-up-p2p-video-on-a-web-page-in-5-minutes-for-free), [for native apps](https://novage.com.ua/blog/p2p-media-loader-native) and [for Samsung Tizen TV apps](https://github.com/Novage/p2p-media-loader/blob/main/api_documentation.md#using-p2p-media-loader-in-samsung-tizen-tv-apps)
- [API documentation](https://novage.github.io/p2p-media-loader/docs/v5.1/)
- [v4 → v5 migration guide](https://github.com/Novage/p2p-media-loader/blob/main/MIGRATION.md)
- [Changelog](https://github.com/Novage/p2p-media-loader/blob/main/CHANGELOG.md)
- [P2P development, support & consulting](https://novage.com.ua/)
- [Demo](http://novage.com.ua/p2p-media-loader/demo.html)
- [Contributing to our project](https://github.com/Novage/p2p-media-loader/blob/main/CONTRIBUTING.md)
- [FAQ](https://github.com/Novage/p2p-media-loader/blob/main/FAQ.md)
- [Overview](http://novage.com.ua/p2p-media-loader/overview.html)
- [Technical overview](http://novage.com.ua/p2p-media-loader/technical-overview.html)
- npm packages
  - [Core](https://npmjs.com/package/p2p-media-loader-core)
  - [HLS.js integration](https://npmjs.com/package/p2p-media-loader-hlsjs)
  - [Shaka Player integration](https://npmjs.com/package/p2p-media-loader-shaka)
  - [dash.js integration](https://npmjs.com/package/p2p-media-loader-dashjs)
  - [Video.js 8 integration](https://npmjs.com/package/p2p-media-loader-videojs)
- ES modules CDN
  - [Core](https://cdn.jsdelivr.net/npm/p2p-media-loader-core@^5/dist/) — three builds: `p2p-media-loader-core.es.min.js` with the HLS and MPEG-DASH manifest parsers, `p2p-media-loader-core-hls.es.min.js` and `p2p-media-loader-core-dash.es.min.js` with one. Load exactly one; each carries its own copy of the core
  - [HLS.js integration](https://cdn.jsdelivr.net/npm/p2p-media-loader-hlsjs@^5/dist/)
  - [Shaka Player integration](https://cdn.jsdelivr.net/npm/p2p-media-loader-shaka@^5/dist/)
  - [dash.js integration](https://cdn.jsdelivr.net/npm/p2p-media-loader-dashjs@^5/dist/)
  - [Video.js 8 integration](https://cdn.jsdelivr.net/npm/p2p-media-loader-videojs@^5/dist/)
- IIFE builds CDN (for older browsers and Smart TVs)
  - [HLS.js integration](https://cdn.jsdelivr.net/npm/p2p-media-loader-hlsjs@^5/dist/p2p-media-loader-hlsjs.iife.min.js)
  - [Shaka Player integration](https://cdn.jsdelivr.net/npm/p2p-media-loader-shaka@^5/dist/p2p-media-loader-shaka.iife.min.js)
  - [dash.js integration](https://cdn.jsdelivr.net/npm/p2p-media-loader-dashjs@^5/dist/p2p-media-loader-dashjs.iife.min.js)
  - [Video.js 8 integration](https://cdn.jsdelivr.net/npm/p2p-media-loader-videojs@^5/dist/p2p-media-loader-videojs.iife.min.js)

## Web Browsers Support

- **Chrome** on desktops and Android
- **Firefox** on desktops and Android
- **Safari** on macOS
- **Safari** on iPadOS (iPad)
- **Safari** on iOS (iPhone, iOS version 17.1+ required)
- **Edge** on Windows
- **Samsung Tizen** TVs from 2020 (Tizen 5.5 or later), in the TV's browser and in Tizen web apps. The [guide](https://github.com/Novage/p2p-media-loader/blob/main/api_documentation.md#using-p2p-media-loader-in-samsung-tizen-tv-apps) lists the players to use and what is not tested yet

## Key Features

- Supports live and VOD streams over HLS or MPEG-DASH protocols
- Supports multiple HTML5 video players and engines:
  - Engines: HLS.js, Shaka Player, dash.js, Video.js 8 (VHS)
  - Video.js 10 needs no integration package of ours: it plays HLS and MPEG-DASH through media adapters powered by HLS.js and dash.js, which the HLS.js and dash.js integrations drive directly
  - Video players: [Clappr](http://clappr.io/), [MediaElement](https://www.mediaelementjs.com/), [DPlayer](https://dplayer.diygod.dev/), [ArtPlayer](https://artplayer.org/), [ReactPlayer](https://github.com/cookpete/react-player), [xgplayer](https://h5player.bytedance.com/en/), [OpenPlayerJS](https://www.openplayerjs.com/), [PlayerJS](https://playerjs.com/) , and others that support HLS.js or Shaka video engines. These players can be integrated via custom integration with the library API.
  - Make sure the player plays HLS through HLS.js, not through the browser's own HLS playback, which bypasses P2P. Safari and recent Chrome both report native HLS support, and some players prefer it by default: MediaElement, for one, needs `renderers: ["native_hls", "html5"]` to use HLS.js first.
- Supports adaptive bitrate streaming of HLS and MPEG-DASH protocols
- Supports DRM-protected and encrypted streams, including Widevine, PlayReady, FairPlay, and HLS AES-128:
  - Peers exchange segments exactly as the CDN delivers them, still encrypted. Decryption stays in the video player; the library never decrypts media and never stores or shares decrypted data
  - Key and license requests are never intercepted and never travel between peers — they always go directly to your license server
  - Not applicable to per-session encryption or forensic watermarking, where every viewer receives different bytes for the same segment. P2P must be disabled for such content
- There is no need for server-side software for simple use cases. By default **P2P Media Loader** uses publicly available servers:
  - WebTorrent trackers - [wss://tracker.novage.com.ua](https://novage.com.ua/), [wss://tracker.webtorrent.dev](https://webtorrent.dev/), [wss://tracker.openwebtorrent.com](https://openwebtorrent.com/)
  - STUN servers - [Public STUN server list](https://gist.github.com/mondain/b0ec1cf5f60ae726202e)

## Reduce the Bundle Size

These steps apply when you bundle the npm packages yourself, with Vite, webpack, Rollup or esbuild. The prebuilt bundles in each package's `dist/` folder already include them.

- **Use the browser's XML parser (MPEG-DASH only).** The MPEG-DASH manifest parser is published for Node and browsers alike, so it imports a complete XML parser, `@xmldom/xmldom`. Every browser already has one. Point that import at `p2p-media-loader-core/shims/xmldom`, which exports the browser's `DOMParser`. This removes about 23 KB, gzipped.
- **Leave out the diagnostics ledger.** The packages contain a ledger of open resources that is used in testing, and it is off unless you turn it on (see [Diagnostics](#diagnostics) below). Define `__P2PML_DIAGNOSTICS__` as `false` to remove it. This removes about 2 KB, gzipped.

Vite:

```js
// vite.config.js
export default {
  resolve: {
    alias: { "@xmldom/xmldom": "p2p-media-loader-core/shims/xmldom" },
  },
  define: { __P2PML_DIAGNOSTICS__: "false" },
};
```

webpack, in a CommonJS config — name the file `webpack.config.cjs` in a project with `"type": "module"`:

```js
// webpack.config.js
const webpack = require("webpack");

module.exports = {
  resolve: {
    alias: { "@xmldom/xmldom$": "p2p-media-loader-core/shims/xmldom" },
  },
  plugins: [new webpack.DefinePlugin({ __P2PML_DIAGNOSTICS__: "false" })],
};
```

Things to know:

- Use the alias in browser builds only. The replacement reads `window.DOMParser` when it loads, so keep the real package for code that runs in Node, for example in server-side rendering.
- The alias applies to every package in your build that imports `@xmldom/xmldom`. Each of them then gets the browser's parser, which has the same `parseFromString` method.
- Do not alias the Babel helper `@babel/runtime/helpers/extends` that the HLS parser imports. Other packages load it with `require()`, which needs the original module, and it is only a few hundred bytes.
- You do not need to choose a protocol. The HLS.js integration includes only the HLS parser, and the dash.js integration only the MPEG-DASH parser. The Shaka and Video.js integrations include both, because those players play both.

## Diagnostics

The ledger records each resource the library opens and closes — loaders, peers, tracker sockets, timers, storage and player hooks — with counters of results, and anomalies such as a timer that fires after its owner was destroyed. It is off by default, and costs almost nothing while off.

To turn it on, set the `debug` namespace before the page loads, then reload. The decision is made once, at the ledger's first record, so turning it on later in the same page has no effect:

```js
localStorage.debug = "p2pml:diagnostics";
```

The ledger appears on `window` at that first record, so read it once a player has started:

```js
const snapshot = window.__p2pmlDiagnostics.snapshot();
// snapshot.live: open resources by kind; snapshot.open: each open resource;
// snapshot.counters: results; snapshot.probes: values read for the snapshot;
// snapshot.anomalies: states that must not occur
window.__p2pmlDiagnostics.clearAnomalies();
```

The ledger is in the npm packages unless your build defines `__P2PML_DIAGNOSTICS__` as `false`. The prebuilt bundles in `dist/` leave it out.

## Key Components of the P2P Network

All the components of the P2P network are free and open-source.

![P2P Media Loader network](https://raw.githubusercontent.com/Novage/p2p-media-loader/gh-pages/images/p2p-media-loader-network.png)

**P2P Media Loader** required browser features are:<br>

- [WebRTC Data Channels](https://caniuse.com/mdn-api_rtcdatachannel) to exchange data between peers
- [Media Source Extensions](https://caniuse.com/mediasource) or [Managed Media Source](https://caniuse.com/mdn-api_managedmediasource) are required by HLS.js and Shaka Player engines for media playback

[**STUN**](https://en.wikipedia.org/wiki/STUN) server is used by [WebRTC](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API) to gather [ICE](https://en.wikipedia.org/wiki/Interactive_Connectivity_Establishment) candidates.
There are many running public servers available on [Public STUN server list](https://gist.github.com/mondain/b0ec1cf5f60ae726202e).

A compatible [**WebTorrent**](https://webtorrent.io/) tracker is required for WebRTC signaling and to create swarms of peers downloading the same media stream.
A few running public trackers are available: [wss://tracker.novage.com.ua](https://novage.com.ua/), [wss://tracker.webtorrent.dev](https://webtorrent.dev/), [wss://tracker.openwebtorrent.com](https://openwebtorrent.com/).

It is possible to run personal WebTorrent tracker using open-source implementations: [wt-tracker-rust](https://github.com/Novage/wt-tracker-rust) (recommended), [wt-tracker](https://github.com/Novage/wt-tracker), [Aquatic](https://github.com/greatest-ape/aquatic), [OpenWebtorrent Tracker](https://github.com/OpenWebTorrent/openwebtorrent-tracker), [bittorrent-tracker](https://github.com/webtorrent/bittorrent-tracker).

**P2P Media Loader** is configured to use public **STUN** and **WebTorrent** servers by default. It means that it is not required to run any server-side software for the P2P network to function for simple use cases.

## How It Works

A web browser runs a video player that integrates with the **P2P Media Loader** library. Each instance of the library is referred to as a **peer**, and collectively, many peers form the P2P network.

**P2P Media Loader** initially downloads media segments over HTTP(S) from a source server or CDN to start media playback quickly. If no peers are available, it continues to download segments over HTTP(S), similar to a traditional media stream.

Subsequently, **P2P Media Loader** transmits media stream details and connection information, such as ICE candidates, to WebTorrent trackers. These trackers provide a list of other peers who are accessing the same media stream.

**P2P Media Loader** then connects with these peers to download additional media segments and simultaneously shares segments that it has already downloaded.

A segment the player asks for while its buffer is low is fetched over HTTP(S) at once, so a player with **P2P Media Loader** is never slower than without it. With more buffer, the request waits for a peer that has the segment while the buffer drains.

Periodically, peers in the P2P swarm download segments the swarm does not hold yet over HTTP(S) and distribute them to others via P2P. Each such segment has one elected owner among the connected peers: every peer scores itself and its neighbours for that segment, and the lowest score fetches. Ownership rotates from segment to segment, so no peer is the swarm's permanent origin.

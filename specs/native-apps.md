# Native apps

The native library is a **separate project in its own repository**,
[P2P Media Loader Mobile](https://github.com/Novage/p2p-media-loader-mobile),
not part of this one. Its own specs are the source of truth for its design:

| Its spec                | Covers                                                                            |
| ----------------------- | --------------------------------------------------------------------------------- |
| `specs/scope.md`        | Platforms, players, streams, which requests get P2P, playback in the background   |
| `specs/engine.md`       | The JS engine that runs the core: its globals, network clients, WebRTC and memory |
| `specs/api.md`          | The public API, where it differs from this one, and the Media3 integration        |
| `specs/local-server.md` | The local HTTP server, for AVPlayer and every other player that plays a URL       |

This spec gives the context that a decision in this repository needs: how the
native library uses the core, why it is built that way, and what it asks of the
core. A change here can break it without a test here failing.

## Shape

A native app plays through a native player. The native library runs **this
repository's core, unchanged**, in an embedded JS engine, QuickJS, inside the
app's process. There is no WebView and no browser.

```
  Media3                AVPlayer, or any player that plays a URL
    │ data source         │ http://127.0.0.1:<port>/…
    ▼                     ▼
  Media3 integration    local HTTP server
    └──────────┬──────────┘
               ▼
        Core (Kotlin) ─────►  QuickJS, on a thread of its own
                                └── core (the published bundle, unchanged)
                                      ├── fetch, WebSocket  → platform network
                                      └── RTCPeerConnection → libdatachannel → peers
```

| Platform           | Player               | How requests reach the library | P2P for   |
| ------------------ | -------------------- | ------------------------------ | --------- |
| Android, Google TV | Media3               | Data source                    | HLS, DASH |
| Android, Google TV | Any that plays a URL | Local HTTP server              | HLS       |
| iOS, tvOS, macOS   | AVPlayer             | Local HTTP server              | HLS       |
| iOS, tvOS, macOS   | Any that plays a URL | Local HTTP server              | HLS       |

**Why the same core, and not a second one in Kotlin.** A native peer must
derive the same swarm IDs and segment identity, speak the same messages and
follow the same prefetch rules as a browser peer. A second implementation would
have to match this one in every detail, and again at every release. With the
same core, the parse, `externalId` and `streamId` are identical by
construction. This is the reason identity is derived from the manifest rather
than from a player ([segment-identity.md](segment-identity.md)).

**Why QuickJS on every platform.** One engine means one binding and one set of
browser APIs to write and test. Apple's JavaScriptCore would save the size of
the engine on Apple platforms, but its public API does not load an ES module,
and it would need a second binding. A proposal in the native repository says
what measurement would justify it.

**The code is common.** The native parts are plain C, and the rest is Kotlin
that Android and Apple platforms share. What differs is the platform's network
client, its log, and how the local server knows the app's own player.

## The API is this one

The native API has the names, shapes and meanings of the core's API and of the
adapters': `Core`, `CoreConfig`, the events, and one engine for each player
(`Media3P2PEngine`, and `ProxyP2PEngine` for the local server). A name or a
meaning that changes here changes there too. The differences:

- **A call that gives a value is asynchronous,** also where JS answers at once:
  the core runs on another thread.
- **`close()`** ends the engine and its thread. `destroy()` keeps its meaning:
  it readies the core for the next source.
- **`segmentMemoryStorageLimit`** has a default of the native library's own: a
  tenth of the device's memory, 1024 MiB at most. The core's defaults come from
  the user agent and suit a browser: on a TV with 2.4 GB of memory, a limit of
  1024 MiB makes the system end other apps.

## The three responsibilities

Each integration does what a browser adapter does
([player-adapters.md](player-adapters.md)), and no more:

- **Manifests and segments** go through the core, which resolves each request
  through its registry, as in a browser.
- **Playback state** comes from the player, not from its requests: a player
  holding 30 seconds of buffer makes requests that look like those of one
  holding 2. The integrations for Media3 and AVPlayer read the player and report
  `bufferAhead` and `rate`. For another player on the local server, the app
  gives an adapter, which is a **required** argument: without a report every
  request that the store cannot serve is urgent and goes over HTTP
  ([playback-contract.md](playback-contract.md)), playback looks correct, and
  nothing tells the app that it gets little P2P.
- **Player settings:** a live player is placed, and its buffer limited, by the
  rules of [player-adapters.md](player-adapters.md), "Settings an adapter
  writes". The values come from the core's own `liveDelayFor`,
  `playerBufferFor` and `maxLiveLatencyFor`, so the rules have one source.

The player and the core run on different threads of the app, which is one
reason the playback contract carries no absolute position: `bufferAhead` is a
duration, so no clock or offset has to agree between them.

## The local server

The server listens on `127.0.0.1`, and the app gives the player a local URL in
place of the real one. It is one more integration of the core, but it stands
outside the player and sees only HTTP requests. These decisions follow from
that:

- **One port for each origin,** with the real path and query. A relative or
  root-relative URL in a manifest is then correct as it is.
- **It rewrites as little as it can:** the absolute URLs of segments, and of the
  playlists that lead to them. Every other URL stays, and an absolute one goes
  to its origin. A URL that the server fails to rewrite costs P2P, not playback.
- **The core never sees a local URL.** It gets the original manifest bytes with
  the real URLs. A local port in a swarm ID would keep every two viewers apart.
- **Redirects go to the player,** as local URLs, because a player resolves a
  playlist's relative URLs against the last URL it asked for. The core gets both
  URLs of a manifest, the requested one and the one after redirects, as from
  every adapter.
- **Bandwidth is shown by speed.** A player that plays a URL has no place for
  the core's number, so the server sends each segment at the bandwidth that the
  core measured. A segment from a peer or from the store would otherwise seem to
  come at once, and the player would choose too high a quality.
- **HLS only.** AVPlayer plays no DASH, and Media3 has its own integration.
- **Only the app's own player gets an answer.** Every app on a device can
  connect to a local port, and the requests can carry the user's token. The
  server checks that the connection comes from the app's own process. On Apple
  platforms, a connection from another process can show a secret in the user part
  of the URL instead, because on an iPhone a system process opens AVPlayer's
  connections.

### HLS content steering

Between the pathways that a master lists, the native library adds nothing to
what the core does ([api_documentation.md](../api_documentation.md)).

For a pathway **clone** with a new host, the two ways differ:

- **Through the local server,** the clone has P2P. The player would put the new
  host in a local URL, where nothing answers, so the server reads the steering
  manifest and leads the player to the new host itself. The core gets the
  clone's playlist with the parent's URL as the requested URL, as after a
  redirect, so the clone's viewers are in the swarm of its parent.
- **Through the Media3 data source,** as in a browser, the clone's playlist
  comes under a URL that the master does not name, and has no P2P.

So the local server takes a clone with a new host to serve the files of its
parent. The proposal
[hls-pathway-identity.md](proposals/hls-pathway-identity.md) leaves that promise
to the integrator, and the two must agree if it is adopted. A clone with whole
URLs (`PER-VARIANT-URIS`) has no P2P in either way.

## What the design asks of the core

- **Only the host's globals.** The engine supplies the globals the core reads,
  and no others: the native `specs/engine.md`, "Globals", lists them, with the
  parts of each API that are left out. A browser API the core starts to read is
  missing there until the native library adds it, and the failure shows only in
  an app. `pnpm check:node` checks the published entries in Node, not against
  that list. Some limits that a change here can meet:
  - `fetch` sends GET and HEAD without a body, and has no cookies and no HTTP
    cache. `AbortSignal.timeout` and `AbortSignal.any` are absent, and so is
    `setInterval`.
  - WebRTC has ordered, reliable data channels only, with no trickle ICE, no
    `getStats` and no ICE restart. A connection that is "disconnected" does not
    recover, and `bufferedAmount` counts less than a browser's.
  - `DOMParser` is xmldom's, for the DASH parser.
- **The published bundle.** The engine embeds `dist/p2p-media-loader-core.es.js`,
  with the HLS and DASH parsers, of an exact version that the native library
  pins ([packaging.md](packaging.md)). A change to the bundles' names or format
  is a change for it. So is one to the exports that it imports: `Core`, the two
  parsers, `debug`, and the three rules for live players above.
- **Settings and events that pass a bridge.** Settings, results and events cross
  between JS and Kotlin as JSON, and segments as bytes. A new setting, event
  field or error field reaches native apps only when the native library adds it.
- **Functions in the settings** may be the app's own, called across that bridge.
  The core's contract for each, synchronous or not, is what the bridge
  implements. A synchronous function stops the core's thread for each call, so a
  `segmentFilter`, asked for each listed segment at each playlist refresh, can
  double the core's work on a long live window.
- **No just-in-time compiler.** QuickJS interprets, so the core's work per
  segment, per timer and per manifest refresh stays small. Work that grows with
  the live window counts most: on a phone of 2019, a DASH window of an hour
  with a refresh every 2 s takes 10 to 13 % of one CPU core, and one of a minute
  takes 3 %.
- **The same peer protocol.** Native peers are peers of the web version they
  run; the protocol rules of [segment-identity.md](segment-identity.md),
  "Version discipline", apply to them unchanged. An app in the field keeps its
  core until its next update, so old versions stay in a swarm longer than on the
  web.

## What plays without P2P

As in a browser, a request the core does not recognise loads from the origin.
Keys and licences never go through peers ([encryption.md](encryption.md)). In
addition, in native apps:

- DASH through the local server;
- through the local server, an absolute URL that the server does not rewrite,
  such as one for subtitles;
- an item that Media3 prepares ahead, until it plays: an engine has one core,
  which serves the current item;
- casting to a receiver that loads the stream itself, such as a Chromecast: it
  cannot reach the device's local port, so the app gives it the real URL.

**AirPlay keeps P2P.** AVPlayer goes on with the local URL: the iPhone or the
Mac loads the segments and passes the video to the TV. With the real URL, the TV
would load the stream itself, with no P2P.

## In the background

The native library follows the player, not the app's place on the screen. While
the player plays, P2P works in both directions, also with the screen locked or
another app in front. The app keeps itself running, as any app that plays in the
background must. A paused player stays a full peer, as a paused tab does. When
the platform freezes the app, the core stops with it, and its peers see their
connections time out. When the app plays again, the core connects again and
loads over HTTP until it has peers.

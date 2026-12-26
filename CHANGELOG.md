# Changelog

Upgrade steps for each major version live in [MIGRATION.md](MIGRATION.md); this
file records what changed and why. Releases before 4.0.0 are listed under
[GitHub releases](https://github.com/Novage/p2p-media-loader/releases).

## 5.1.1

### Fixed

- **HLS delta updates no longer give segments wrong IDs.** HLS.js and Shaka ask
  for a delta update (`_HLS_skip`) wherever the server offers one
  (`CAN-SKIP-UNTIL`), also with low-latency mode off. The core did not read
  how many segments the update leaves out (`EXT-X-SKIP`), so it gave each
  listed segment the ID of an older one, and peers could send each other
  wrong segments. It also dropped the skipped segments, which then loaded
  without P2P, and reported a live window that was too short. It now numbers
  the segments as in the whole playlist and keeps the skipped ones it knows.
  Peers on an older 5.x version still give wrong IDs on such a stream, so
  update every viewer of one together.
- **Variants that only the query tells apart keep P2P** when the player adds
  HLS delivery directives (`_HLS_msn`, `_HLS_part`, `_HLS_skip`) to a playlist
  refresh. Such a refresh became a stream of its own, and the variant's own
  stream stopped updating. A `swarmId` function now gets a URL without them.
- **dash.js now uses the bandwidth the core measured.** For a segment that was
  already in storage, dash.js either ignored it, as a hit in the browser's
  cache, or used the browser's timing of the core's HTTP download, which leaves
  P2P out. It used the core's bandwidth for 2 of 310 such segments, so its
  estimate could be far below what HTTP and P2P delivered together. It now uses
  the core's bandwidth for every segment the core serves, as the other players
  do.

## 5.1.0

### Added

- **`validateHTTPSegment` is back, for HTTP sources that others run,** such
  as PeerTube's webseeds. It checks a segment whose bytes all came over HTTP,
  also one that completes from bytes already held. A failure fails the
  attempt with `http-segment-validation-failed`, which counts against
  `httpErrorRetries`, and the next attempt starts again from byte 0, where
  `httpRequestSetup` can choose another source. While it is set, no source
  goes on from, or is judged by, what another source left, so a failed check
  names one kind of source; a request that resumes HTTP's own bytes goes to
  the same server, or the check cannot tell which server failed. A download
  that holds a peer's bytes is still checked with `validateP2PSegment`, which
  differs from 4.x. Without it, HTTP is trusted, as in 5.0.0. See
  [MIGRATION.md](MIGRATION.md).
- **`p2pMaxSegmentSize`, the largest segment a peer may say it sends,** 256
  MiB by default. It applies where the size is not yet known from a byte
  range or from HTTP. A peer that gives a larger size is closed, and the
  segment loads from another source. A stream whose segments are larger
  shares them only once the option is raised.

### Removed

- The console warning for `validateHTTPSegment`, and the diagnostics counter
  `Config:removed-key`, which nothing records now.

### Fixed

- **A DASH MPD whose segments run from long ago no longer stops the page.**
  mpd-parser lists every segment of a numbered template at once, in the
  player's callback. The static MPD of a livesim2 stream that stopped runs
  from 1970: about 900 million 2 s segments, which held the main thread for
  2–4 s with dash.js and Shaka before mpd-parser threw. The core now counts
  each Representation's segments first. A live `@duration` template with no
  `@endNumber` and more than 10,000 is given a shorter `timeShiftBufferDepth`,
  so that only its newest segments are listed, with the same numbers and
  identities; the window it reports for placement is still the MPD's. Any
  other Representation of more than 100,000, including a `SegmentTimeline`
  whose last `S` repeats without end, is left out and plays without P2P. The
  ledger counts both (`ManifestParse:window-clamped`,
  `ManifestParse:representation-left-out`).
- **A peer can no longer make the tab hold more than a bound.** Any peer in a
  swarm could:
  - send a text message, which the core read as an array length: ten bytes
    made a 4 GB array, and the peer stayed connected to send more;
  - start a command and never end it, while the core held every byte;
  - give a negative or a very large segment size, and then send bytes for as
    long as it liked, each chunk resetting `p2pNotReceivingBytesTimeoutMs`.

  The core now closes such a peer: a text message, a command past 1 MiB, a
  negative size, and a size past `p2pMaxSegmentSize` are protocol errors,
  counted as `PeerClosed:protocol-violation`. A peer that holds a segment
  past its own bound answers `SegmentAbsent` for it
  (`SegmentAbsent:over-max-size`), so that peers with the same bound do not
  close it. The bytes of a download that failed, such as a peer's that sent
  some and stalled, are now kept as those of a paused download: while the
  segment is in the queue, and for at most as many downloads as there are
  slots. A VOD segment held them for good before. No message on the wire
  changes.

- **A peer that stored a long DASH VOD is no longer closed by the others.**
  A segment announcement packs the IDs in groups that share all but the low
  byte, and gives the number of groups in one byte. A peer that stored more
  than 255 groups of one stream — about 1.8 h of a DASH Representation, or
  65,280 HLS segments — sent a count that wrapped; each receiver failed to
  read the announcement and closed the peer as a protocol error. A peer now
  announces the 255 groups nearest the position, which every 5.x peer reads,
  and counts each such announcement (`SegmentsAnnouncement:groups-limited`).
  The other segments it stored are not offered. Fixes #588; #589 tracks a
  protocol that announces them all.
- **A live DASH stream with a new period every minute is placed a full window
  behind live.** The core measured the window of a Representation that spans
  periods from the start of the latest period, not of the earliest it lists.
  On livesim2's `periods_60` (a 60 s window, 2 s segments), `liveDelayFor`
  fell to about 4 s at each new period and climbed back to 58 s over the
  minute, and a player placed by it, as the dash.js adapter places dash.js,
  ran a few seconds behind live. The window now runs from the earliest
  period, and the delay stays at 58 s.
- **A live DASH MPD with many periods no longer fills the thread that
  parses it.** mpd-parser lists each live period up to the present, past the
  next period's start, and the core dropped what lay past the period's end.
  On livesim2's `periods_60` with a 1 h window, 61 periods made mpd-parser
  list 115,288 segments to keep 3,600, at every 2 s refresh: 267 ms in Node,
  and about 94 % of one core in the Android engine. Once a period's last
  segment has ended, mpd-parser now gets its segment count, and the same MPD
  parses in 13 ms. The segments listed do not change.

## 5.0.0

The core parses HLS and MPEG-DASH manifests itself. A player integration no
longer describes streams and segments to the core: it hands over every manifest
the player fetches, routes segment requests through the core, and reports
playback state. Identity follows from the manifest rather than from whatever
each integration composed, so peers on different players share one swarm. The
design is written down in [`specs/`](specs/).

**Wire compatibility: none with 4.x.** The peer protocol is `v3`, and 5.x peers
form separate swarms from 4.x peers. Roll a deployment over in one step; mixed
versions do not exchange segments, and every stream still plays over HTTP
throughout.

### Added

- **ArtPlayer, ReactPlayer and xgplayer examples.** The demo and the API
  documentation show ArtPlayer with HLS.js and with dash.js: it plays both
  through a custom type that hands over its video element, as DPlayer does.
  ReactPlayer and xgplayer play HLS through HLS.js, ReactPlayer through Mux's
  `hls-video-element` and xgplayer through its `xgplayer-hls.js` plugin; the
  engine's loaders go into the config each builds HLS.js from. Their DASH
  playback is not supported: ReactPlayer's `dash-video-element` initializes
  dash.js before the engine can bind it, and xgplayer's DASH plugins use
  engines of their own or Shaka 2. No integration package is needed.
- **`swarmId` can be a function, which names each source's swarm.** The
  player integrations keep one core for a player, so a configured string
  names every source it plays: a player reused for a playlist put every
  video's `main0` in one swarm, where peers could exchange segments of the
  wrong video. A function is called once for each source, with the URL that
  would name its swarm by default, without and with its query, and again for
  the next source after `destroy()`; it returns the content's identifier. A
  throw or an empty string fails the stream's registration. The string form
  is unchanged.
- **A `segmentFilter` keeps chosen segments off P2P**, such as personalised
  ads that a server inserts into a shared playlist, for every player and for
  HLS and DASH. The core asks it about each segment, with what the manifest
  says of the segment: URL, byte range, stream, times, the HLS
  `EXT-X-DISCONTINUITY`, `EXT-X-CUE-OUT`, `EXT-X-CUE-OUT-CONT` and
  `EXT-X-CUE-IN` tags, and the DASH period start. A segment it rejects is passed
  through: the player loads it over HTTP, and the core does not download it
  and never uploads it. A filter that throws keeps the segment off P2P. `Segment:filtered` and `Segment:filter-failed` count the outcomes.
  Proposed for 4.x in
  [#577](https://github.com/Novage/p2p-media-loader/pull/577).
- **Smaller bundles for integrators who bundle the npm packages.** The core
  exports `p2p-media-loader-core/shims/xmldom`, the browser's `DOMParser`, to
  alias `@xmldom/xmldom` to in a browser build: about 23 KB gzipped less for
  MPEG-DASH. Defining `__P2PML_DIAGNOSTICS__` as `false` removes the
  diagnostics ledger, about 2 KB more. The README's "Reduce the Bundle Size"
  shows both for Vite and webpack; the prebuilt bundles already include them.
- **Identity is computed in the core, from the manifest** — the HLS media
  sequence number, or the DASH presentation time in 100 ms units — rather than
  by each integration out of what its player exposes. Peers on different
  players derive the same identity for the same segment, so a swarm shared
  between players holds in practice. A rendition is still a swarm: engines left
  on their own adaptive logic may sit in different ones. A DASH segment
  numbered by a `SegmentTemplate@duration` is placed from its period start,
  whatever the template's `presentationTimeOffset`, so the periods of a live
  stream that repeat the same Representations no longer give two segments one
  identity. 5.0.0-alpha.2 and alpha.3 did: the storage served the previous
  period's segment for the next one's request, and dash.js stalled at each
  period change. See
  [`specs/segment-identity.md`](specs/segment-identity.md), "Where a numbered
  template's segment sits on that timeline". A DASH segment that starts and
  ends in one 100 ms unit, such as the 10.7 ms tail of angel-one's English
  audio, has the ID of the next segment, so it is not shared: the player loads
  it over HTTP, and `Segment:unshared-too-short` counts it. Before, the store
  and the peers could give one of the two segments for the other. Each DASH
  segment is clipped to its period, which ends at its `Period@duration` or the
  next period's start: the parser listed a live period's numbered segments
  past that end, the last one inside with a full template duration, and a
  period's first segment can start before the period. Where one
  Representation spans both periods, those segments took the IDs of the
  neighbouring period's segments, which the core's prefetch could store and
  then serve for them. The segments past the end are left out.
- **The HLS.js and Shaka integrations need much less of their players' APIs.**
  Neither describes streams or segments any more, so neither decorates a
  manifest parser nor reads its player's internal representation of the stream.
  That reduction is what made the dash.js and Video.js adapters below
  straightforward to write.
- **`p2p-media-loader-dashjs`.** dash.js gets an adapter of its own.
  `bindPlayer(player)` before `player.initialize()`.
- **`p2p-media-loader-videojs`.** Video.js 8 plays both protocols through VHS;
  the adapter attaches per player through that player's own request hooks, with
  an optional `p2pMediaLoader` plugin for integrators who prefer that style.
  Video.js 10 needs no package of ours — it plays through HLS.js and dash.js
  media adapters, which the existing integrations drive directly.
- **DASH `SegmentBase`.** The segment list lives in a `sidx` box inside the
  media file; the core recognises the index request and reads the box out of
  the response the player already fetched, so these streams share like any
  other. WebM representations index with an EBML `Cues` element, which the core
  does not read; they play without P2P.
- **DASH live streams numbered from the clock share up to the live edge.** For
  an MPD whose `SegmentTemplate@duration` numbers segments from the wall clock,
  the core synchronizes with the MPD's `UTCTiming` server, as the players do,
  and lists each new segment when it becomes available rather than at the next
  MPD refresh. A player that asks for the newest segment the moment it exists —
  dash.js does for audio — gets it through the core, and the list holds on a
  device whose clock is wrong. The same applies to a `SegmentTimeline` that
  repeats its last entry until the present (`S@r` < 0) under a `$Number$`
  template; its list now ends at the last segment that has ended, where it
  reached up to one `minimumUpdatePeriod` ahead, so the live window that
  `processManifest` reports is shorter by as much. The core asks the MPD's time
  servers in order until one answers, once for each source it plays. When none
  answers, it keeps the local clock and asks again at most once a minute. See
  [`specs/manifest-registry.md`](specs/manifest-registry.md), "Segments computed
  from the clock".
- **One peer is elected to fetch each new live segment over HTTP** and the rest
  take it from that peer. Each scores itself and its neighbours with a hash of
  peer id and segment id, so the choice needs nothing on the wire; the ranked
  others step in only when the owner is late enough to threaten playback. The
  random timer it replaces cost two peers on one machine about a tenth of their
  traffic to duplicate fetches.
- **New core API**: `processManifest`, `isSegmentIndex`, `processSegmentIndex`,
  `updatePlayback` with `getPlaybackStateFromMediaElement`,
  `byteRangeFromRangeHeader`, and the
  `onSegmentRegistryMiss` event for a segment request the registry did not know.
  `processSegmentIndex` catches a throw from a custom parser's
  `parseSegmentIndex`: the index loads without P2P, and
  `SegmentIndex:read-failed` counts it.
- **`SegmentResponse.streamType` gives the type of the segment's stream.**
  The core measures the `bandwidth` of each stream type in its own way, and
  can give an audio rendition more than the main stream. A player that
  estimates its bandwidth from every segment it loads, such as Media3, needs
  the type to count the main stream only, as HLS.js does.
- **Manifest parsers are selected statically**, through
  `CoreConfig.manifestParsers` and the `p2p-media-loader-core/hls` and
  `p2p-media-loader-core/dash` subpaths, so a deployment carries only the
  parsers it uses. Prebuilt bundles follow: `p2p-media-loader-core.es.min.js`
  carries both, `-hls` and `-dash` carry one.
- **Each announce reports the bytes this peer moved in the swarm.** The
  standard `uploaded` and `downloaded` fields, which were always 0, now carry
  the swarm's totals since the peer joined it: `downloaded` counts every
  delivered segment, over HTTP and P2P, and `uploaded` the bytes of every
  completed upload. Every byte uploaded is another peer's P2P download, so a
  tracker can compute each swarm's P2P and HTTP bytes and their ratio with no
  change to the protocol. See the WebTorrent client's
  [`spec.md`](packages/p2p-media-loader-core/src/webtorrent/webtorrent-client/spec.md).
- **`CoreRequestError.httpStatus` and `RequestError.httpStatus`.** A failed
  `loadSegment` carries the status of the HTTP response that failed it, and
  its cause is that attempt's `RequestError`, for an integration to report to
  its player as the player's own loader would; `onSegmentError` gives the
  status of each refused response. Absent for a timeout, a network error, a
  body of the wrong length, an answer to a range the core asked for to go on
  from bytes it held, and an HTTP download that prefetch started before the
  player asked: a live segment fetched as soon as the playlist lists it can
  meet a 404 that the player's own, later request would not.

### Changed

- **`httpDownloadTimeWindow` is 30 s by default, not 3000 s.** The HTTP
  window is the lead an elected owner gets on the other peers, and a few
  segments are enough. At 3000 s, the swarm took a whole VOD from the origin
  within a minute: two peers on a 10.5-minute VOD fetched 104–119 segments over
  HTTP where the players alone fetched 30–64, so a viewer who left early cost
  the origin more than playback without P2P. At 30 s, HLS.js took 45 segments
  against 64 without P2P, dash.js 60 against 63 and Shaka 30 against 30, with
  the same P2P share as at 60 s; live does not change, since the placement
  keeps the player's request next to the edge. A seek on VOD now loads its
  first segment over HTTP, as without P2P, where a deep window had often
  fetched it already. `p2pDownloadTimeWindow` stays 6000 s: a P2P download
  never costs the origin.
- **An HLS stream's `codecs` property is the `CODECS` list as the manifest
  writes it.** A variant's `codecs` is its whole list, video and audio
  together, in place of its video codecs alone; an alternate audio rendition,
  whose tag states no codecs, has none, in place of the audio codecs of the
  variant that refers to its group. A DASH video stream's `codecs` is its
  `@codecs` as written too, in place of the video codecs of a list that also
  names audio. Properties do not enter the default stream
  ID, so swarms do not change; only a `streamIdBuilder` that reads `codecs`
  sees the difference, and it can read a rendition's group and the group's
  codecs from the manifest's text. The core no longer depends on
  `@videojs/vhs-utils`, and each prebuilt bundle is about 1.2 KB smaller.
- **Segment requests are addressed by URL and byte range**, not by a runtime
  identifier the integration composed. `loadSegment(url, { byteRange?, signal? })`
  returns a promise; `hasSegment`, `isSegmentLoadable` and `abortSegmentLoading`
  take the same pair.
- **Playback is reported as `{ bufferAhead, rate }`** rather than an absolute
  position, and every integration reports it. The core keeps no playhead: the
  segment a player requested last is its position, and the reported buffer
  decides whether that request is urgent. A player that never reports is taken
  as one with nothing buffered. See
  [`specs/playback-contract.md`](specs/playback-contract.md).
- **Only a player's own request is urgent.** A request is fetched over HTTP at
  once when the player's buffer is below `urgentBufferThreshold`; with more
  buffer, it waits for a peer while the buffer drains. In 4.x every segment
  within the high-demand window ahead of the playhead was fetched over HTTP,
  whether the player had asked for it or not. A player with P2P is now never
  slower than without it, on the same player parameters, and never faster at
  the cost of HTTP bytes. An urgent request also has the link to itself: the
  peer's HTTP prefetch stops while it downloads, so that the owner's
  prefetch does not slow it down. The core needs no seek detection: after a seek, the
  player's first request at the new place is urgent because its buffer is
  empty there, and nothing at the place it left is urgent. Backups in the
  prefetch election act only on the segment their own player has requested.
  See [`specs/playback-contract.md`](specs/playback-contract.md), "Urgency",
  and [`specs/prefetch.md`](specs/prefetch.md), "Backups".
- **A player's request gets one HTTP attempt, and the player retries.** When
  it fails at the origin, the request goes once to a peer that has the
  segment, so that an origin that fails does not hold the player while a peer
  has it, and then fails with a `CoreRequestError` that carries the HTTP
  status. A core that retried as well would give each of the player's
  retries, which starts with no failed attempts, every `httpErrorRetries`
  attempt again: with HLS.js's default `fragLoadPolicy`, up to 21 origin
  requests for one failing fragment, where HLS.js without P2P makes 7. Each
  request of the player now costs the origin one request, as without P2P;
  prefetch still retries a segment it owns. The HLS.js adapter reports the
  status, so HLS.js retries by its own status rules: a 404 that it does not
  retry is not retried. The Shaka adapter reports the status as
  `BAD_HTTP_STATUS`, as Shaka's own loader does: Shaka retries any status
  alike, but an application reads it, and so does the `downloadfailed`
  event, which had 0. Such an error has Shaka's data, `[uri, status, null,
{}, requestType, uri]`, not the `CoreRequestError` in `data[1]`, which a
  failure with no status still carries. The dash.js and Video.js 8 adapters
  report a core
  failure as before. A player with few retries of its own now tolerates
  less: Shaka's default `retryParameters` make two attempts, so an origin
  that fails for about 2 s fails the segment, where the core's retries used
  to last it out.
  Raise `streaming.retryParameters` where that matters.
  `httpErrorRetries` applies to prefetch.
- **Prefetch's HTTP retries wait.** In 4.x a failed HTTP download was tried
  again at once, so a short burst of 5xx answers spent every
  `httpErrorRetries` attempt within milliseconds. A retry now waits 1 s, and
  twice as long after each further failure up to 30 s (1 s and 2 s with the
  default of 3 attempts), and a peer that gets the segment meanwhile sends it.
- **A live player is placed as deep in the live window as the window allows**,
  by one rule shared across the adapters, so the segments between a peer's
  buffer and the live edge are as many as possible for peers to exchange.
  Video.js 8 has no setting for this, so its adapter writes the delay into the
  manifest VHS parsed and caps that player's buffer goal: on 2 s DASH segments
  two Video.js peers went from sharing nothing to sharing segments both ways. On
  HLS.js and dash.js, a viewer that a pause or a stall leaves more than two
  segments past that placement is brought back to it — through the latency limit
  the adapter sets on HLS.js, and when playback resumes on dash.js — so the
  player keeps fetching segments its peers still hold, rather than playing on
  behind the window over HTTP alone until it stalls. On a DVR window wider than
  that, a viewer who rewound into the window stays where they chose, and is
  brought back only once a pause carries them out of it.
- **`highDemandTimeWindow` is renamed `urgentBufferThreshold`, and is optional
  and derived on live.** A config that still names the old key gets one
  console warning for each core, and the key is ignored. Left unset, VOD keeps 15 s and a live stream gets half
  of what the player buffers — at least a segment, at most 15 s — from the live
  window's geometry, so the other half of the buffer is room for the prefetch
  election. Off live a number is still the threshold; on live it is capped at
  half the player's buffer, since nothing configured here widens that buffer
  and a threshold past half of it would make every request urgent. The
  adapters size the player's forward buffer one segment short of the live
  delay rather than to the urgency threshold, on hls.js, dash.js and Shaka
  alike, and hls.js tunes a four-segment playlist, the narrowest with
  room in it. An adapter sizes that buffer only where it also placed the
  player: an integrator who set the live delay — on hls.js any of the four
  live sync settings — keeps the player's own buffer. On VOD every adapter
  leaves the player's own buffer, where the hls.js adapter of 4.x held it to
  `highDemandTimeWindow`: a request made above the threshold waits for a peer. On a four-segment live playlist, where the delay, the window and
  the buffer all measured 15 s, two peers pulled 1.68 copies of each segment
  from the origin and no election ever ran. The memory storage keeps three
  trailing segments on live, under a floor of 15 s, instead of the window's
  length. See [`specs/playback-contract.md`](specs/playback-contract.md), "The
  urgency threshold".
- **Segment storage is told when a live window moves past segments**, through
  the optional `SegmentStorage.onSegmentsRemoved`, and the memory storage drops
  them at once. Nothing can request such a segment again. A paused live player
  keeps fetching its share for its peers, as the election needs, and its
  storage kept every segment after its frozen position: on one stream with one
  peer, 9.5 MiB in a 45 s pause, bounded only by the storage brake. It is now
  bounded by the live window. The storage is also told each stream type's
  position, as a third argument of `onPlaybackUpdated`, and the memory storage
  judges each segment by its own type's position. See
  [`specs/playback-contract.md`](specs/playback-contract.md), "What the segment
  store receives".
- **A stream's swarm is named by its place in the manifest**, not by a hash
  of its properties: for HLS its type and its index among the master's
  streams of that type (`main0`, `secondary1`), for DASH its type and its
  Representation `@id` (`main-video-720`). A server predicts every infohash
  from the stream IDs alone, to ask a tracker for each quality's statistics.
  An origin may rewrite a master's attributes per request: Akamai's live
  packager publishes the encoder's current `BANDWIDTH`, and on a channel that
  alternates programmes the current programme's `FRAME-RATE`, 24 or 25. A
  hash of them split one rendition's viewers into two swarms by when each
  started; the index does not change. An MPD's ad period whose Representation
  matched the content's in all but bitrate gave the content a second swarm
  after the break; the `@id` does not change. See
  [`specs/segment-identity.md`](specs/segment-identity.md), "Stream identity".
- **`streamSwarmIdBuilder` is now `streamIdBuilder`**, and returns only the
  stream ID; the core adds the protocol version and the `swarmId`. It receives
  the default stream ID, the HLS index, every stream of the manifest and the
  manifest's text, for a master that lists its streams in another order for
  each request or viewer.
  `Stream.identityHash` is `Stream.streamId`, `buildStreamSwarmId` takes
  `(swarmId, streamId)`, and `computeStreamIdentityHash` and
  `computeStreamSwarmId` are removed. The core no longer compares two streams
  that get one stream swarm ID: a builder must give each stream of the
  content its own ID, and `onStreamRegistrationError` reports only a builder
  that returns no usable ID. See
  [`MIGRATION.md`](MIGRATION.md).
- **ESM bundles of the engine packages import the core and its parsers by bare
  specifier.** A page's import map needs an entry for each, all pointing at one
  core bundle; a missing entry fails at module resolution rather than silently.
  See [`specs/packaging.md`](specs/packaging.md).
- `ShakaP2PEngine.registerPlugins` registers only the networking schemes.
  Shaka's own manifest parsers are no longer replaced. Calls are counted, and
  `unregisterPlugins` hands the schemes back to Shaka's own plugins when the
  last call is matched — two players on a page each registering on mount keep
  P2P until the second leaves. `bindShakaPlayer` throws when no registration
  is in effect; register before binding.
- **Every engine's `destroy()` runs each teardown step whatever the others
  made of themselves, and raises the first failure once it is done.** A
  segment storage supplied through `customSegmentStorageFactory` that throws
  from its own teardown now surfaces from `destroy()` rather than being lost;
  a call that expected `destroy()` never to throw should be prepared for it.
- Shaka's `player.preload()` is not supported. A preloaded manifest is fetched
  under the source that is playing and read into that source's core, which the
  `load()` of the preloaded source then tears down — and Shaka does not fetch
  the manifest again, so the new source plays without P2P. Call `load(uri)`
  directly.
- A media playlist processed before its master is not supported. A stream's
  identity and type are fixed by the first manifest that registers it; a
  master arriving afterwards attaches its declaration to the anonymous stream
  but does not identify it, and the stream shares only while it is alone of
  its type. No player produces this order — the master is the first manifest a
  player fetches — so it concerns only code calling `Core.processManifest`
  directly. See [`specs/manifest-registry.md`](specs/manifest-registry.md).
- `Stream.runtimeId` is the manifest-derived stream key: the media playlist URL
  for HLS, the Representation id for DASH.
- **The core registers video and audio streams only**, by what the manifests
  declare, so no adapter has to tell a track's kind. An HLS master's subtitle
  renditions and I-frame playlists are remembered by URL and their media
  playlists register nothing when they arrive — every adapter hands them over
  like any other — and a playlist declaring `EXT-X-I-FRAMES-ONLY` needs no
  master to be ignored. An MPD's text, thumbnail and trick-mode
  `AdaptationSet`s are left out where it is read. The segments of subtitles
  and trick play are still recognised, so a player's request for one loads
  over HTTP without counting as a registry miss. See
  [`specs/manifest-registry.md`](specs/manifest-registry.md).
- **HLS alternate video renditions are declared streams.** An
  `EXT-X-MEDIA TYPE=VIDEO` rendition with a playlist of its own — a camera
  angle, which Shaka plays — registers as a main stream, counted after the
  variants, and is shared. It used to register anonymously when its playlist
  arrived, and never shared. See [`specs/segment-identity.md`](specs/segment-identity.md).

- **The Shaka engine turns Shaka's own segment prefetch off**
  (`streaming.segmentPrefetchLimit` 0 on a Shaka that has it) and gives it back
  on `destroy()`. Shaka 5 asks for the next segment while the one it needs is
  still loading; the core serves one request for each stream, so the second
  aborted the first. At rate 2 on DASH this stopped playback for good. The
  core prefetches for the player anyway. Only an abort Shaka asked for is
  reported to it as an abort, which it never retries; one the core made is a
  network error, which Shaka's retry parameters govern. See
  [`specs/player-adapters.md`](specs/player-adapters.md).
- **The HLS.js engine plays a low-latency HLS stream by its full segments.**
  `getConfigForHlsJs()` carries `lowLatencyMode: false`, which the mixin
  applies unless the integrator set `lowLatencyMode` themselves; an
  integration that spreads that config into its own overrides it by setting
  `lowLatencyMode` after the spread. In low-latency mode HLS.js requests
  partial segments, which the core does not register, so those requests
  would bypass P2P. The Video.js adapter does the same through VHS's
  `llhls: false`.
- **On a page without WebRTC, the player loads every segment itself.** No
  peer can connect there. Before, the core took the player's requests, opened
  its tracker sockets, and announced at each interval with offers that it
  could not make. Now `isSegmentLoadable` answers `false`, as with P2P
  disabled, and no tracker socket opens.
- **A peer sends only as many offers as the swarm has other peers.** The
  tracker gives each offer to a different peer and drops the rest, so each
  extra offer only cost a WebRTC connection and its ICE gathering. The first
  announce on a tracker connection now carries no offers. Its reply counts
  the swarm, and the next announce offers once for each other peer, up to
  `webRtcOffersCount`. A peer alone sends none, and a peer that joins later
  offers to it. Each periodic announce offers once for each other peer of the
  last count, and at least once. On the three default trackers, a peer alone
  for 150 s made 2 offers where it made 25, and two peers that joined
  together made 3 where they made 30; the first connection came up to 0.3 s
  later. See the WebTorrent client's
  [`spec.md`](packages/p2p-media-loader-core/src/webtorrent/webtorrent-client/spec.md).

### Removed

- `validateHTTPSegment`, and the error type `http-segment-validation-failed`.
  HTTP is trusted, and `validateP2PSegment` now validates every download that
  holds a peer's bytes, also one that HTTP finishes: a failure closes the
  connection to that peer and does not count against `httpErrorRetries`. A
  config that still names the key gets a console warning. See
  [MIGRATION.md](MIGRATION.md). Two peer error types are new:
  `p2p-segment-size-mismatch`, when HTTP gives another size than the peer
  whose bytes it went on from (that peer is closed, with or without a
  validator), and `p2p-segment-size-conflict`, when two peers give different
  sizes (neither is closed, and the next attempt starts at byte 0). An HTTP
  attempt can fail with `p2p-segment-validation-failed` or
  `p2p-segment-size-mismatch`: the origin is not at fault, and
  `onSegmentError` names the peer in `peerId`.
- `Core.addStreamIfNoneExists`, `updateStream`, `getStreamSegmentRuntimeIds`,
  `setIsLive` and `setActiveLevelBitrate` — streams, segments and liveness all
  come from the manifest now. `setManifestResponseUrl` is optional: the first
  manifest names the swarm.
- The `Core<TStream>` generic, `StreamRegistration` and `EngineCallbacks`.
- The `p2pml:core-as-bundle` export condition, which existed to spare consumers
  a `bittorrent-tracker` dependency and Node polyfills that the core no longer
  has.
- The Plyr and Vidstack examples, from the demo and the API documentation. Both
  players are deprecated in favour of Video.js 10, which the demo and the
  documentation cover with HLS.js and dash.js. The demo's IndexedDB storage
  example now runs on plain HLS.js.

### Fixed

These predate 5.0.0 and affect 4.x deployments as well.

- The package's entry points (`lib/`) did not load in Node: the main entry
  re-exported `debug` as a named export, which Node cannot find in that
  CommonJS package. A script, a test tool or a server can now import the
  core. `pnpm check:node` loads each entry point after the build, in CI too.
- A segment served with `Content-Encoding` (`gzip`, `br`) failed every HTTP
  download: the compressed `Content-Length` was taken as its size, so the
  decoded body failed as a truncation. It is no longer taken as the size where
  the page sees the header; a cross-origin server must expose
  `Content-Encoding` for that (see [KNOWN-ISSUES.md](KNOWN-ISSUES.md)).
- An HTTP download that went on from bytes of unknown total size — the first
  answer had no `Content-Length`, as with chunked or compressed transfer —
  always failed: the `Content-Range` check compared the answer's length with
  nothing, cleared the bytes and spent an HTTP attempt. The check now runs
  only when a size is expected, and the total is taken from `Content-Range`,
  so a resumed body cut short is still found.
- A segment with a byte range (single-file fMP4 HLS, DASH `SegmentBase`)
  could not load over HTTP again once its bytes were cleared — after a failed
  validation, a `406` or `416` answer, or a length mismatch. The clear also
  forgot the segment's size, so each later answer failed the `Content-Range`
  check, and on VOD the player's request failed after its retries. The size
  from the byte range now stays.
- An HTTP response refused on its headers — an error status, or a whole file
  sent with `200` for a byte range — was never read or cancelled, so its
  connection stayed busy until the browser collected the response. An
  HTTP/1.1 host has six connections for every tab of the browser.
- An HTTP download that waited more than 3 s for the response's headers was
  aborted as stalled: `httpNotReceivingBytesTimeoutMs` ran from the start of
  the request and counted body bytes only. A slow network, a new connection
  or a CDN filling its cache can take that long, and the aborts could keep a
  player from starting. That timeout now runs from the headers, and the wait
  for them has a limit of its own, `httpFirstByteTimeoutMs`, 10 s by default.
- The bandwidth reported to the player was measured between the chunks of a
  download, which left out the wait for each response, and read a segment
  that arrived in one burst as gigabits per second. The player's adaptive
  bitrate logic then took a rendition the network could not carry: dash.js
  asked for 4K after its first segment and stalled on it. Bandwidth is now
  measured per download, from the request to the last byte, and downloads
  that run side by side are counted by their total.
- With HLS.js 1.6, a live player started three target durations from the
  edge, HLS.js's default, and stayed there with nothing to share. The
  engine set its live delay after HLS.js had read the playlist and picked
  its start, which 1.6 keeps. The delay is now set before HLS.js reads the
  playlist. Video.js 10.0.1 ships HLS.js 1.6.7, and played the USP DVR
  stream 10 s from the edge with no P2P.
- A tracker that accepted a connection and closed it at once was answered with
  a reconnect every second indefinitely, each carrying an announce and a batch
  of offers. The backoff is now cleared by a connection that lasted.
- A peer that stopped reading while holding its data channel open left the
  upload unsettled for good, so that peer read as uploading forever, was exempt
  from churn cleanup, and rejected every later upload. A send that makes no
  progress now gives up.
- The buffer handed to a player was the one segment storage kept. Players that
  transfer it to a transmuxing worker — HLS.js and Video.js's VHS both do —
  detached it, after which that peer announced the segment and uploaded
  nothing, and every peer that took the empty copy re-served it in turn: one
  viewer could empty a swarm while every stream kept playing. The core now
  copies once, where bytes leave it, and refuses a zero-length segment at every
  boundary.
- Segment storage measured occupancy by a different rule than the one that
  frees it, so the brake on prefetching engaged late on live streams; and a
  re-stored segment was counted twice, which evicted while capacity was free.
- A quality switch made before anything was stored closed the tracker
  connection and opened a new one: the outgoing stream's loader was let go
  before the incoming one held the shared socket, so on a stream with no
  separate audio the socket's last holder released it. That is a player
  settling on a rendition at startup, and each such switch cost a TLS handshake
  per tracker before the new swarm could be announced. The next loader now
  takes the socket first, and one that fails to build leaves the previous loader
  current rather than destroyed.
- Two peers that joined a swarm at the same moment — two viewers starting
  together, or settling on the same rendition after a quality switch — could
  each answer the other's offer and then refuse the answer to its own, so
  neither connection completed and the peers stayed apart until the tracker's
  next announce, minutes later. Both now keep the handshake offered by the
  peer with the lower peer id.
- A peer that answered an offer started its connection timeout when it sent
  the answer, before the tracker delivered it to the other peer. The peer that
  made the offer started only when the answer arrived. A slow tracker thus made
  the answering peer give up first, while the connection was still forming.
  The answering peer now waits 5 seconds more than `webRtcConnectionTimeoutMs`.
- The demo's peer network chart stopped the demo in a production build with
  d3 7.9.1 or later: `selection.transition is not a function`. That release
  declares the `d3` package free of side effects, so the bundler dropped
  d3-transition, whose import adds `transition()` to selections. The demo now
  imports d3-transition itself. A development server bundles nothing and
  showed no error.
- The demo's chart legend showed the HTTP rate as the total download rate.
  The total now adds the P2P rate.
- The demo's chart divided the bytes of each sample by 1 second. A hidden tab
  can run the timer once per minute, so the chart showed rates up to 60 times
  too high. The chart now divides a late sample by the measured time since
  the previous sample.
- A fragment the core failed to load ended a single-rendition HLS.js stream.
  The adapter reported the failure with status 0, which HLS.js reads as a CORS
  failure and never retries; with no other level to switch to, that is a
  fatal `NETWORK_ERROR`, and an integration that recovers by building a new
  HLS.js instance loses its peers with it. A core failure is now reported with
  the HTTP status the origin gave, or as `502` where none came (a timeout, a
  network error), so `fragLoadPolicy` decides the retry as it does without
  P2P.
- A fragment the core stopped on its own — P2P turned off for the stream
  through `applyDynamicConfig`, or the core destroyed — reached HLS.js as a
  load error, though HLS.js never asked to stop it. HLS.js's own loader now
  loads it (`HlsFragment:core-abort-to-hlsjs`). So does a fragment the core
  threw on, which reached HLS.js with status 0 and was never retried: a
  segment the live window left while the segment storage started, or a
  storage that failed to start (`HlsFragment:core-throw-to-hlsjs`). The
  Shaka adapter now hands such a segment to Shaka's own plugin
  (`ShakaSegment:core-throw-to-shaka`). Before, with a storage that failed to
  start, the segment's request never ended, and playback waited at that
  segment.
- A peer asked for a segment that had left its live window did not answer at
  all. The requester waited `p2pNotReceivingBytesTimeoutMs`, failed the
  attempt with `bytes-receiving-timeout` and counted a timeout against a
  healthy peer, which `p2pErrorRetries` of them close. The peer now sends
  `SegmentAbsent` (`SegmentAbsent:not-in-stream`). On a 4 × 6 s live window,
  where a segment leaves the window every 6 s, a production audience of
  ~4,000 peers saw 8.6 % of P2P downloads end in that timeout, from this and
  from other causes.
- A segment that arrived whole from a peer failed with
  `bytes-receiving-timeout` when `validateP2PSegment` took longer than
  `p2pNotReceivingBytesTimeoutMs`: the wait for bytes kept running while the
  validator read bytes that were all held. It now stops when validation
  starts, from a peer or on an HTTP download that went on from a peer's bytes.
- `onChunkDownloaded` reported bytes a peer dropped: the rest of a transfer
  already cancelled, or a chunk with no download to go to. P2P traffic summed
  from it read high. Only bytes taken into a download are reported now
  (`PeerChunk:dropped` counts the others).
- The HLS.js engine left its live placement — `liveSyncDuration` and
  `liveMaxLatencyDuration` — on an instance it let go, so a player that
  outlived it kept a delay derived for a window nothing managed any more. It
  is now given back with the forward buffer, while the instance still holds
  what the engine wrote; a value written from outside since is given back as
  the integrator left it.
- A download from a peer whose connection failed — `connection-lost` or
  `transport-error` — reached `onSegmentError` as `peer-closed` with no
  cause, though `onPeerError` received the fault. The `PeerError` is now the
  `cause` of that `peer-closed` error, as it already was for a peer the core
  closed on a fault.
- With `p2pErrorRetries: 0`, a peer closed whenever the engine aborted its
  download, for example at a seek, with the error "Too many timeout errors",
  though no timeout occurred. The limit was checked after every abort, and
  `0 >= 0` was true. Now only a timeout counts, and only a timeout can close
  the peer. The default of 3 was not affected.

## 4.0.0

Stream identity derivation moved from the player integrations into the core.
Integrations pass raw stream properties and the core computes the identity
values once per stream, freezing them on the `Stream` object. The default
derivation is bit-identical to 3.x — enforced by golden-vector tests — so
default-config 4.x peers keep sharing swarms with 3.x peers, and no infohash
changes unless `streamSwarmIdBuilder` is configured.

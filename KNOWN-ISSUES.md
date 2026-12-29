# Known issues

The problems known in the code on this branch, and the release test runs that
found them. A change that fixes an issue, or finds a new one, updates this file
in the same commit. A fixed issue leaves the file: [CHANGELOG.md](CHANGELOG.md)
and the commit record it.

The tests themselves are in
[specs/release-testing.md](specs/release-testing.md).

## Open

- **A request for a subtitle segment that an HLS delta update skipped counts
  as a registry miss.** The registry keeps the segments of a subtitle playlist
  only to recognise a request for one, as a set that each parse replaces, and
  without sequence numbers. A delta update therefore drops the ones it skips.
  The request loads over HTTP, as every subtitle segment does; only the
  counter and the log are wrong. Not fixed: the set would have to keep
  sequence numbers, to know which skipped segments are still in the window.
- **Prefetch can stop for one request after a gap in an HLS playlist without
  programme dates.** When a delta update skips segments that the registry does
  not hold, the registry lays the listed ones out directly after the last one
  it knows. The whole playlist that fills the gap corrects the registry's
  times, but a segment the core already holds keeps its first ones. The queue
  can then find a segment outside its time windows and stop there, until the
  player's next request. Seen in a test of the core with a gap of three
  segments, not in a player. It is rare: HLS.js does not ask for a delta
  update when its playlist is that old, and Shaka gets the whole playlist only
  when it opens the variant again. The IDs are right, so peers exchange the
  right segments. Not fixed: to count the missing segments in the layout
  changes the times of every HLS stream without dates after a gap, and to
  change the times of a held segment affects the requests that use it.
- **A live DASH `SegmentTimeline` addressed by `$Time$` whose last `S` has
  `r="-1"` lists none of that `S`.** mpd-parser repeats such an `S` up to the
  presentation's duration, which a live MPD does not give, so it lists none
  of its segments, and they load over HTTP, each a registry miss. With
  `$Number$` it repeats them up to the present, as the timing model says. Not
  fixed: the count would have to be given to mpd-parser in place of the
  `r="-1"`. Found while fixing #583
  (`test/dash-segment-cap.test.ts`).
- **mpd-parser lists a DASH early available Period as if it began at the
  availability start.** A live Period with no `@start`, after a Period with
  no `@duration`, has no start that mpd-parser can compute; its own code
  says the case is not supported, and it lists the Period from
  `availabilityStartTime`, with segments placed and numbered there. The
  Representation's list then reaches back to those segments, and its
  `declaredWindow` with it, up to the whole `timeShiftBufferDepth`. Not
  fixed: such a Period would have to be left out before mpd-parser lists it.
  A first live Period with no `@start` reads the same way (as 0) and is
  listed correctly. Found in the review of the multi-period window fix.
- **A DASH Representation whose periods each have their own `BaseURL` keeps
  only its latest period's list, with the window of its earliest.**
  mpd-parser merges a Representation's periods into one list only where the
  resolved `BaseURL` and the language are the same; otherwise it makes a list
  for each, all under the same id. The core keys a stream by that id, so the
  registry keeps one of them, and the segments of the others load over HTTP,
  each a registry miss. `declaredWindow` runs from the earliest period of the
  id, so the player is placed in a period the kept list does not hold. Not
  fixed: the window and the stream key would have to come from mpd-parser's
  merged lists (`timelineStarts`), not from the Representations it reads; a
  merge key copied from mpd-parser broke several MPD-level `BaseURL`s (CDN
  redundancy), whose lists each span every period.

- **The HLS.js engine writes its live delay over one written from outside at
  runtime.** An integrator who sets `hls.targetLatency` or
  `liveMaxLatencyDuration` while a live stream plays — not in the config —
  sees it replaced on the next playlist refresh that moves the target; rule 3
  of [specs/player-adapters.md](specs/player-adapters.md), "Settings an
  adapter writes", is met for the forward buffer only, and when the engine
  lets the player go it gives back what the instance held before its first
  write, not the outside value it wrote over. Not fixed: done right, an
  outside write to either key makes both, and the forward buffer derived from
  them, the integrator's, which needs state shared by the two updates; a
  ceiling on each key alone left the threshold below the delay and sized the
  buffer from a delay not in effect. A setting in the HLS.js config is kept,
  as the rule says.
- **A segment storage that fails on every read stops a single-rendition HLS.js
  stream, though the origin works.** Such a failure reaches the player as a
  `CoreRequestError` with no status, which the HLS.js adapter reports as
  `502`; each HLS.js retry goes to the same core, and the last one is fatal.
  The Shaka adapter reports it as a recoverable `HTTP_ERROR`: each Shaka retry
  goes to the same core too, and with Shaka's default two attempts the segment
  fails. A storage that fails to start is handled: both adapters hand those
  segments to the player's own loader. Not fixed: telling a storage fault from a peer's
  failure with HTTP off needs a failure class of its own in the public API.
  It needs a custom storage that fails at runtime, such as an IndexedDB over
  its quota.
- **A segment that a `segmentFilter` accepts again goes to the end of its
  stream's list in the core.** The core keeps a stream's segments in the
  order they were added. The registry keeps a rejected segment in its place,
  but the core takes it into its stream only when the filter accepts it, and
  then adds it after the live edge. The download queue then reaches it last,
  or, when the player requests it, holds it alone. That segment gets less
  P2P; no wrong bytes are served. Not fixed: it needs a filter whose answer
  for one segment changes, and keeping the order needs the core's list
  rebuilt. Found in review.

- **A DASH period that starts where a zero-duration period starts loses its
  segments.** The parser keys each period's duration by its start. A period
  with `duration="PT0S"` before a period at the same start gives that period
  an end equal to its start, and the clip removes all its segments. The
  player loads them itself, with a registry miss for each. Not fixed: the
  periods must be matched to their own Representations, not by start, which
  needs mpd-parser's calculation of period starts. The case needs a
  zero-duration period that has Representations. Found in review.

- **A live DASH period with no `Period@duration` can give its tail's ID to the
  next period when the next period is published late.** Until the MPD lists the
  next period, the core knows no end for the last one, and `mpd-parser` gives
  its last segment a full template duration. A 30 ms tail before a splice is
  then shared as a 4 s segment with the ID of the next period's first segment,
  and can be stored. When the next period appears, the tail is left out and
  the next period's first segment takes that ID; the core releases stored
  segments by ID, and the ID is still listed, so the stored tail can be served
  for it. It needs the packager to publish the new period after the tail is
  listed: `mpd-parser` lists a live segment only once its nominal end has
  passed, 4 s after the splice here, and players need the new period to play
  it. Not fixed because releasing a stored segment whenever its key changes
  would drop every stored segment on a CDN that signs each refresh anew,
  which the release by ID exists for. Telling the two apart by start time
  works for DASH, where a re-signed segment keeps its presentation time, but
  not for HLS, whose start times come from `PROGRAM-DATE-TIME`, which some
  packagers move by milliseconds between refreshes; a tolerance wide enough
  for that would not tell the 60.00 s tail from the 60.03 s segment after it.
  The fix to make if this is observed: the registry sees the tail's own key
  move from the shared segments to the unshared ones on the refresh that
  adds the next period, which a re-signed URL does not do, so it can report
  that ID for the core to release even though the next segment lists it.
  Found in review, not observed.
- **The subsegments of a DASH `SegmentBase` index are not clipped to their
  period.** The parser clips the segments a manifest lists to their period,
  but a `SegmentBase` stream's segments come from its `sidx` box, laid out
  from the period start, and every reference is kept. Where one file serves
  one Representation in several periods — main content split around an ad,
  with `presentationTimeOffset` and `Period@duration` — the first period's
  index describes media past that period's end. Its subsegments then overlap
  the next periods' segments and, where one Representation spans them, share
  their IDs. Not fixed because the layout is rare, as each period of a
  `SegmentBase` stream normally has files of its own, and a fix needs the
  period end carried through the index source. The duplicate-ID anomaly
  reports it. Found in review, not observed.

- **HLS content steering splits a rendition into one swarm per pathway.** A
  steered master lists each rendition once for each pathway (`PATHWAY-ID`),
  under a different URI, and the core counts a playlist once only where its URI
  repeats exactly: the 1080p of pathway A is `main0` and that of pathway B
  `main2`, two swarms. A steering server can divide the viewers between the
  pathways all the time, and each swarm then takes its own copies from the CDN:
  with two pathways, about twice as many. The P2P share falls little in large
  swarms and much in small ones: in the ideal case, where a swarm takes one
  copy of each segment, from 94 % to 88 % with 16 viewers of a rendition, and
  from 50 % to none with two. Redundant variants for failover split the same
  way, but only after a failover. Playback is not affected. Not fixed because
  counting the index within each pathway is right only if every pathway lists
  the same renditions in the same order, which is not checked; where it does
  not hold, that count would give wrong bytes. An integrator can join the
  pathways with a `streamIdBuilder` that names each rendition by its properties
  (see the overlap after a switch below). Older than the stream ID change:
  pathway clones (`PATHWAY-CLONES` in the steering manifest) give media
  playlist URLs the master never named, so their streams are anonymous and get
  no P2P beside other streams, except where a clone changes only the query,
  which still matches the parent's URL. A design for both is in
  [specs/proposals/hls-pathway-identity.md](specs/proposals/hls-pathway-identity.md).
- **One rendition under two playlist URLs and one stream ID: a failover has
  an untested 30 s overlap.** A `streamIdBuilder` may give one ID to one
  rendition listed twice, for two CDNs; one master under a configured
  `swarmId` fetched from two CDNs gives both copies `main0` without a builder.
  The core keys its P2P loaders by playlist URL, so a player that fails over
  from one copy to the other in one core holds a loader for each, and keeps
  the old one for `p2pInactiveLoaderDestroyTimeoutMs` (30 s) when segments of
  it are stored. The two loaders announce one infohash with one peer ID on one
  tracker socket, and each tracker client then processes the other's offers
  and answers: a client ignores only messages of another infohash. The likely
  effect is extra offers and refused answers until the old loader closes, not
  a playback error. Not observed; found by reading the code
  (`p2p/loaders-container.ts`, `webtorrent-client/index.ts`). Not fixed
  because a failover between copies is rare, and HLS.js and Shaka play the
  first copy until it fails. A test needs a master with redundant variants and
  a forced failure of the first copy.

- **Peers sometimes lose their connection** in a test, and with no retry by
  design a short test then ends without a peer. A rerun of release test 7
  with the tracker log made 40 joins, each with a peer within 15 s, and no
  handshake failed. For about 1.5 minutes ICE gathering did not complete,
  probably because the STUN servers did not answer, so each offer and answer
  waited the full 5 s gathering timeout. Every test ran on one machine; Part 2,
  on real networks, judges this.
- **A new swarm's offers wait the full 5 s ICE gathering timeout on a Linux
  host with IPv6 enabled on a network that gives it no IPv6.** Such a host
  keeps a link-local IPv6 address and has no IPv6 route; glibc counts the
  link-local address, so `getaddrinfo` returns IPv6 addresses even with
  `AI_ADDRCONFIG`. `stun.l.google.com`, the first of the default
  `rtcConfig.iceServers`, has one. Chrome gets the server-reflexive candidate
  from its IPv4 address in about 20 ms, but never completes gathering,
  waiting on the IPv6 one. Each offer then goes out 5.04 s after the
  "started" announce, so two tabs that join a rendition together hold a peer
  5.0–6.0 s after their players switch (release test 6, HLS.js, dash.js and
  Video.js 8, 19 October). An answer does not wait. Only time is lost, on
  every swarm join; WebTorrent's own client waits the same way. With IPv6
  disabled on the same host's interface, `getaddrinfo` returned only the IPv4
  address, gathering completed in 123–160 ms, offers went out 159–166 ms after
  the announce, and the tabs held a peer at once; a Mac on the same network
  had no delay. A user fixes it by giving the host working IPv6 or disabling
  IPv6 on its interface. Ending the wait in the client once the servers'
  candidates are in is proposed, with the measurement that decides it, in
  [specs/proposals/ice-gathering-early-end.md](specs/proposals/ice-gathering-early-end.md).
- **The yield to an urgent request works for each stream type.** Video and
  audio have separate loaders. An urgent video request stops the other HTTP
  downloads of the video loader only, and the audio loader's prefetch goes
  on; the same holds the other way round. The cost is small: an audio segment
  is about 33 KB, a video segment 0.3–7 MB. The fetch priorities cover the
  case that matters, an urgent audio request beside video prefetch: on HTTP/2
  and HTTP/3 the browser gives the urgent request the bandwidth first, and on
  any protocol it leaves the browser's queue for the host first. A yield
  across both loaders would need the urgent state in `Core`.
- **dash.js asks for one segment the clock-based list does not hold yet** at
  `play()` on livesim2, video and audio of the same number, in 3 of 6 tab
  runs, with the real clock too; none in the rerun. The request goes to the
  player's own HTTP, and playback is not affected, but release test 11 allows
  no registry miss.
- **Dropped frames**, up to 27 %, in one of two dash.js tabs on bbb, with high
  renditions decoding in both; 0 % in another run.
- **In a 60-minute run both tabs stalled twice at the same moments**, with a
  missing segment in both buffers. Most likely the origin; not proven.

- **A compressed cross-origin segment fails over HTTP.** With
  `Content-Encoding` (`gzip`, `br`), `Content-Length` is the compressed length,
  and the body `fetch` gives is the decoded one. The HTTP loader does not take
  such a `Content-Length` as the segment's size, but it can tell only where the
  page sees `Content-Encoding`: same origin, or a server that lists it in
  `Access-Control-Expose-Headers`. A cross-origin server that does not expose
  it gets the compressed length taken as the size, so each download fails at
  its end as a truncation (`http-bytes-mismatch`) and spends an HTTP attempt;
  this was so in 4.x too. Media segments are seldom compressed, since the media
  in them already is. Not trusting `Content-Length` on a `200` at all would fix
  it, and leave a body cut short to the browser's own errors.

## Watch: seen once, not reproduced

- **Shaka on bbb at rate 2 stopped for about 2 minutes**: one segment was
  asked for again and again, and its HTTP download never completed, until a
  seek. Not reproduced in two fresh runs, nor in five more runs made to
  investigate it. Those runs explain the shape of the stall: Chrome plays
  audio for 2–3 s after the video runs out, so the playhead passes the end of
  the buffer, and the stall is a wait for the next video segment over HTTP.
  Two causes of a slow segment were seen. The origin (HTTP/1.1, 4K segments of
  7.2 MB) slowed to about 8 Mbit/s for 20 s, and a 720p segment took 14.8 s.
  With HTTP limited to 3 Mbit/s, Shaka moved up from 576p to 720p at rate 2
  with an empty buffer, because the core reports a bandwidth that includes P2P
  downloads while an urgent request goes over HTTP (see "Decided" below). Why
  the request repeated about every 8 s is not confirmed; a rendition change at
  Shaka's 8 s switch interval, which stops the download, is the likely cause.
- **One frame stayed at 24 s for most of a Shaka run on bbb**, without a
  pause, after the change that keeps the bytes of stopped downloads; its logs
  were lost. Eight more runs with a stall detector, which saves the logs and
  the state of every request, did not reproduce it.
- **Two tabs that join a swarm at the same moment waited about 110 s** for each
  other, after 20 fast player changes. Six later runs, three with the same
  sequence and one swarm id, connected within 2.2 s each time. The wait
  matches one failed first handshake and the 120 s default announce interval.
  That run had no tracker log; release test 9 now records it.
- **On dash.js with a clock-based MPD, one peer sometimes fetched every new
  segment from the origin**, twice with older code. Two dash.js tabs on
  livesim2 `testpic_2s` for 10 minutes, one tab hidden all the time, split the
  HTTP work evenly (294 and 284 segments) and made no backup fetch. It may
  need conditions that test did not have: more than two peers, clocks that
  differ between machines, or a network that delays one peer's MPD refreshes.
- **A playhead just before the first buffered range counts as no buffer.**
  `getBufferAhead` takes only the range that contains the playhead. At the
  start of the MPEG-TS mux VOD in HLS.js, the first range began 13 ms after
  the playhead, so while the player was paused before it started, the core
  counted 0 s where 10 s was buffered; HLS.js moves the playhead into the
  range at `play()`. In 40 s of sampling every 50 ms, only 2 of 777 samples
  had the playhead outside every range, both at startup, and no tab (HLS.js
  VOD and live, Shaka on bbb) had more than one range. The first one or two
  requests are then urgent, which they mostly are anyway; the result changes
  only when one segment is longer than the urgency threshold. If a player
  shows small gaps between ranges during playback, the fix is to accept a
  playhead up to 0.1 s before a range and to join ranges 0.1 s or less
  apart: HLS.js jumps such gaps (`maxBufferHole`), and Shaka and dash.js
  jump larger ones.

## Explained: not a defect in P2P Media Loader

- **dash.js can fail to start the Netflix `SegmentBase` VOD.** The MPD gives
  two video renditions an `indexRange` that starts one byte before their
  `sidx` box. dash.js then searches for the box, reads a wrong box size, and
  asks for bytes about 1.9 GB and 3.7 GB into the files. The origin answers
  `200` with the whole files, 14 MB and 20 MB, and dash.js starts only when
  both arrive within its 20 s request timeout. Plain dash.js does the same;
  the failures came when the origin was slow. See
  [specs/verification.md](specs/verification.md).
- **Raw HLS.js seeks on the mux VOD take 2–14 s, where Video.js 8 takes under
  1 s.** A seek outside the buffer costs the download of one 10 s segment at
  the player's rendition. HLS.js, with or without the engine, chose 720p or
  1080p and took a median of 3.1–3.4 s for each seek. Video.js 8 limits its
  rendition to the player's size (184p on a 320-pixel element) and took 0.7 s;
  without that limit it chose 288p–720p and took 1.4–1.8 s. Release test 4
  compares a player only with the same player without P2P.
- **Video.js 10 at rate 2 on the 1080p mux VOD.** At 1080p and rate 2, Chrome
  drops about 30 % of the frames with P2P, without WebRTC and beside a second
  peer alike, and HLS.js lowers the quality to 184p step by step: the decoder,
  not P2P.

- **Plain HLS.js stops for good after three failed playlist requests in a
  row.** HLS.js 1.7.3 retries a failed level playlist twice and raises a fatal
  `levelLoadError` on the third; the player then stalls at `readyState` 2,
  with the engine and without it alike, and the demo does not restart loading
  after a fatal error. Release test 10 fails one manifest request, as its
  spec says.
- **Shaka stalls on the Netflix `SegmentBase` VOD in a background tab.** The
  hidden tab stops at `readyState` 2 with 6–12 s buffered while the front tab
  plays, with P2P and without it, in 4 of 4 runs.
- **`@videojs/dash-video` throws on a fast change of player.** Switching away
  from Video.js 10 with dash.js within a second or two raises an uncaught
  `TypeError: Cannot read properties of null (reading 'id')` from a listener
  on the video element, with P2P disabled too. No ledger record stays open.
- **Shaka 5 on Chromium 49 fails at start on the mux MPEG-TS VOD** with a
  decode error (Shaka error 3016, then 3015 on each later append), in
  `shaka-iife.html`. The same Shaka page without P2P Media Loader fails the
  same way when Shaka's ABR switches rendition at start (480p to 288p); with
  the rendition pinned to 1080p it plays. With the engine the error comes on
  most loads, because the core's bandwidth makes Shaka switch at start.
  Chromium 49 plays MPEG-TS only through Shaka's conversion to MP4, which
  Shaka's team does not test on so old a browser.

## Decided: kept by design

- **A peer announces at most 255 ID groups of a stream.** The peer protocol
  gives the number of groups in one byte. A peer that stored more announces
  the 255 nearest the position: about 1.8 h of a DASH Representation, or
  65,280 HLS segments. Its other stored segments are not offered, for
  example to a viewer who seeks far from it. A protocol that announces them
  all needs a new `PEER_PROTOCOL_VERSION`: #589. See
  [specs/segment-identity.md](specs/segment-identity.md).

- **A live DASH template is listed only for its newest 10,000 segments.**
  A `SegmentTemplate@duration` live MPD with no `timeShiftBufferDepth` would
  make mpd-parser list every segment since the period start on each parse,
  and one with a depth longer than 10,000 segments every segment of that
  depth. A live MPD of this kind is parsed again for each new segment. A viewer who seeks further back than about 5.5 hours of 2 s
  segments loads them over HTTP, each a registry miss. The window reported
  for placement is still the MPD's. See
  [specs/manifest-registry.md](specs/manifest-registry.md), "Segments core
  does not register".

- **The Shaka adapter overwrites a delay or a buffering goal the integrator
  writes while the engine is bound.** It compares each live window with what
  it wrote last, not with what the player holds, because Shaka's
  `getConfiguration()` clones the whole configuration. A
  `player.configure("streaming.bufferingGoal", …)` or a
  `manifest.defaultPresentationDelay` set after `bindShakaPlayer` is written
  over at the next window change, and the values taken at bind are given
  back on release and at each new source, over the integrator's later ones.
  The other adapters treat such a write as a ceiling and leave it on release
  (specs/player-adapters.md, "Settings an adapter writes", rules 3 and 4).
  Kept: it needs an integrator who changes these while the engine is bound,
  and costs only that value; playback goes on. The fix, if one is reported:
  read the two paths before each write and on release. An integrator sets
  them before binding.
- **The Video.js 8 adapter caps a page-wide `GOAL_BUFFER_LENGTH` an
  integrator raised.** Its ceiling over VHS's goal is the smaller of VHS's
  own goal and the live window's buffer, and VHS grows its goal past
  `GOAL_BUFFER_LENGTH` on its own, so the adapter cannot tell an
  integrator's raised value from VHS's growth. The other adapters leave an
  integrator's buffer setting alone (rule 1 of "Settings an adapter
  writes"). Kept: the cap is a segment short of the live delay, more than
  the urgency threshold needs, and it applies to live streams only.

- **An HLS stream ID is its index in the master, so two viewers who get
  different masters from one URL share swarms of different renditions.** An
  origin that filters renditions by device — HEVC 2160p only for Safari, say
  — gives Safari's HEVC 2160p and Chrome's AVC 1080p the same `main0`, and
  their peers exchange segments of the wrong rendition: a decode error, not
  "no P2P". The same holds for an A/B test of the ladder and a variant added
  during a live stream. The index is kept because an origin may rewrite a
  master's attributes per request (Akamai's `BANDWIDTH` and `FRAME-RATE`),
  and because a server predicts every infohash from the index alone. One
  master URL, query aside, must give every viewer the same streams. Where it
  does not — an A/B test, a query parameter that selects the streams, device
  filtering — the integrator configures a different `swarmId` for each set of
  streams. A live master that adds or removes a variant needs a
  `streamIdBuilder`, since its URL and its viewers stay the same. Without one
  it also misleads a single viewer whose core processes the master again: a
  variant inserted before the others takes the stream ID of the variant that
  had its index, and with it that variant's segment store, so the player gets
  the old variant's stored segments for the new one. Only an integration that
  calls `processManifest` with a re-fetched master gets there; HLS.js and
  Shaka read an HLS master once, and a new DASH Representation has a new
  `@id`. See
  [specs/segment-identity.md](specs/segment-identity.md), "HLS: the stream's
  place in the master".

- **A player's request ends with its first HTTP failure, a core timeout
  included.** The core makes one HTTP attempt for each request of the player
  and leaves the retries to the player, so that each request costs the origin
  one request, as without P2P ([specs/playback-contract.md](specs/playback-contract.md),
  "Urgency"). A timeout of the core's own — no first byte within
  `httpFirstByteTimeoutMs`, or a body that stalls for
  `httpNotReceivingBytesTimeoutMs` — ends the request too, reported to HLS.js
  as `502`; HLS.js alone waits up to 120 s for a stalled body. Video.js 8
  (VHS) may exclude a rendition after one such failure, where 4.x failed the
  request only after `httpErrorRetries` attempts, and Shaka, whose default
  `retryParameters` make two attempts, fails a segment on an origin that
  fails for about 2 s, which the core's retries used to last out. The same
  holds for a refusal of the range the core sends when it goes on from bytes
  it holds — a `406`, a `416`, a `403`: the request ends, the bytes are
  dropped, and the player's retry, from byte 0, succeeds; the core used to
  retry at once. It needs an origin that refuses ranges, or a segment whose
  size changed.
- **No retry after a failed WebRTC handshake**, and no reconnect of a dropped
  peer. Two peers then stay apart until the tracker's next announce, up to
  120–180 s. Most failures on the Internet are pairs of networks that cannot
  connect, which a retry does not fix, and in a larger swarm other peers'
  offers arrive every 12–36 s.
- **The core reports P2P and HTTP bandwidth together to the player.** With
  fast P2P, the player can choose a rendition that HTTP alone cannot deliver;
  if its urgent request then goes over a slow HTTP link, playback waits for
  that segment (6.5 s with HTTP limited to 3 Mbit/s).
  dash.js mostly ignored this bandwidth before 5.1.1. In one-minute runs with
  HTTP limited to 3 Mbit/s and a fast peer, using it made dash.js try higher
  renditions and switch more often, and its buffer fell to 0.8–1.1 s, against
  1.7–2.1 s before. Playback did not stop in any run. After a page reload on
  the same link, with the fast peer still there, it can stop: the first
  segment comes from the peer at once, dash.js then asks for 2160p, and that
  segment goes over HTTP. Playback stopped for about 12 s in three of four
  reloads, two of them without the 5.1.1 change.
- **A stale tracker count can make a joining peer send one offer too few.**
  This occurs when the player goes from rendition A to B and back to A
  within one tracker round trip, with nothing of A stored, so that a new
  client for A starts on the socket where the old one sent `stopped`.
  bittorrent-tracker (tracker.webtorrent.dev) answers that `stopped` with a
  count that leaves this peer out, and the new client takes it for the
  reply to its own `started`. That count is one too small. With one other
  peer, it shows this peer alone, and a later count corrects it. With two to
  `webRtcOffersCount` other peers, one of them gets no offer through that
  tracker. With more, the cap hides the error. With the default trackers,
  the other two count correctly and offer to all peers; with one
  bittorrent-tracker only, that peer can wait up to 120 s. In the same race,
  a refusal of the old client's announce could stop the new client's first
  offers; bittorrent-tracker refuses only by swarm, so it refuses both. The
  fixes cost more than this rare case: more offers after the correct count
  reach a random peer, not the missed one; ignoring the reply after a
  `stopped` loses the real reply on trackers that do not answer `stopped`;
  and sizing from the full count wastes one connection at every join.
- **A tracker that refuses a swarm still gets full offers in each periodic
  announce.** After a refusal (`failure reason` with this swarm's
  `info_hash`, for example from a bittorrent-tracker `filter`), the client
  sends no offers after "started", but each periodic announce still gathers
  `webRtcOffersCount` offers, which the tracker refuses again. That is 5
  connections for the 50 s offer timeout at each interval, as before the
  offers were sized to the swarm. It occurs only with a tracker that refuses
  the swarm, which is a deployment's own setup, and the default trackers
  accept every swarm.

## Release test runs

- **Short run for 5.1.1, 29 December 2026**, on `85163dc`, in Chrome, for a
  patch with two code changes: test 1, the smoke run of the stream matrix, the
  dash.js throughput samples, and test 15 with 5.1.0 on HLS and live DASH, all
  passed. Two tabs in one swarm, one with HLS delta updates and one with whole
  playlists, gave every segment the right ID and shared both ways, on HLS.js,
  Shaka and Video.js 10. Not run: the other tests, and Safari.
- **Fourth run of Part 1, 12–15 October 2026, partial.** Tests 1–6, 9, 12, 14,
  16, 17 and 19 passed on `35d766f` and `96f3f78`, and 13 up to the Clappr DASH
  wrapper; test 18's findings were fixed in `2d85c26`. On `8f93cc0`, in one
  hour: test 1, a smoke run of the stream matrix, test 10 and test 7 passed;
  on `06367ea`, test 8 and the page without WebRTC. Not run: 11, 15 (the
  last release is not wire-compatible), and Safari. Its findings are the
  items above; the startup requests it found judged by a stale buffer were
  fixed by `67ba5c2`. The scripts it ran are in
  [demo/release-tests/](demo/release-tests/).
- **Third run of Part 1, 10–12 October 2026, complete**, for the
  request-based urgency. Every test passed in Chrome; the stream matrix,
  pause, seeks, playback rate, the special streams and every player wrapper
  passed in Safari too. It stopped once, at test 11, for segments of
  multi-period live DASH streams that shared one identity, and went on after
  the fix. Its other findings are the items above.
- **Second run of Part 1, 9 October 2026**, for the shared playhead and the
  seek count. Each of its findings stopped playback for good, and each is
  fixed; the shared playhead it tested has since been replaced.
- **First run of Part 1**, before the Video.js placement, the HTTP timeouts and
  the bandwidth estimate per download, in two to five tabs per test. No step
  left a resource open, and no anomaly was recorded.
- **Part 2**, the tests a person runs on other devices and networks, is still
  to do.

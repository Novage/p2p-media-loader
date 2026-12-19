# Playback contract

Core needs two things from the player: **where it is** in the stream, and **how
urgently** it needs the segment it asked for. Both come from what the player
does and says, never from an estimate. The player's last request gives the
position. The buffer that the player reports gives the urgency. Core never
estimates a playhead, and never compares a manifest time to a player time.

## The problem

Segment times come from the manifest. The playhead comes from the player. These
are different timebases, separated by an offset that core cannot derive:

- **HLS** — the player anchors its timeline on PTS after transmuxing; the media
  need not begin at zero.
- **DASH** — `presentationTimeOffset`, period start and `availabilityStartTime`
  all shift it.
- **Live** — the anchor depends on where in the sliding window the player
  started.

The offset also drifts, and changes at discontinuities. Measuring it is possible
but fragile, and every consumer of the measurement inherits its error.

A playhead estimated on the manifest timeline, from the requests and the
reported buffer, avoids the offset but has errors of its own. It is wrong after
a seek until the player requests again, and wrong after a seek next to a
buffered island for as long as the island lasts. Each fix needs more state:
seek detection, re-request detection, delivery tracking. So core keeps no
playhead at all.

## The contract

```ts
type PlaybackState = {
  /**
   * Seconds of contiguous media buffered ahead of the playhead.
   * Zero when the playhead sits in a gap.
   */
  readonly bufferAhead: number;

  /** Effective playback rate; 0 while paused. */
  readonly rate: number;
};
```

**There is no position field, and that is the point.** `bufferAhead` is a
_duration_, so it is invariant under the offset. Core uses it for one decision
only: whether a request the player has made is urgent. No calibration step
exists because no absolute comparison is ever made.

**Every integration reports.** A browser adapter reports from the media
element, through `trackMediaElementPlayback`. A native integration reports from
its player ([native-apps.md](native-apps.md)). Before the
first report, core takes `bufferAhead` as 0 and `rate` as 1: the player has
nothing buffered yet, so its first requests are urgent. A stream that starts
later than the others — the audio of a presentation, say — starts from the
last report, aged since it was made. An integration that
never reports still plays by the same rule. Every request that the store cannot
serve is urgent and goes over HTTP, so such a player gets from peers only what
prefetch puts in the store first.

The contract is also the intersection of what every target player can answer,
which is why it is expressed this way rather than in any player's own terms.
See [player-adapters.md](player-adapters.md).

### The age of a report

A report describes one instant. Between two reports the player consumes media
at its rate, so core uses:

```
bufferAhead now = max(0, reported bufferAhead − seconds since the report × rate)
```

A browser adapter reports on media events, several times a second while
playing, so this changes almost nothing there. It matters when reports stop: a
player that went away without a word, or a shim that posts on an interval.
Without it, a frozen report of a full buffer would keep a request waiting for
a buffer that is long gone. A paused report (`rate` 0) does not age: a paused
player consumes nothing. The next report replaces it.

The age of a report does not cover what the player added since. While it fills
its buffer, a player asks for the next segment right after it appends one, and
no media element event reports an append; a paused player sends no
`timeupdate` at all. So each browser adapter also reports just before it hands
a segment request to the core (`MediaElementPlaybackTracker.report`). Without
that, the core would judge each request of the fill with about one segment too
little, and call urgent a request that is not.

### One buffer for all streams

`bufferAhead` is one number, and a presentation with separate audio has two
buffers. What every player reports is the shorter of them, the lagging
stream's: the time until playback runs out of data, which is set by whichever
stream runs out first.

- **Browsers.** The media element's `buffered` is, by the Media Source
  Extensions specification, the intersection of the active SourceBuffers. With
  HLS.js, dash.js and Shaka on DASH and on HLS with separate audio, the end of
  the element's range was `min(audio end, video end)` in every sample, in both
  directions. The one exception the specification makes is after
  `endOfStream()`, at the end of a VOD stream, where each buffer's last range
  counts to the highest end. Nothing is left to fetch then.
- **ExoPlayer.** Its buffered position is the minimum over the audio and video
  loaders, leaving out a track that has loaded to its end
  (`CompositeSequenceableLoader.getBufferedPositionUs`).
- **AVPlayer.** `loadedTimeRanges` is not documented per track. Measured in
  Safari, whose native HLS is AVFoundation, it never went past the lagging
  stream while audio ran up to 13 s ahead.

Core judges the requests of every stream by this one buffer. For the stream
that runs ahead, its own buffer is longer by its lead, so its request can be
urgent when it need not be. The error is always toward urgent: the cost is an
HTTP download that P2P could have made, and only while the buffer is low — at
the start, after a seek, in a stall — where HTTP is the right choice anyway.

Core does not correct for the lead. A correction compares the streams'
positions, and after a seek one stream's position is old until that stream
requests at the new place. Measured, the second stream's first request came
19 ms after the first on dash.js, and about a second after it for HLS.js audio.
Taken as the lowest position, an old one makes the other stream's seek request
look far from the playhead and not urgent, and the player waits for it.
Preventing that needs seek detection, which is what this design removes.

## The position

Each stream's position is the segment its player requested last, on the
manifest timeline. The player requests a segment because its buffer ends
there, so in steady playback the position is where the player's buffer ends:
ahead of the playhead by `bufferAhead`.

The position is a fact, not an estimate. Every request moves it, whatever kind
of request it is:

- **A request that continues the stream** moves it forward by a segment.
- **A request after a seek** moves it to the new place.
- **A request for media the player holds** moves it back. dash.js replaces
  segments that it buffered at a lower quality this way. The queue then
  continues from there, at the quality the player asks for now.

Core does not tell these apart, and needs no seek count, no delivery state and
no re-anchoring to do so.

Each stream keeps its own position. The streams are not compared (see "One
buffer for all streams").

## Urgency

A player request is **urgent** when the store cannot serve it and

```
bufferAhead now < urgentBufferThreshold × rate
```

`rate` here is the last non-zero rate the player reported, and 1 before any.
A paused player with an empty buffer still has a request that is urgent: a
paused player that asks for media wants its first frame.

- **An urgent request** is fetched over HTTP at once, and has the link to
  itself: every other HTTP download of its stream stops, and the HTTP prefetch
  starts nothing until the request is delivered. An owner's prefetch keeps
  its HTTP slots busy, and an HTTP download from a CDN can fill a viewer's
  link, so beside it the player's request downloads slower than it would
  without P2P. A download that will finish within 0.25 s at its speed so far
  is not stopped: stopped, its segment would be missing from the store when
  the player asks for it next, and that request would be urgent in turn. It
  delays the urgent request by about that much, within the core's own cost
  that release test 4 allows. A download stopped this way keeps its bytes while its segment
  is still in the queue: the next download of the segment, over HTTP or from
  a peer, goes on from them, so the stop is a pause and costs no origin
  traffic. A download that failed with bytes in hand — a peer that sent some
  and stalled — is kept in the same way. At most as many such downloads,
  paused or failed, are kept as there are download slots, nearest first; a
  failed one let go keeps its request and its failures, without the bytes. The player's requests are fetched at high
  fetch priority and prefetch at low, so the browser serves them first where
  it can: with the bandwidth on HTTP/2 and HTTP/3, also against the other
  stream's loader, and from its queue of requests for the host on any
  protocol. A browser without fetch priorities ignores them. P2P downloads go on: they are what P2P is for, and a peer's
  upload rarely fills a viewer's link. A P2P download of the request that is
  under way moves to HTTP. Where HTTP is not allowed — during `httpDownloadInitialTimeoutMs` — it is
  taken from a peer that has it, and takes a P2P slot from prefetch the same
  way.

  With `validateP2PSegment` set, a download belongs to the peer whose bytes it
  holds, whichever source finishes it. Unless `validateHTTPSegment` is set (see
  below), HTTP is trusted: a download of HTTP bytes only belongs to no peer and
  is not validated, and a peer that goes on from HTTP bytes takes on the
  download, and HTTP that goes on from a peer's bytes keeps them, and validates
  the whole segment as that peer's. A download that already
  holds every byte completes with no request, as the source that sent them,
  whichever source was chosen next: as HTTP's for HTTP bytes only, validated
  only with `validateHTTPSegment`; as the owning peer's, validated, for a peer's. An urgent request
  that completes this way is left to finish: it uses no link, and moving it
  would only start the validation again. If the segment fails, or HTTP gives another
  size than the peer did, the bytes are cleared and the connection to that peer
  is closed; the origin did not fail, so the attempt does not count against
  `httpErrorRetries` and does not end a player's request, and the request goes
  back to HTTP at once, with no P2P attempt. A peer does not go on
  from another peer's bytes: it starts again from byte 0, since it would take
  the blame for them. Without either validator, every download goes on from
  the bytes held, whoever sent them.

  An HTTP source is trusted unless `validateHTTPSegment` is set: the origin is
  what the player plays without P2P, a failed check cannot ban it, and a retry
  from it rarely helps. A deployment whose HTTP sources are run by others —
  mirrors or webseeds that `httpRequestSetup` sends requests to — sets it.
  Then a download of HTTP bytes only is validated before it completes, also
  one that completes from bytes already held. A failure clears the bytes and
  fails the attempt with `http-segment-validation-failed`, an HTTP failure
  that counts against `httpErrorRetries`; the next attempt starts again from
  byte 0, where `httpRequestSetup` can choose another source. And no source
  goes on from another source's bytes, or is judged by a size the other
  source gave: HTTP starts again from byte 0 on a peer's bytes, and a peer
  forgets HTTP's bytes and size, so a failed check names one kind of source.
  HTTP still goes on from its own bytes after a response that broke off, with
  a `Range` past the segment's start; an integration whose `httpRequestSetup`
  sends such a request to another server cannot tell from a failed check
  which of the two servers sent the wrong bytes, so it keeps the server for
  that request.

  The request also records who gave its total size: the byte range, HTTP or a
  peer. With or without `validateP2PSegment`, HTTP is the truth unless
  `validateHTTPSegment` is set (see above): if HTTP gives another
  size than a peer did (`Content-Length`, `Content-Range`, a `416`, or a longer
  body), that peer is closed, the bytes are cleared, and the attempt fails as
  `p2p-segment-size-mismatch`, which is no origin failure either.
  On a `200` the bytes are gone already and the body is the whole segment, so
  the download goes on: it drops a size a peer gave and judges no peer, since
  a peer is judged only on bytes it sent. Its `Content-Length` is the size,
  unless the answer has a `Content-Encoding`, where it is the compressed
  length.
  A `206` that agrees with the size makes it HTTP's: from then on, a peer that
  gives another size is the one at fault. For a segment without a byte range,
  the total in `Content-Range` is compared too. A size from HTTP or the byte
  range that HTTP then contradicts is HTTP's own failure. A peer whose size contradicts HTTP's or the byte range's is closed; bytes held that it did not send are kept. A
  peer whose size differs from another peer's is not: nothing tells which one is
  right, so the transfer is stopped, the bytes and the size are cleared, and the
  attempt fails as `p2p-segment-size-conflict`; the next one starts at byte 0.

- **A player's request gets one HTTP attempt.** The attempt it joins counts:
  an owner's prefetch, a backup's fetch or a paused download that was under
  way when the player asked. When that attempt fails at the origin, the
  request goes once to a peer that has all of the segment, whatever its
  urgency, and then ends with a `CoreRequestError` whose cause is the HTTP
  failure and whose `httpStatus` is the response's status, absent for a
  timeout or a network error, for an answer to a range the core asked for to
  go on from bytes it held, and for a download that prefetch started
  before the player asked: a live segment fetched as soon as the playlist
  lists it can meet a 404 at a CDN edge that the player's own, later request
  would not, and a player does not retry a 404. The player retries by its own policy, as it
  would its own load: each of its requests costs the origin one request, as
  without P2P. An adapter that reports the status lets the player apply its
  status rules too — the HLS.js adapter does, so a 404 that HLS.js does not
  retry is not retried, and the Shaka adapter does, for the applications
  that read it ([player-adapters.md](player-adapters.md)). Were the core to
  retry as well, each of the player's retries, which starts with no failed
  attempts, would get every core
  attempt again: up to 21 origin requests for one fragment with HLS.js's
  defaults, where HLS.js alone makes 7. Without the P2P attempt, an origin
  that fails holds the player through its retries while a peer has the
  segment. If every peer that has the segment is downloading something else,
  the one whose download is furthest ahead stops it. A peer that is still
  downloading the segment is not asked. If the peer fails too, the player
  waits at most `p2pNotReceivingBytesTimeoutMs` longer than without P2P; a
  peer that fails it at once, because its channel is closing, ends the
  request at once, and so does no peer having the segment. The player's next
  request for the segment starts with no failed attempts, and has its own
  HTTP and P2P attempts. The P2P attempt is marked as such: a P2P download
  that prefetch started, even after a failed HTTP prefetch of the segment, is
  not it, and moves to HTTP as above. A player that aborts and asks again
  while the attempt runs keeps it. A failure on a peer's bytes or size is not
  the origin's and does not end the request. After the request ends, P2P
  prefetch may take the segment from a peer, and HTTP prefetch may retry it
  after its wait, for the player's next request.

- **Prefetch's HTTP retries wait.** After an HTTP failure, the owner's next
  HTTP attempt of the segment waits 1 s, then twice as long after each
  further failure, up to 30 s: 1 s and 2 s with the default of three
  attempts. The limit keeps the wait below the 60 s after which a request's
  failed attempts are cleared, so that `httpErrorRetries` is reached. An
  origin that just failed is often still failing: attempts spread out reach
  it after a short outage, where attempts made at once would spend
  `httpErrorRetries` in a moment. A peer that gets the segment during the
  wait sends it, and no HTTP attempt follows. A failure on a peer's bytes or
  size starts no wait, since the origin was not at fault. The wait needs no
  timer of its own: a queue pass, or the prefetch timer every one to two
  seconds, starts the attempt once the wait is over. A backup makes no retry:
  it fetches only the segment its player asked for, so its attempt is that
  request's one attempt. A player's request starts with no failed attempts,
  whatever the prefetch left, so a wait that a failed prefetch started does
  not hold it.
- **A request that is not urgent** is fetched from a peer that has the
  segment. If no peer has it, the election decides who fetches it over HTTP
  ([prefetch.md](prefetch.md)). Otherwise it waits.
- **With no peer connected**, a request is fetched over HTTP at once. Nobody
  can give the segment, and no election runs.

Core judges a waiting request again on every report and on the prefetch timer
([prefetch.md](prefetch.md), "Backups"). The buffer drains while the request
waits, so a request that waits too long becomes urgent and goes over HTTP. A
player's request therefore never waits longer than its buffer allows.

**Nothing else is urgent.** A segment that the player has not requested is
never fetched as urgent, wherever it is. A segment is needed now only when the
player asks for it with a low buffer. Any other guess of "needed now" rests on
a playhead that core does not know, and after a seek it would put the urgent
region where the player was, not where it is.

**A player with P2P is never slower than without it, on the same player
parameters.** Without P2P, the player fetches each request over HTTP as soon as
it makes it; how many requests it makes, and when, its own parameters decide.
An urgent request does the same: it waits for no slot, no peer and no window.
It does not share the link with the core's own HTTP prefetch either. A request
that is not urgent may wait for P2P, but only while the buffer is above the
threshold, so playback does not suffer from the wait. Core does not
try to be faster than the player alone, for example by fetching over HTTP, for
itself, segments its player has not asked for: that spends the HTTP bytes P2P
exists to save. Such a segment comes over HTTP only through the election, once
for the whole swarm ([prefetch.md](prefetch.md)). The one delay is the integrator's own choice: `httpDownloadInitialTimeoutMs`
holds HTTP back at the start of a stream. Nor does a player's request cost
the origin more than without P2P: each gets one HTTP attempt, and its retries
are the player's own. Prefetch is the swarm's, not the player's: the owner of
a segment fetches it, and retries it, once for every peer.

**A request inside the buffer.** For a request that continues the stream, the
requested segment is at the end of the buffer, so `bufferAhead` is the time
until the player needs it. A request for media the player holds — a quality
replacement — is played sooner than the buffer runs out. Its urgency is judged
by the whole buffer all the same. If P2P does not deliver it in time, the
player keeps the copy it holds: the cost is quality for that segment, never a
stall.

## The time windows

Two windows ahead of each stream's position decide what a queue pass prefetches
for that stream:

```
distance(segment) = segment.startTime − position     // both on the manifest timeline
inside(window)    = distance ≤ window × rate
```

- **HTTP.** A segment inside it may be prefetched over HTTP, by the peer the
  election chooses ([prefetch.md](prefetch.md)).
- **P2P.** A segment inside it is taken over P2P from any peer that has it.

They are `httpDownloadTimeWindow` and `p2pDownloadTimeWindow`: by default 30
seconds and 6000 seconds past the position, so the P2P window reaches most of
a VOD and the HTTP window a few segments ([prefetch.md](prefetch.md)); on live
the playlist bounds them. The
queue starts at the requested segment, so a window never reaches behind the
position. When the store runs short of space, the windows shrink: at 10 % free
the P2P window falls to the HTTP window, and at 5 % free both are 0. A window
of 0 still holds the requested segment, where the queue starts, so the
player's own request is still fetched.

The windows scale with the playback rate: at twice normal speed they cover
twice the media. A paused player keeps the last non-zero rate, so prefetch
continues while paused: a viewer who pauses and resumes finds the buffer
ready, where a rate of nothing would collapse every window to the requested
segment. Live players hold the rate at one outside their own catch-up, so this
rarely matters there.

## The urgency threshold

`urgentBufferThreshold` is the buffer below which a request is urgent. Off live
it is the configured value, or 15 seconds where none is configured. On live it
is derived from the geometry of the window itself, by the rule the core exports
as `urgentBufferThresholdFor`:

```
liveDelay    = liveDelayFromWindow(window, segment)   // one segment inside the tail, at most a minute
playerBuffer = max(2 × segment, liveDelay − segment)   // one segment short of the edge
threshold    = min(configured ?? 15, playerBuffer / 2)  // and at least a segment where nothing is configured
maxLatency   = liveDelay + 2 × segment                  // re-synced to liveDelay past this
```

`window` is the span of the listed segments, from the earliest start to the
latest end, and `segment` their average length. A DASH
`SegmentTemplate@duration` is the exception. It lists every segment that has
ended since `timeShiftBufferDepth` ago, and whether the first of them started
inside that window or a segment before it depends on the moment of the parse:
on a 60 s window of 8 s segments the span is 56 s at one moment and 64 s at
another, and the placement sized from it 48 s or 56 s — different on two peers,
and different on one peer after a pause. Its `window` is the one the MPD
declares, `timeShiftBufferDepth`, or the time since its period began where that
is shorter; the parser reports it as `declaredWindow`, and `liveDelayFor` uses
it. A Representation that spans periods, as in a live stream with a new period
every minute, is listed from the earliest of them where mpd-parser merges them
into one list (with the same `BaseURL` and language), and its window runs from
there too.

A pause or a stall leaves the playhead where it was while the window moves on,
and the player's buffer, which ends a fixed distance ahead of the playhead,
reaches back toward the tail with it. Past `maxLatency`, the core's
`maxLiveLatencyFor`, the player is brought back to its delay: at that distance
the buffer still ends inside the window, so its next request is still for a
segment the registry lists. A player left further behind fetches every segment
over HTTP and shares none of them, and once its next segment has left the
window it has nothing left to fetch at all. On a DVR window wider than
`maxLatency` the adapters raise the threshold to the window: a viewer who
rewound into the window chose that position, and is left there until a pause
carries them out of the window. HLS.js checks its threshold on every playlist
refresh, whatever put the playhead there, so a threshold at `maxLatency` would
pull such a viewer back within a refresh.

On live the configured number is a ceiling rather than an override. Nothing
configured here widens the player's buffer, which every adapter sizes from the
geometry, so a threshold configured past half that buffer would make every
request urgent and leave the election nothing — the failure this rule exists to
prevent. A number still lowers the threshold, which gives peers more room
rather than less. An integration that wants the player to fetch over HTTP
regardless asks for that with `isP2PDisabled`.

The player's forward buffer is what every adapter sizes to `playerBuffer`
([player-adapters.md](player-adapters.md)). The player asks for a segment when
its buffer has room for one more, so it asks with a buffer near
`playerBuffer − segment`. The request is not urgent until the buffer drains to
the threshold, and that time is the room peers have to hand the segment over.
That order is the invariant this design rests on: **the player's buffer must
reach further than the urgency threshold, by more than a handoff costs** — one
peer's playlist refresh ahead of another's, one HTTP fetch, one P2P transfer. A
buffer at or below the threshold makes every request urgent when it is made, so
each peer fetches the whole stream from the origin and the election never has a
segment to run on. A four-segment playlist of five-second segments is the tight
case: delay 15 s, buffer 10 s, threshold 5 s, and 5 s of room.

A window narrower than that has no room to give, whatever an adapter does: a
player needs two segments of buffer to keep going, and on a window of two or
three segments that floor already reaches the live edge or just past it. The
adapters differ there only in how they lose it — the HLS.js adapter leaves
such a playlist to HLS.js's own defaults, while the dash.js and Shaka adapters
apply the floor, which still sits nearer the edge than the default it
replaces. Such a window is transient in practice, a channel whose playlist has
only just started publishing.

The threshold is derived from the presentation's placement, not from each
stream's own playlist: the widest live main stream decides, and the widest live
stream of any kind where there is no main one — the same stream the adapters
size the player by. An audio playlist often carries a wider window than the
video's, and a threshold derived from it would exceed the buffer the player
actually holds.

Off live, nothing bounds the stream ahead of the player, so the core
prefetches beyond the player's buffer through the windows, and the player's
requests are served from the store. The adapters leave the player's own
buffer there: a request made with more buffer than the threshold is not
urgent, waits for a peer while the buffer drains, and goes over HTTP once the
buffer is below the threshold.

## What the segment store receives

`SegmentStorage` is public API — an integration may supply its own through
`customSegmentStorageFactory` — so it is worth being explicit about what one is
given.

The store is told a position through `onPlaybackUpdated(position, rate,
streamType)`, and it compares that position against the `startTime` and
`endTime` it was given when each segment was stored. **Both sides of that
comparison are manifest time.** The position is the start of the segment that
the player requested last, for each stream type. The store is told at the
start of a stream, on every player request, and on every change of the
reported rate.

**Each segment is judged against its own stream type's position**, which is
where that stream's own queue starts. One position for both types would be the
other stream's half the time. At the start of a live DASH stream, dash.js
filled video 12–20 s ahead of audio. Judged by video's position, the audio
segments that the audio queue still prefetched were evicted, and fetched
again: one peer made 300 HTTP downloads in 30 s on a window of 60 segments. A
type that stops requesting keeps its last position, and its loader stops
fetching with it, so what that keeps is only what it already holds.

The position is where the player's buffer ends, not where the playhead is. On
VOD the store keeps everything from the position on, and may drop the
segments the player already holds once it is full. On live the store keeps a
trailing window behind the position. Every peer measures it from its own last
request, so each keeps what peers a little behind it still ask for. That
window is three segments, measured in the segment's own length, and never less
than fifteen seconds: on a stream of short segments three of them are a few
seconds, less than peers' positions can differ by — a peer that started a
little later, or stalled once. Neither term follows the urgency threshold,
which is sized for requests and can be as short as one segment. Both values
sit on the manifest timeline, which is what keeps the comparison valid, and is
why neither of them is `video.currentTime`.

The store is also told, through `onSegmentsRemoved`, when segments leave a
stream: a refreshed manifest no longer lists them, as when a live window has
moved past them, or a `segmentFilter` now keeps them off P2P. While they stay
so, nothing can request such a segment. The core matches every request
through the segments of its streams, and a peer asks only for what its own
stream holds, so a stored copy can never be served. The store may drop it at
once, wherever the position is, and the bundled one does. The trailing window
alone is not enough for a paused player: its position does not move, so every
segment ends after it, and on a live stream with peers the core goes on
fetching this peer's share of each new one — a paused peer still owns segments
in the election, and its neighbours would otherwise wait for a backup. Each
such segment would be kept until the storage brake stopped it. Dropping what
leaves the window bounds the store by the window instead, while the peer goes
on seeding. For a playing peer the rule changes nothing, since everything it
keeps is inside the window. The core reports a segment by identity, not by URL:
a CDN that signs every refresh's URLs anew changes a segment's key and nothing
else, and that segment has not left. The method is optional, so a custom store
without it keeps such segments until its own rules let them go.

A custom store that only ever compares the position it is given against the
segment times it was given is unaffected. A custom store that mixes in a
player-sourced time — reading `currentTime` itself, or persisting positions
across sessions against wall-clock — is comparing two timebases and will be
wrong by the offset this design exists to avoid.

## Behaviour under seeking

Core does not detect seeks. A seek reaches it as a report and, usually, a
request at the new place:

| Seek                                         | What core receives                                                      | Outcome                                                                                                              |
| -------------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Into unbuffered media, forward or back       | A report with `bufferAhead` 0, then a request at the new place          | The request is urgent and goes over HTTP at once. The position moves to it.                                          |
| Back inside the buffer                       | A report with a longer buffer, and no request                           | Nothing changes. The player's next request continues from the position.                                              |
| Into an earlier buffered island              | A request after the island's end, at once                               | The position moves to it. Its urgency is judged by the island's buffer.                                              |
| To just before a buffered island             | A request in the gap, with `bufferAhead` 0; later, one after the island | The gap request is urgent. The position stays at the gap until the next request; the windows ahead cover the island. |
| Into an island that runs to the end of a VOD | Nothing                                                                 | The position stays. Prefetch continues after it, bounded by the windows and the storage brake.                       |

**Between the seek and the first request**, the position is the old one, for
milliseconds to about a second (see "One buffer for all streams"). Prefetch
from the old position continues in that time, but nothing there is urgent,
because urgency belongs to a request and the player makes none there. The
first request at the new place moves the queue, and the downloads that are no
longer in it are cancelled.

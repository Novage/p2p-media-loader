# Prefetching and the HTTP election

A segment reaches a swarm over HTTP once and over P2P from then on, if the
peers can agree on who fetches it. This is how they agree.

## What is prefetched

Every peer fetches the segments its player requests: over HTTP at once when a
request is urgent, and otherwise from a peer that has them
([playback-contract.md](playback-contract.md), "Urgency"). Ahead of the
player's last request, in the HTTP and P2P windows, core prefetches: it loads
segments over P2P from any peer that announces them, and it loads over HTTP the
segments that no peer has yet, so that there is something for the swarm to
share. The second kind of load is the
one that needs coordination — every peer fetching the same new segment over
HTTP is the failure this section prevents.

How far ahead that reaches is the HTTP window's business, not the election's.
A live window holds less than the window config asks for, so the candidate set
is whatever the playlist carries. On VOD the default window reaches 30 seconds
past the player's last request: the owner of a segment needs only a few
segments of lead to fetch it before the peers near it ask, and a longer reach
spends origin traffic on segments a viewer who leaves never plays. Measured
with two peers on a 10.5-minute VOD, a 3000-second window, the default before
5.0.0, took the whole video from the origin within a minute — 104 to 119
segments where the players alone fetched 30 to 64 — while 30 seconds took no
more than the players alone (HLS.js 45 against 64, dash.js 60 against 63,
Shaka 30 against 30), at the same P2P share as 60 seconds. On live the
placement keeps the request next to the edge, so the window changes nothing.
What stops a peer that is given a deep window is the storage brake —
prefetching halts below ten percent free, and a VOD retains everything from the
player's last request on ([playback-contract.md](playback-contract.md)). The
brake stops prefetch only: a segment the player has requested still goes
through the election, so that a request that is not urgent is not left to
wait for its buffer to drain — with every peer that waits for this one as its
owner. The election needs no horizon of its own.

## Room

What the election does need is time to run in: time before the players'
requests for a segment become urgent. On VOD the HTTP window gives it: an owner
fetches up to 30 seconds past its own request, before the peers near it ask.
On live the playlist ends
at the edge, and the room is the time between a player's request and its
buffer draining to the urgency threshold. Every adapter holds the player's
forward buffer one segment short of the live delay, and the core sets the
threshold at half of that buffer
([playback-contract.md](playback-contract.md), "The urgency threshold"), so on
a four-segment playlist of five-second segments the election has a segment of
room: about five seconds, enough for a peer to fetch the segment and hand it
over before the other's request becomes urgent. With the threshold as high as
the buffer, every request is urgent when it is made and every peer fetches the
segment from the origin; no deadline policy can fit a handoff into no room.

The segment the player asks for is a candidate like any other: the owner
fetches it at once, a backup by its deadline. With no peer connected there is
no election, and core fetches it over HTTP at once.

## The election

For each segment, every peer scores itself and each peer it is connected to
with the same hash of peer id and segment `externalId`. The peer with the
lowest score in its own neighbourhood is the segment's **owner**. The owner
fetches the segment over HTTP as soon as it sees it, and announces the fetch
to its peers as it starts (the announcement carries segments in flight as
well as segments held). Everyone else waits for that announcement and takes
the segment over P2P once it is held. Only a fetch under way is announced in
flight: when the owner stops one — a failure, or a pause for its player's
urgent request — it announces again without it, so the others do not wait on
a segment nobody is fetching.

The scoring is rendezvous hashing, or highest random weight: weigh every
candidate with a hash of the candidate and the key, take the extremum — the
lowest score, here — and read the order of the rest as the fallbacks. Its classical
form weighs one membership list every participant shares, and
arrives at one winner; a peer here weighs only itself and its neighbours, so
what it finds is a local minimum instead, which is what the third property
below counts.

The decision is local: a peer needs only its own connections, never the whole
swarm. Yet it gives, in any topology:

- **No two connected peers both fetch.** One of them has the smaller score.
- **The segment always enters the swarm, and reaches everyone over P2P.** In
  a connected component the global minimum is always an owner. A peer that is
  not an owner has a neighbour with a lower score; that neighbour is either
  the owner or is itself waiting on a neighbour with a lower score still, so
  the segment travels back along the chain of decreasing scores, one P2P hop
  per relay, and no one fetches it over HTTP twice.
- **HTTP load per segment is about `n / (d + 1)`** for `n` peers with `d`
  connections each — the rate at which local minima of a random score occur.
- **Ownership rotates.** The segment id is in the score, so a peer owns its
  share of segments over time and no peer is the swarm's permanent origin.

The election is evaluated on every queue pass, and a queue pass runs on every
playlist refresh, so the owner begins fetching when the segment appears rather
than on a timer.

An owner's prefetch gives way to its own player. While the player's urgent
request downloads over HTTP, the peer's other HTTP downloads stop and no
prefetch starts ([playback-contract.md](playback-contract.md), "Urgency"); the
owner fetches what it owns once the request is delivered. Its neighbours wait
a little longer for those segments, and their backups cover a delay that would
reach their own players.

## Backups

A non-owner does not wait forever, and it does not wait by the clock. The
scores that elected the owner also rank everyone else: the second-lowest score
is the first backup, the third-lowest the second, and so on.

Each backup judges its own deadline, and only for a segment its own player has
requested. Core knows when that request will become urgent: the time left is

```
(bufferAhead now − urgentBufferThreshold × rate) / rate     // wall-clock seconds
```

([playback-contract.md](playback-contract.md), "Urgency"). It also knows what
an HTTP fetch of the segment should take — its size, estimated from segments of
the same stream already loaded or else from the stream's bitrate, over the
throughput HTTP transfers have recently achieved. A backup steps in when the
time left falls to a multiple of that fetch time, plus a small allowance for
the owner's announcement to arrive. The multiple
shrinks with rank: the first backup at twice the fetch time, the second at one
and a half, towards once. Backups therefore act in order, each only when the
one before it has not, and none of them fetches while there is still time for
the owner or a relaying neighbour to deliver. That order is as local as the
scores behind it; how local is below.

A backup does not act on a segment its player has not requested. Before the
request, the only deadline it could judge is an estimate of how far the
playhead is from the segment, and core keeps no playhead
([playback-contract.md](playback-contract.md)). So when the owner fails, the
segment enters the swarm once players ask for it: through the first backup
whose deadline comes, and, where none comes in time, through each request
that becomes urgent.

A deadline passes with no queue event behind it — a paused player reports
nothing, and a report ages between two others — so the election, and the
urgency of a waiting request, are re-checked on a timer as well, every one to
two seconds whatever the swarm's size. The deadlines it judges are sub-second
multiples of a fetch time; a period that grew with the peer count would let a
request become urgent unfetched. Every tick elects: the election reads the
player's last report, the connected peers, the bandwidth samples behind the
fetch-time estimate and the HTTP slots in use, and any of them can move with no
pass to show for it. A queue is a walk
over the stream's segment map, and a reporting player drives that walk once a
second through its reports anyway.

This is what happens when the owner is slow, has not yet seen the segment in
its own playlist, or has left, and when a relay chain is too long for the
segment to arrive in time. It is also the only path in the design that is
paced by the link rather than by a constant: a fast link waits longer, a slow
one steps in sooner.

## What remains uncoordinated

Two peers' views of the swarm differ while a connection is opening or closing.
In that moment both may compute themselves the owner and both fetch. It is the
same duplicate an uncoordinated scheme produces all the time, confined to
churn.

Rank is counted among a peer's connections, so the order it imposes is only as
wide as they are. Dense connectivity represents every rank from zero upwards
among a peer's neighbours and the deadlines stagger as described. Each backup
judges its deadline by its own player's buffer, so the order holds between
peers at one placement, whose buffers are alike, and loosens between peers
whose buffers differ. Sparse
connectivity collapses them: along a chain of peers connected only to their
neighbours in it, each has exactly one neighbour scoring lower, so every peer
but the owner is the first backup and all of them carry the same deadline. If
it arrives they fetch together rather than in turn, one duplicate per link in
the chain. Density is what makes the staggering work, and `p2pMaxPeers` at its
default of 50 gives a peer a spread of ranks in any swarm large enough to need
one.

A relay chain is invisible while it moves: a peer pulling a segment over P2P
announces it only once it holds it, so a peer further down the chain sees
silence and, if the chain is slower than its deadline, fetches over HTTP a
segment that was about to arrive. Announcing P2P downloads in flight would
close this; it is recorded as a proposal, with the measurement that would
justify it, in
[proposals/p2p-inflight-announcements.md](proposals/p2p-inflight-announcements.md).

A peer far behind the live edge and one at the edge hold different segments in
their windows; each elects owners only among the segments it wants. Nothing
here makes the two exchange segments they do not both want.

Neither does anything here hold two peers on one rendition. A rendition is a
swarm ([segment-identity.md](segment-identity.md)), so a player whose adaptive
logic moves it to another leaves the swarm it was in and is alone in the one it
joins, and it and the peer it left fetch the same wall-clock media from the
origin until they meet again. The election cannot reach across swarms and
should not, since the two hold different bytes. Where a live stream's peers
diverge across a ladder, that divergence and the interval before two peers
connect are what the origin serves twice, not anything the deadlines decide. An
integration that values sharing over adaptation pins the rendition or narrows
the ladder.

Nothing here is on the wire. The scores are computed from ids every peer
already knows, and in-flight HTTP loads are part of the segments announcement
independently of the election. A change to the hash changes who fetches, not what is exchanged, so
it is not a protocol change ([segment-identity.md](segment-identity.md)).

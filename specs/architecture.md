# Architecture

## Principle

**Core owns the manifest. Adapters own the plumbing.**

Core parses the HLS playlist or DASH MPD itself and derives everything it needs
from that parse: which streams exist, which segments they contain, what each
segment's identity is, and where each segment sits on the stream's timeline. A
player adapter never describes the stream to core.

Were an adapter to translate its player's internal model into core's `Stream`
and `Segment` types instead, that translation would be the system's hardest
problem: each player exposes a different model, so each adapter would derive
segment identity differently, and peers running different players could not
reliably recognise the same segment.

## Division of responsibility

### Core

- Parses manifests and maintains the stream and segment registry
  ([manifest-registry.md](manifest-registry.md)).
- Derives canonical stream and segment identity
  ([segment-identity.md](segment-identity.md)).
- Decides, per segment, between P2P and HTTP, and when
  ([playback-contract.md](playback-contract.md)).
- Runs the peer protocol, the segment store, and the HTTP loader.

### Adapter

An adapter does exactly three things ([player-adapters.md](player-adapters.md)):

1. **Feeds manifest bytes to core** — from the responses the player already
   fetches, not from separate requests. Where a stream's segment index lives
   outside the manifest, the index bytes are fed the same way.
2. **Serves segment requests through core** — the player's loader hook asks
   core for the bytes, falling back to its own loader when core does not
   recognise the URL. Every other request type — licences, keys, timing,
   steering — passes through untouched ([encryption.md](encryption.md)).
3. **Reports playback state** — buffer ahead of the playhead, and rate.

Nothing else. An adapter does not enumerate streams, compute segment IDs,
translate timelines, or tell core which variant is active.

## Why core parses instead of asking the player

**Identity must be identical across players.** `externalId` is on the wire. Two
peers only exchange a segment if they agree on its identity, so a browser peer
on HLS.js, a browser peer on Shaka, and a mobile peer of a native app must all
derive it the same way. One parser, running everywhere, guarantees that by
construction. Per-player derivation cannot.

**Player internals are not a stable interface.** Reconstructing HLS media
sequence numbers from Shaka means hooking `segmentIndex` and keeping a parallel
map of sequence numbers to times — private behaviour that breaks on upgrade.

**New players become cheap.** Adding a player means implementing the three
responsibilities above, not modelling its manifest representation.

## Data flow

```
                    ┌─────────────────────────────────────────┐
   player ──────────┤ 1. manifest bytes                       │
   fetches          │      → parse → stream/segment registry  │
   playlist         │                                          │
                    │ 2. segment request (URL + byte range)    │
   player ──────────┤      → registry lookup                   │
   requests         │      → known?   P2P / HTTP decision      │
   segment          │      → unknown? tell adapter to fall back │
                    │                                          │
   player ──────────┤ 3. playback state (bufferAhead, rate)    │
   plays            │      → urgency                           │
                    └─────────────────────────────────────────┘
                                      core
```

Two properties of this flow matter.

**The registry is keyed by URL.** A segment request is resolved by looking up
the URL the player asked for, never by position or index. If core's parse
disagrees with the player's about what a URL means, the lookup misses, the
adapter falls back to its default loader, and playback is unaffected. The
failure mode of a parse disagreement is _no P2P_, never _wrong bytes_.

**Core owns the bytes it seeds.** What is stored is what peers are served, so
nothing a player can reach may alias it: the segment handed to an adapter is a
copy, made in the one place bytes leave core. Players transfer the buffer they
are given to a transmuxing worker — HLS.js and Video.js's VHS both do — and a
transfer detaches the buffer it came from, leaving `byteLength` 0. Were that
the stored buffer, the peer would go on announcing the segment and uploading
nothing, while its own player was served nothing on any later request: a stream
that plays perfectly and shares emptiness. Copying at the boundary rather than
in each adapter means no integration can get it wrong, and a prefetched segment
the player never asks for is never copied at all.

**The active variant is implied, not declared.** Core learns which rendition is
playing from the last requested segment. A player must fetch a media playlist
before it can know that playlist's segment URLs, so core has always parsed a
variant before the first segment request from it arrives — including
immediately after an ABR switch.

## Nothing empty enters the swarm

A segment of no bytes is not a segment, and it is contagious: stored, it is
announced and uploaded, and every peer that takes it stores and announces it in
turn, while each of their players is handed nothing and stalls or drops the
rendition. Core therefore refuses a zero-length segment at every boundary it
can be met at.

- **From a server.** An HTTP response that carries no bytes fails the attempt;
  the retry rules then apply as they do to any failure.
- **From a peer.** A `SegmentData` command announcing zero bytes is a protocol
  error and the connection is dropped. A peer with nothing to send says so with
  `SegmentAbsent`. Zero is meaningful only as the remainder of a resumed
  transfer, where the bytes are already held.
- **To a peer.** A stored segment that reads back empty is never uploaded;
  `SegmentAbsent` is sent instead.
  So is a segment the stream does not hold — one that left the live window
  between an announcement and the request for it: a requester that hears
  nothing waits out its receive timeout and counts it against a peer that is
  fine.
- **To the player.** A stored segment that reads back empty is not a hit: the
  segment is loaded again, at once.

The last two can only happen where a storage implementation does not own its
bytes, so both are logged rather than passed over quietly — a peer that seeds
nothing is otherwise indistinguishable from a peer with no peers.

## What a peer can make the core hold

Anyone who knows a swarm's ID can join it, so every byte a peer sends is
untrusted input. Core bounds what one peer can make it allocate or hold, and
closes a peer that goes past a bound as a protocol error
(`PeerClosed:protocol-violation`):

- **A text message.** The protocol sends only binary messages. A text one
  would be read as an array length — ten bytes asking for gigabytes — so it is
  refused before it is read.
- **A command.** A command that spans several messages is joined only up to
  1 MiB. The largest real command, a segment announcement, takes about one
  byte for each segment and holds at most 255 groups of 256 IDs (see
  [segment-identity.md](segment-identity.md)), so 1 MiB is many times what
  any peer announces.
- **A segment.** Where the size is not yet known from a byte range or from
  HTTP, the size a peer gives is the bound on what core holds for it, so that
  size must be at least 0 and at most `p2pMaxSegmentSize` (256 MiB by
  default); each side of a connection keeps the bound it had when the
  connection was made. Where the size is known, a peer that gives another one is already
  refused. A peer that holds a segment past its own bound answers
  `SegmentAbsent`, so that a requester with the same bound does not close it.
  The bytes of a download that failed — a peer that sent some and stalled —
  are kept for a next attempt as those of a download stopped for an urgent
  request are: only while the segment is still in the queue, and for at most
  as many downloads as there are download slots, nearest first. What a peer
  can make core hold outside the storage is then at most the bound for each
  download under way and for each one kept.

Each bound is checked by the receiver alone, with no message of its own, and
a peer that keeps to the protocol meets one only with a segment larger than
`p2pMaxSegmentSize`.

## Why manifests are observed, not polled

Core parses the manifest responses the player already makes, rather than
fetching the manifest on its own timer.

- **No divergence.** An independent poll gives core a different live window than
  the player has, so core registers segments the player has dropped and misses
  ones it just received.
- **Credentials already apply.** Manifest URLs are frequently signed and
  short-lived. A separate fetch loop would need to reproduce the player's
  authentication and would double token consumption.
- **The active variant follows for free**, as described above.
- **No duplicated CDN traffic** and no additional rate-limit exposure.

Core never fetches a manifest itself. Where an MPD's segments follow from the
clock — a `SegmentTemplate@duration`, or a `SegmentTimeline` that repeats until
the present — core parses the player's MPD again as time passes, so it knows
each new segment when it becomes available, with no request of its own
([manifest-registry.md](manifest-registry.md), "Segments computed from the
clock"). Seeing a segment earlier than
that would gain little: the player sits deep in the live window, so peers
already have tens of seconds for each segment
([playback-contract.md](playback-contract.md), "The urgency threshold").

## What is explicitly out of scope

**Low-latency streaming.** At the live edge there is nothing to share — no peer
has the data meaningfully before anyone else — so the low-latency extensions of
both protocols are outside P2P:

- **LL-HLS** partial segments (`EXT-X-PART`) and preload hints
  (`EXT-X-PRELOAD-HINT`). Core parses these tags only in order to ignore them:
  they are never registered, so they are never announced to peers.
- **LL-DASH** chunked segments, which a player fetches while they are still
  being produced (`availabilityTimeComplete="false"`). These requests are left
  to the player's own streaming loader; core serves whole segments only.

This is a permanent exclusion. It is different in kind from a stream whose
segment index lives outside the manifest (DASH `SegmentBase`): such streams are
shared like any other once their index has arrived, which the player fetches
before it can request any media. See
[manifest-registry.md](manifest-registry.md).

**Malformed streams.** The library is not intended to play a stream that breaks
the HLS or DASH specification. The use case it is designed for is a streamer
who publishes a correct stream and sets up P2P-assisted delivery for it. Core
reads a manifest as the specification defines it. It does not repair a
manifest that breaks the specification, and it adds no code path to share the
segments of such a stream — for example, a DASH `Representation` with no `@id`.
Where the specification says how to read an error, or where one reading is
clearly the intended one, core takes it; otherwise it does not try.

One requirement stays for a malformed stream: it must degrade to "no P2P for
this segment", never to wrong bytes. The URL-keyed registry gives this. A
request that core does not recognise is a registry miss, and the segment loads
through the player's own loader. See
[manifest-registry.md](manifest-registry.md), "Divergence between core and the
player".

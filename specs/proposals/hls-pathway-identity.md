# Proposal: one identity for the pathways of HLS content steering

**Status: not adopted.** This is a candidate extension to
[segment-identity.md](../segment-identity.md) and
[manifest-registry.md](../manifest-registry.md), recorded so that the decision
to build it can be made on a real steered stream rather than on the appeal of
the idea. Nothing in the system reads pathways or the steering manifest today.

## The gap it closes

With HLS content steering a master lists its renditions once for each pathway
(`PATHWAY-ID`), normally one pathway for each CDN. A steering server tells each
player which pathway to use, and can change that during playback. It can also
add a pathway that the master does not name: a **clone** of an existing one,
with other URLs (`PATHWAY-CLONES`).

The core names a stream by its index in the master, and shares nothing between
two playlist URLs unless it is told to:

- **Pathways of the master.** The 1080p of pathway A is `main0` and that of
  pathway B is `main2`: two swarms. Each takes its own copies from the CDN, so
  two pathways cost about twice the origin traffic of one swarm. In the ideal
  case, where a swarm takes one copy of each segment, the P2P share of 16
  viewers of a rendition falls from 94 % to 88 %, and that of two viewers from
  50 % to none.
- **Clones.** The core never sees the steering manifest, so the playlist of a
  clone arrives under a URL the master did not name. Its stream is anonymous
  and gets no P2P. A clone that changes only the query (`PARAMS`) is the
  exception: its URL still matches the parent's, and it joins the parent's
  swarm.

This default is right. The specification does not require two pathways to serve
the same files, or a clone to serve the files of its parent. Only offline
download requires identical segments, for streams with one stable ID. A core
that joined them by itself could give a viewer wrong bytes.

The local server of the native library makes another choice for one kind of
clone: one with a new host joins the swarm of its parent, with no option
([native-apps.md](../native-apps.md), "HLS content steering"). The two must agree
if this proposal is adopted.

A `streamIdBuilder` can join the pathways of the master today. It cannot join a
clone, and the integrator must write the pairing without any check.

## Design

**One option, off by default.** `pathwaysServeSameFiles: true` in the core
configuration. With it the integrator promises, for every pathway and every
clone, that the same rendition has the same segments: the same bytes, the same
boundaries and the same media sequence numbers. One option covers both cases
because the promise is the same.

**Identity is shared, the URL is not.** Two paired streams get one `streamId`,
and so one swarm, one infohash and one place in the segment store. Each keeps
its own playlist URL and segment URLs. An HTTP download always uses the URL of
the playlist the player loaded, so the choice of the steering server is
respected for all the traffic that a CDN serves.

### Pathways of the master

Every other pathway is mapped to the **first pathway in the master**: the one
of its first variant. Not to the active one, which differs between viewers. The
streams of the first pathway keep the IDs they have today, so viewers with and
without the option still share there. A variant without `PATHWAY-ID` belongs to
the pathway `.`, as the specification says.

Streams are paired in this order:

1. By `STABLE-VARIANT-ID`, where both pathways state it for every variant and
   it is unique within each. A variant with no partner keeps its own ID.
2. Else by position within the pathway, only if both pathways have the same
   number of variants and **every** pair agrees on `RESOLUTION` and `CODECS`.
   If one pair fails, nothing in that pathway is joined. A shorter list shifts
   the positions, and two rungs can have one resolution, so a check of single
   pairs would accept a wrong one.

`BANDWIDTH` and `FRAME-RATE` are not compared: an origin may rewrite them
(segment-identity.md, "No attribute enters the default `streamId`").

Audio renditions are paired inside the audio groups of two paired variants: by
`STABLE-RENDITION-ID`, else by name, language and channels. m3u8-parser drops
`STABLE-RENDITION-ID`, so the core's own scan of the media tags must read it,
as it reads `CHANNELS`.

A `streamIdBuilder`, where one is configured, still names the streams of the
master, and the option then acts only on clones.

### Clones

1. **The adapter hands over the steering manifest**, as it hands over
   playlists: a new core method takes its URL and its text. The core does not
   fetch it.
2. **The core builds the URLs of the clone** by the rules of the
   specification: `HOST`, then `PARAMS`, then `PER-VARIANT-URIS` and
   `PER-RENDITION-URIS`. A clone may have an earlier clone as its base. One
   whose base is unknown is ignored.
3. **Each URL is registered with the identity of its parent stream.** The
   parent may itself be mapped to the first pathway, so a clone of B gets the
   identity of A where B is paired with A, and that of B where it is not.

A playlist that arrives under a URL the core did not build stays anonymous, as
today. A mistake therefore degrades to "no P2P".

### One P2P loader for each swarm

This part is needed first, and it is useful without the option.

`P2PLoadersContainer` keys its loaders by playlist URL. When a player moves
between two streams with one identity, it gets a second loader for the same
swarm. The old one stays for `p2pInactiveLoaderDestroyTimeoutMs` (30 s) if
segments of it are stored. Both announce one infohash with one peer ID
([KNOWN-ISSUES.md](../../KNOWN-ISSUES.md), "One rendition under two playlist
URLs and one stream ID"). The new loader also starts with no peers.

Instead, the container keys loaders by stream swarm ID, and a move gives the
existing loader the new stream. The viewer keeps its peers. The loader must
follow the new stream, because it finds a requested segment in the list of its
stream, and on a live stream the old list no longer moves.

Requests stay keyed by segment, and the segments of A and B are different
objects. A download from A that is under way during the move does not serve a
request for the same segment of B, so that segment can be fetched twice. The
tests must show whether this matters.

### Adapters

| Adapter  | Steering manifest                                                                                                                       | Work                                                                                                        |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| HLS.js   | `STEERING_MANIFEST_LOADED` fires before HLS.js applies the new pathway priority                                                         | Small                                                                                                       |
| Video.js | VHS loads it with its own `xhr`, as request type `content-steering-manifest`                                                            | Probably small; whether it passes the adapter's hooks is not checked                                        |
| Shaka    | A request type of its own, `CONTENT_STEERING`. Of the URL rules it applies only `HOST`                                                  | Test first: after a move it may take segment URLs from a pathway whose playlist the core has not been given |
| dash.js  | Not in scope: this proposal is for HLS. A DASH Representation has one `@id` whichever `BaseURL` serves it, so its identity is not split | None                                                                                                        |

All of this is from reading the code of the players. No steered stream was
played.

### Peer protocol

No version change. The messages, the default stream IDs and the meaning of
`externalId` stay the same. Peers with the option on a second pathway join the
swarm of the first, which exists today.

### Diagnostics

Counters for each result: a pathway joined, a pathway refused because its list
does not match, a clone registered, a clone ignored, and a loader that moved to
another stream.

## Limits

- **The core cannot check the promise.** It compares attributes, not bytes. If
  the files differ, viewers get wrong bytes, as with a wrong `streamIdBuilder`.
  `validateP2PSegment` and
  [segment-url-fingerprint.md](segment-url-fingerprint.md) are the defences,
  and the second must then ignore the host and any path a pathway changes.
- **Live streams** need both pathways to number segments the same way. Two
  packagers that started at different times usually do not.
- **A master that differs per viewer** stays wrong under one `swarmId`, with or
  without this option.
- **The gain is small in large swarms**, as the numbers above show.

## Alternatives

- **Document a `streamIdBuilder` only.** Enough for the pathways of the master,
  after the loader change. No check of the pairs, and no clones.
- **Join by `STABLE-VARIANT-ID` by default.** No option to set, but for
  streaming the specification does not promise identical files for one stable
  ID, so the default could give wrong bytes.
- **Join clones by default, since their attributes are copies.** The copied
  attributes say nothing about the files: `HOST` can name another packager,
  and `PER-VARIANT-URIS` any URL.

## How to decide

The design above is the recommended one **if** the system is to support
steering beyond a `streamIdBuilder`. It is not recommended to build all of it
now, because no integrator with a steered stream is known. Each step
can be the last one, and needs the ones before it:

1. **Test a move between two pathways** joined by a `streamIdBuilder`, in
   HLS.js and in Shaka, with a local steering server and two viewers. Record
   the peers lost, the segments fetched twice, and the anomalies in the ledger.
2. **Build one loader for each swarm** if step 1 shows an anomaly, or a viewer
   without peers after a move. Then document the `streamIdBuilder` for
   steering.
3. **Build the option for the pathways of the master** when an integrator
   brings a steered stream and confirms that its pathways serve the same files.
4. **Build clones** when such a stream uses them, first for HLS.js.

**Reject** steps 3 and 4 if the steered streams that integrators bring do not
serve identical files on their pathways: the option would then have no correct
use.

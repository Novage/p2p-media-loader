# Release test scripts

The scripts that run the browser tests of
[specs/release-testing.md](../../specs/release-testing.md). The spec says what
each test checks; these scripts are how the last run checked it. Keep them
current: a run fixes a script that no longer matches the code, a stream or the
spec, writes one for a test that has none, and records here what it changed.
The skill [`browser-testing`](../../.agents/skills/browser-testing/SKILL.md)
says how a run uses them.

They are plain ES modules. The dev server serves them at `/release-tests/`;
the production build, ESLint, `tsc` and knip leave them out, as they leave out
the driver's own test code.

## Loading them

1. Start the demo (`pnpm dev`) and set, in any tab of `http://localhost:5173`,
   before the test tabs load:

   ```js
   localStorage.debug =
     "p2pml:diagnostics,p2pml-core:registry-miss,p2pml-core:hybrid-loader-*";
   ```

   Add `p2pml-core:tracker` for test 7, which counts glare lines.

2. Open each test tab with `driver=1` in its query (the skill's "Moving the tabs together"). In tab A:

   ```js
   const rt = await import("/release-tests/lib.js");
   await rt.inAll(2, "installProbe"); // in every tab, before the test
   const matrix = await import("/release-tests/matrix.js");
   matrix.run({ name: "matrix" }); // runs in the page's background
   ```

3. Read the results as they come: `rt.results("matrix")`, and
   `matrix.summarize(rt.results("matrix"))` for one line per tab and step.
   Results are kept in `localStorage`, so a reload of the page loses none.
   `rt.clear()` removes them at the end of the run.

**Do not edit a script that a page has loaded while a test runs.** Vite
reloads the page, which stops the test; formatting one with prettier counts
as an edit. Edit between tests, then reload the
tabs and install the probe again.

## The scripts

| Script          | Test                   | Last run on                              | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------- | ---------------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lib.js`        | all                    | `3aa4bcd`                                | Streams of verification.md, the probe, snapshots, `inAll`, results kept in `localStorage`, `settle` that waits for playback and, with two tabs or more, a peer. `play` plays muted where the browser refuses sound without a click (Safari)                                                                                                                                                                                                                                                                                             |
| `matrix.js`     | 2. Stream matrix       | `3aa4bcd`                                | `smokeSteps()`: one VOD and one live stream per protocol on every engine; `fullSteps()`: the whole matrix                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `throughput.js` | 2. Stream matrix       | `5e6943f` + the dash.js bandwidth change | dash.js's throughput samples against the core's bandwidth, in dash.js and Video.js 10. Wraps `DashJsP2PEngine.prototype.bindPlayer`, so it needs no demo edit. `wrong` must be 0 in every tab, with `fromStorage` and `timedByBrowser` above 0. With the adapter's `reportThroughput` off, about half of the segments are wrong                                                                                                                                                                                                         |
| `faults.js`     | 10. Network faults     | `98b27be`                                | Wrappers of fetch, XMLHttpRequest and WebSocket; segment 404, 503 and no answer, one manifest error, slow network, trackers dropped or unreachable; `runNoWebRtc`. Each segment request is logged; `retryGaps` gives how soon a failed request was made again (the same URL and the same end of its byte range, so that a retry that resumes from held bytes counts), from a log of the latest 2000 segment requests; `runSegmentFaults` runs a phase with no fault, then 503, 404 and no answer at a 0.6 chance, to compare two builds |
| `joins.js`      | 7. Simultaneous joins  | `59335dd`                                | Time until every tab holds a peer after a common swarm change; glare lines when the tracker logger is on                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `peers.js`      | 8. Three to five peers | `06367ea`                                | Measures only; the browser driver opens and closes the tabs. `start`, `mark` before each event, `since` after it; HTTP downloads per segment one tab holds                                                                                                                                                                                                                                                                                                                                                                              |
| `pause.js`      | 3. Pause               | `3aa4bcd`                                | One step per engine and stream type (live, DVR, VOD); A pauses 40 s while B plays; on DVR, A seeks to the middle of the window first. Storage sampled every 10 s of the pause. Its rows compare snapshots within a step, so they show no leak column                                                                                                                                                                                                                                                                                    |
| `rate.js`       | 5. Playback rate       | `3aa4bcd`                                | A at 2 and B at 1, both at 2, A at 1.5, 0.5 and 1, a seek at 2; each tab samples its own speed, `waiting` events and buffer ahead; `frames` are the phase's own, dropped and total, with the renditions it played (`heights`)                                                                                                                                                                                                                                                                                                           |
| `quality.js`    | 6. Quality switches    | `78d7016`                                | Uses `select.quality-selector` and needs `p2pml-core:p2p-loaders-container` and `p2pml-core:tracker` in `localStorage.debug`. `swarmRow` names the rendition a tab plays (its current loader, from the log) and the `PeersHeld` key of its swarm, `computeInfoHash` of its stream swarm ID; `switchStep` samples both tabs every second and gives `bothMs`, `apartPeers` and `backMs`. A switch back reuses the old rendition's loader while it is open (`p2pInactiveLoaderDestroyTimeoutMs`)                                           |
| `lifecycle.js`  | 9. Lifecycle           | `59335dd`                                | 20 changes of stream or player 0.6–1.8 s apart, then the last stream; open records by kind before and after. Two players on one page are not scripted                                                                                                                                                                                                                                                                                                                                                                                   |
| `seeks.js`      | 4. Seeks on VOD        | `9b6384b`                                | Needs the temporary demo edit of test 12 (`p2p=0`). Steps 1–3 of the test per engine and VOD stream (step 3 only where step 1's median is more than 0.3 s slower), then two more loads per mode in turns. Each seek gives its time, whether the target was buffered, and the first three requests after it with their urgency (`U`/`n`) and ms. Also the BBB HLS VOD; each seek records the height playing after it (`h`), since a seek costs one segment at the rendition the player chose                                             |
| `wrappers.js`   | 13. Player wrappers    | `3aa4bcd`                                | Each wrapper in both tabs, then the other tabs on its raw engine in the same swarm; `blob`, native HLS support, `PlayerRequest` counts per phase. Clappr's play button is clicked                                                                                                                                                                                                                                                                                                                                                       |
| `config.js`     | 12. Configuration      | `59335dd`                                | Needs the temporary demo edit of test 12 (`p2p=0`, `upload=0`, `hook=1`; the hook counts its calls in `window.__hookCalls`); per-tab `swarmId`, P2P off, upload off in B, the hook, the IndexedDB example                                                                                                                                                                                                                                                                                                                               |

With `count: 1`, `faults.runSegmentFaults` plays tab A alone, so every
segment request is its player's. The driver resolves a call that expects no
other tab at once. On `98b27be` it ran so on HLS.js and Shaka, with
`{ count: 1, modes: ["503", "404"], segFail: 0.4, ms: 20000 }`: one origin
request for each player request, retries at the player's own delays, no 404
retried by HLS.js. A storage that fails to start was checked by hand: replace
`indexedDB.open` with a function that throws, then switch to the
`hlsjs_indexeddb_hls` player with `__h.go`; each fragment then counts
`HlsFragment:core-throw-to-hlsjs` and plays.

Test 14 and the low-latency streams of test 11 ran on `59335dd` through
`matrix.run({ steps })`, with the special streams of `lib.js` as its steps;
the resource timing of the AES-128 step shows who fetched the key; on
`3aa4bcd` test 14 ran that way in Safari. The rest of test 11 was last run on
13 October 2026 from scripts pasted into the page, before this folder
existed. Write its module from the spec the next time it runs.

## Lessons the scripts encode

- Safari refuses `play()` with sound in a page no person clicked, also in a
  visible window, sometimes seconds after the call: the driver's `play`
  unmutes, so a Safari tab stood still at `readyState` 4 for whole tests.
  `lib.js` `play` plays muted where the video is still paused. Check that
  `currentTime` moves before reading a Safari row: a VOD row whose lag equals
  the duration did not play.
- In Safari, `getVideoPlaybackQuality().totalVideoFrames` stays 0 with HLS.js,
  so dropped frames read as unknown there.

- Wait on conditions (`settle`), not fixed times: two tabs usually play and
  hold a peer within 10–15 s, and a fixed 40 s wait spends the difference on
  every step.
- The `debug` module's URL carries a hash that changes when Vite re-bundles;
  the probe finds it among the page's resources rather than by name.
- A rendition is a swarm. Before calling "no P2P" a defect, compare the two
  tabs' swarms (`loaders` in `state()`): engines on Auto often pick different
  renditions.
- Shaka stalls on the Netflix SegmentBase stream in a background tab, with P2P
  or without it; judge that combination in the front tab only.
- dash.js applies a manual quality change 25–30 s late on live, after the
  segments it already holds; a quality step must wait for the switch.
- angel-one is about a minute long: too short for the playback rate test.
- Seek timings on one machine are noisy: run each comparison as a median of
  three from the start.
- A fault chance of 0.3–0.4 can inject nothing in a 30 s phase: a tab that
  gets most segments from its peer makes one or two HTTP requests. Check the
  fault count of each phase; `runSegmentFaults` uses 0.6.
- Two peers on the 1080p variant of the HLS live stream need about
  6 Mbit/s on one link (3.1 Mbit/s each on average). On a slower link HLS.js
  moves them to 720p or 360p: compare two builds only on samples of one
  rendition.
- Keep tab B as a same-origin iframe in tab A, fixed to the lower half of
  the page: both pages are then visible, and a reload of tab A removes it,
  so add it again after each reload.
- `faults.run` injects segment faults at 0.3–0.4 in tab A, which then gets
  most segments from B: on the live HLS stream its 404 and 503 phases
  injected none. Use `runSegmentFaults` for the segment faults.
- Shaka on a live stream whose window the pause outlives jumps into the
  window on resume and rebuffers for 4–5 s, with P2P or without it (the
  control of test 3): it is the player's, not a stall of the core.
- A P2P loader is recorded by the start of its info hash and its stream ID
  (`P2PLoader <hash>:<streamId>`), the peers of its swarm by the same start
  of the info hash (`PeersHeld:<hash>`). Compare tabs by the swarm of the rendition each
  plays (`quality.js`, `swarmRow`), not by which swarms are shared: a loader
  of a rendition no tab plays any more closes after its grace period and
  takes its peer with it. Counting shared swarms read that as a switch back
  that never rejoined; on 19 October the tabs rejoined in 15 ms on HLS.js
  and in 2.0 s on Video.js 8.
- Dropped frames at 2× are the screen's, not the core's: a 60 Hz screen
  shows at most 60 frames a second, so 60 fps content at 2× drops half of
  its frames, and 30 fps content at 2× a few percent. On 19 October HLS.js
  on the mux 1080p rendition (60 fps) dropped 50% at 2× with P2P and
  without it, in one tab and in two, and 0.2% at 1×; dash.js on bbb (30 fps)
  dropped 6.6% with P2P and 6.7% without. Judge a drop share against the
  same player without P2P at the same rate and rendition, and read the
  frame rate from the phase's frames per media second.

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import ReactPlayer from "react-player";
import { HlsJsP2PEngine } from "p2p-media-loader-hlsjs";
import { PlayerProps } from "../../../types";
import { subscribeToUiEvents } from "../utils";

type HlsConfig = NonNullable<
  NonNullable<ComponentProps<typeof ReactPlayer>["config"]>["hls"]
>;

/** The `hls-video-element` ReactPlayer renders for HLS. */
type HlsVideoElement = HTMLVideoElement & {
  api?: unknown;
  config?: unknown;
};

// The element builds HLS.js as soon as React sets its `src`, before it is in
// the page and before it has the engine's config. React can also make an
// element in a render it throws away, which never reaches the page or a ref:
// its HLS.js plays without P2P, and nothing ever destroys it. So the element
// loads a source only once it is in the page; `setElement` starts it. A load
// that only lets go of a source still runs.
void customElements.whenDefined("hls-video").then((element) => {
  const prototype = element.prototype as {
    load: (this: HlsVideoElement) => Promise<void>;
  };
  const { load } = prototype;
  prototype.load = function (this: HlsVideoElement) {
    if (!this.isConnected && this.src) return Promise.resolve();
    return load.call(this);
  };
});

/** The elements `setElement` has started. */
const loadedElements = new WeakSet<HlsVideoElement>();

/**
 * ReactPlayer plays HLS through Mux's `hls-video-element`, which constructs
 * HLS.js from its `config` and keeps the instance as its `api`. So the
 * engine's loaders go into the config, and the engine binds the element's
 * instance through a getter, resolved at the first playlist load — the same
 * two calls as Video.js 10, with no integration package.
 *
 * A new player and engine per stream and per set of options, the way the
 * other players tear down and rebuild.
 */
export const HlsjsReactPlayer = (props: PlayerProps) => {
  const playerKey = useMemo(
    () => JSON.stringify([props.streamUrl, props.coreOptions]),
    [props.streamUrl, props.coreOptions],
  );
  return <P2PReactPlayer key={playerKey} {...props} />;
};

const P2PReactPlayer = ({
  streamUrl,
  coreOptions,
  onPeerConnect,
  onPeerClose,
  onChunkDownloaded,
  onChunkUploaded,
}: PlayerProps) => {
  const elementRef = useRef<HlsVideoElement | null>(null);

  // Made once, with the config the element constructs HLS.js from.
  const [engine] = useState(() => {
    const created = new HlsJsP2PEngine({ core: coreOptions });
    subscribeToUiEvents({
      engine: created,
      onPeerConnect,
      onPeerClose,
      onChunkDownloaded,
      onChunkUploaded,
    });
    return created;
  });
  const [config] = useState(() => ({
    hls: engine.getConfigForHlsJs() as HlsConfig,
  }));

  // An engine binds again to the next HLS.js instance after `destroy()`, so
  // StrictMode's simulated unmount leaves it ready for the real one.
  useEffect(() => {
    engine.bindHls(() => elementRef.current?.api);
    return () => engine.destroy();
  }, [engine]);

  // The element builds HLS.js from `config` when it loads, and the element's
  // React wrapper sets `config` only in a layout effect. So the config is
  // given here, and the element, which waits for the page (see above), loads
  // here once. StrictMode attaches the ref twice to an element it keeps, and
  // a second load while the first waits to build HLS.js would build two.
  const setElement = useCallback(
    (element: HlsVideoElement | null) => {
      const previous = elementRef.current;
      elementRef.current = element;
      if (!element) {
        // The element keeps its HLS.js when React removes it, and HLS.js
        // keeps refreshing a live playlist through the engine's loader, which
        // starts the destroyed engine's core again. Without a source, the
        // element destroys its HLS.js. Only once it has left the page:
        // StrictMode detaches the ref of an element that stays.
        setTimeout(() => {
          if (previous && !previous.isConnected) {
            previous.removeAttribute("src");
          }
        });
        return;
      }
      element.config = config.hls;
      if (loadedElements.has(element)) return;
      loadedElements.add(element);
      element.load();
    },
    [config],
  );

  return (
    <div className="video-container">
      <ReactPlayer
        ref={setElement}
        src={streamUrl}
        config={config}
        // The element holds HLS.js to one fragment until `play` unless the
        // whole buffer is asked for up front.
        preload="auto"
        playing
        muted
        playsInline
        controls
        width="100%"
        height="auto"
        style={{ aspectRatio: "16 / 9" }}
      />
    </div>
  );
};

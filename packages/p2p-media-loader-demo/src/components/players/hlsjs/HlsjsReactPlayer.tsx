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

  // The element builds HLS.js from `config` when it loads, but React sets
  // its `src`, which starts the load, as it renders, and the element's React
  // wrapper sets `config` only in a layout effect: the first HLS.js is built
  // with none of the engine's loaders. So the config is given here, and an
  // element that has already built HLS.js loads again with it.
  const setElement = useCallback(
    (element: HlsVideoElement | null) => {
      elementRef.current = element;
      if (!element) return;
      element.config = config.hls;
      if (element.api) element.load();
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

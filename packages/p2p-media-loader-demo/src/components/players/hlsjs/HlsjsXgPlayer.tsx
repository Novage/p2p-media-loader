import "xgplayer/dist/index.min.css";
import { useEffect, useRef } from "react";
import Player from "xgplayer";
import HlsJsPlugin from "xgplayer-hls.js";
import { HlsJsP2PEngine } from "p2p-media-loader-hlsjs";
import { PlayerProps } from "../../../types";
import { subscribeToUiEvents } from "../utils";

/**
 * xgplayer plays HLS through HLS.js with its `xgplayer-hls.js` plugin (its
 * default `xgplayer-hls` is an engine of its own, which P2P cannot attach
 * to). The plugin constructs HLS.js from `hlsJsPlugin.hlsOpts`, where the
 * engine's loaders go, and keeps the instance as `hls`, which the engine
 * binds through a getter resolved at the first playlist load.
 */
export const HlsjsXgPlayer = ({
  streamUrl,
  coreOptions,
  onPeerConnect,
  onPeerClose,
  onChunkDownloaded,
  onChunkUploaded,
}: PlayerProps) => {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!containerRef.current) return;

    const engine = new HlsJsP2PEngine({ core: coreOptions });
    subscribeToUiEvents({
      engine,
      onPeerConnect,
      onPeerClose,
      onChunkDownloaded,
      onChunkUploaded,
    });

    const player = new Player({
      el: containerRef.current,
      url: streamUrl,
      autoplay: true,
      autoplayMuted: true,
      fluid: true,
      plugins: [HlsJsPlugin],
      hlsJsPlugin: { hlsOpts: engine.getConfigForHlsJs() },
    });
    engine.bindHls(
      () => (player.getPlugin("HlsJsPlugin") as { hls?: unknown } | null)?.hls,
    );

    return () => {
      player.destroy();
      engine.destroy();
    };
  }, [
    streamUrl,
    coreOptions,
    onPeerConnect,
    onPeerClose,
    onChunkDownloaded,
    onChunkUploaded,
  ]);

  return <div ref={containerRef} className="video-container" />;
};

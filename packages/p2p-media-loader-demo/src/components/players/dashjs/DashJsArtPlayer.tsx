import { useEffect, useRef } from "react";
import Artplayer from "artplayer";
import { MediaPlayer, type MediaPlayerClass } from "dashjs";
import { DashJsP2PEngine } from "p2p-media-loader-dashjs";
import { PlayerProps } from "../../../types";
import { subscribeToUiEvents } from "../utils";

export const DashJsArtPlayer = ({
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

    const engine = new DashJsP2PEngine({ core: coreOptions });
    subscribeToUiEvents({
      engine,
      onPeerConnect,
      onPeerClose,
      onChunkDownloaded,
      onChunkUploaded,
    });

    // ArtPlayer plays DASH through a custom type: it hands over its video
    // element, and dash.js, bound to the P2P engine before it initializes,
    // does the rest. ArtPlayer calls the custom type a tick after it is
    // made, so the cleanup can run first — StrictMode's simulated unmount
    // always does — and a dash.js player made after it would never be reset,
    // and would keep the engine's core running.
    let dashPlayer: MediaPlayerClass | undefined;
    let isDestroyed = false;
    const player = new Artplayer({
      container: containerRef.current,
      url: streamUrl,
      type: "mpd",
      autoplay: true,
      muted: true,
      customType: {
        mpd: (video, url) => {
          if (isDestroyed) return;
          dashPlayer = MediaPlayer().create();
          engine.bindPlayer(dashPlayer);
          dashPlayer.initialize(video, url, true);
        },
      },
    });

    return () => {
      isDestroyed = true;
      engine.destroy();
      dashPlayer?.reset();
      dashPlayer?.destroy();
      player.destroy();
    };
  }, [
    streamUrl,
    coreOptions,
    onPeerConnect,
    onPeerClose,
    onChunkDownloaded,
    onChunkUploaded,
  ]);

  // ArtPlayer fills its container, so the container needs a size.
  return (
    <div
      ref={containerRef}
      className="video-container"
      style={{ aspectRatio: "16 / 9" }}
    />
  );
};

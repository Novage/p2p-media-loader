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
    // does the rest.
    let dashPlayer: MediaPlayerClass | undefined;
    const player = new Artplayer({
      container: containerRef.current,
      url: streamUrl,
      type: "mpd",
      autoplay: true,
      muted: true,
      customType: {
        mpd: (video, url) => {
          dashPlayer = MediaPlayer().create();
          engine.bindPlayer(dashPlayer);
          dashPlayer.initialize(video, url, true);
        },
      },
    });

    return () => {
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

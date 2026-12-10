import { useEffect, useRef } from "react";
import Artplayer from "artplayer";
import Hls from "hls.js";
import { HlsJsP2PEngine } from "p2p-media-loader-hlsjs";
import { PlayerProps } from "../../../types";
import { subscribeToUiEvents } from "../utils";

export const HlsjsArtPlayer = ({
  streamUrl,
  coreOptions,
  onPeerConnect,
  onPeerClose,
  onChunkDownloaded,
  onChunkUploaded,
}: PlayerProps) => {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!containerRef.current || !Hls.isSupported()) return;

    const HlsWithP2P = HlsJsP2PEngine.injectMixin(Hls);
    const hls = new HlsWithP2P({
      p2p: {
        core: coreOptions,
        onHlsJsCreated(hls) {
          subscribeToUiEvents({
            engine: hls.p2pEngine,
            onPeerConnect,
            onPeerClose,
            onChunkDownloaded,
            onChunkUploaded,
          });
        },
      },
    });

    // ArtPlayer plays HLS through a custom type: it hands over its video
    // element, and HLS.js with the P2P engine does the rest.
    const player = new Artplayer({
      container: containerRef.current,
      url: streamUrl,
      type: "m3u8",
      autoplay: true,
      muted: true,
      customType: {
        m3u8: (video, url) => {
          hls.attachMedia(video);
          hls.loadSource(url);
        },
      },
    });

    return () => {
      player.destroy();
      hls.destroy();
    };
  }, [
    streamUrl,
    coreOptions,
    onPeerConnect,
    onPeerClose,
    onChunkDownloaded,
    onChunkUploaded,
  ]);

  return Hls.isSupported() ? (
    // ArtPlayer fills its container, so the container needs a size.
    <div
      ref={containerRef}
      className="video-container"
      style={{ aspectRatio: "16 / 9" }}
    />
  ) : (
    <div className="error-message">
      <h3>HLS is not supported in this browser</h3>
    </div>
  );
};

import { useEffect, useState } from 'react';
import { onYouTubeFocusBack, onYouTubeState, youtubeOpen, type YouTubeState } from '@/lib/api';
import { getFocusRegistry } from '@/lib/focus';
import { Icon } from '@/components/ui/Icon';

/**
 * YouTube tab — launches a dedicated fullscreen window running the
 * TizenTube-injected youtube.com/tv app (src/main/youtube.ts). This view is
 * the launcher: Esc at the YouTube home (or closing the window) returns
 * focus here, and the button re-opens/re-focuses the window.
 */
export function YouTube() {
  const [yt, setYt] = useState<YouTubeState>({ state: 'closed' });

  useEffect(() => {
    const unsub = onYouTubeState(setYt);
    const unsubFocus = onYouTubeFocusBack(() => getFocusRegistry().focus('nav-youtube'));
    // Selecting the tab opens the dedicated window right away.
    void youtubeOpen();
    return () => {
      unsub();
      unsubFocus();
    };
  }, []);

  return (
    <div className="yt-launcher" data-testid="yt-view">
      <div className="yt-launch-card">
        <Icon name="youtube" />
        <h2>YouTube</h2>
        <p>
          Opens in a dedicated fullscreen window — TizenTube ad-blocking,
          SponsorBlock and the YouTube TV interface.
        </p>
        <p className="yt-hint">
          {yt.state === 'error'
            ? `Last attempt failed: ${yt.detail ?? 'unknown error'}`
            : 'Press Esc on the YouTube home — or close the window — to return here.'}
        </p>
        <button className="yt-retry" data-testid="yt-launch" onClick={() => void youtubeOpen()}>
          {yt.state === 'loading' ? 'Opening…' : 'Open YouTube'}
        </button>
      </div>
    </div>
  );
}
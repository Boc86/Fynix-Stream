import { useEffect, useRef, useState } from 'react';
import {
  onYouTubeFocusBack,
  onYouTubeState,
  youtubeClose,
  youtubeOpen,
  youtubeSetBounds,
  type YouTubeBounds,
  type YouTubeState,
} from '@/lib/api';
import { getFocusRegistry } from '@/lib/focus';
import { Icon } from '@/components/ui/Icon';

/**
 * YouTube tab — a TizenTube-enhanced youtube.com/tv rendered by a
 * main-process WebContentsView positioned over this container. The renderer
 * only manages bounds + state; playback, ad-blocking and SponsorBlock
 * happen inside the view. F1/Menu hands focus back to Fynix (NavBar).
 */
export function YouTube() {
  const ref = useRef<HTMLDivElement>(null);
  const [yt, setYt] = useState<YouTubeState>({ state: 'loading' });
  const [height, setHeight] = useState('calc(100vh - 60px)');

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Fill exactly the space below the NavBar.
    const navH = document.querySelector('.navbar')?.getBoundingClientRect().height ?? 60;
    el.style.height = `calc(100vh - ${navH}px)`;
    setHeight(el.style.height);

    const rect = (): YouTubeBounds => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    };
    const report = () => void youtubeSetBounds(rect());
    void youtubeOpen(rect());
    const ro = new ResizeObserver(report);
    ro.observe(el);
    window.addEventListener('resize', report);
    const unsub = onYouTubeState(setYt);
    // Escape/Backspace at the TV root hands focus back — re-focus our nav tab
    // so D-pad/mouse control returns to Stream immediately.
    const unsubFocus = onYouTubeFocusBack(() => getFocusRegistry().focus('nav-youtube'));
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', report);
      unsub();
      unsubFocus();
      void youtubeClose();
    };
  }, []);

  const retry = () => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    void youtubeOpen({ x: r.x, y: r.y, width: r.width, height: r.height });
  };

  return (
    <div className="yt-view" ref={ref} style={{ height }} data-testid="yt-view">
      {yt.state === 'error' ? (
        <div className="yt-error" data-testid="yt-error">
          <Icon name="alert" />
          <div>
            <strong>YouTube failed to load</strong>
            <span>{yt.detail}</span>
          </div>
          <button className="yt-retry" data-testid="yt-retry" onClick={retry}>
            Retry
          </button>
        </div>
      ) : null}
      {yt.state === 'closed' ? <div className="yt-loading">Starting YouTube…</div> : null}
    </div>
  );
}
import { useCallback, useEffect, useState } from "react";

/**
 * The height from an element's top to the bottom of the viewport, for a panel that
 * fills the screen.
 *
 * Measured from the document, so the scroll position does not affect it, and again
 * on window resize and when the layout above moves. Scrolling does not re-measure.
 */
export function useViewportFillHeight({
  bottomGap = 0,
  minHeight = 0,
}: {
  /** Pixels to leave below the element — the page's own bottom padding. */
  bottomGap?: number;
  minHeight?: number;
} = {}): { attach: (el: HTMLElement | null) => void; height: number | null } {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [height, setHeight] = useState<number | null>(null);

  const measure = useCallback(
    (target: HTMLElement) => {
      const top = target.getBoundingClientRect().top + window.scrollY;
      setHeight(Math.max(minHeight, Math.round(window.innerHeight - top - bottomGap)));
    },
    [bottomGap, minHeight],
  );

  // Measured in the ref callback rather than the effect, so the first frame
  // already has the height.
  const attach = useCallback(
    (target: HTMLElement | null) => {
      setEl(target);
      if (target) measure(target);
    },
    [measure],
  );

  useEffect(() => {
    if (!el) return;
    const remeasure = () => measure(el);
    window.addEventListener("resize", remeasure);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(remeasure);
    observer?.observe(document.body);
    return () => {
      window.removeEventListener("resize", remeasure);
      observer?.disconnect();
    };
  }, [el, measure]);

  return { attach, height };
}

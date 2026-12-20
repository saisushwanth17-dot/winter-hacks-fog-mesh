import { useEffect, useState } from "react";

function prefersReducedMotion() {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Lightweight IntersectionObserver hook for one-shot scroll reveal animations.
 * Uses a callback ref so conditionally mounted tab panels are observed cleanly.
 * Falls back to immediately visible when reduced motion is enabled or
 * IntersectionObserver is unavailable (e.g., older browsers or jsdom tests).
 */
export function useScrollReveal(options = {}) {
  const { threshold = 0.08, rootMargin = "0px 0px -24px 0px" } = options;
  const [node, setNode] = useState(null);
  const [isVisible, setIsVisible] = useState(
    () =>
      prefersReducedMotion() ||
      typeof IntersectionObserver === "undefined"
  );

  useEffect(() => {
    if (isVisible || !node || typeof IntersectionObserver === "undefined") {
      return undefined;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setIsVisible(true);
          observer.disconnect();
        }
      },
      { threshold, rootMargin }
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [isVisible, node, threshold, rootMargin]);

  return [setNode, isVisible];
}

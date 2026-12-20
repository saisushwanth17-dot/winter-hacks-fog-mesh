import { useEffect, useRef } from "react";

const LOOP_DURATION_SEC = 48;
const STATIC_PHASE = 0.85;

/**
 * Generates an organic multi-directional 3D fold height in [-1, 1].
 * All phase multipliers are exact integers so the wave loops seamlessly
 * from left to right every LOOP_DURATION_SEC seconds.
 */
function sampleFold(u, v, phase, freqScale, variant) {
  if (variant === "rear") {
    return (
      Math.sin(u * Math.PI * 1.9 * freqScale - phase + v * 2.5) * 0.52 +
      Math.sin(
        u * Math.PI * 3.1 * freqScale - phase * 2 - v * 3.2 + 0.7
      ) *
        0.26 +
      Math.cos(
        u * Math.PI * 1.3 * freqScale -
          phase +
          v * 4.4 +
          Math.sin(u * Math.PI * 1.8 * freqScale + v * 1.9) * 0.45
      ) *
        0.22
    );
  }

  return (
    Math.sin(u * Math.PI * 2.2 * freqScale - phase + v * 2.9) * 0.46 +
    Math.sin(u * Math.PI * 3.6 * freqScale - phase * 2 - v * 4.1 + 1.05) *
      0.24 +
    Math.sin(
      u * Math.PI * 1.45 * freqScale -
        phase +
        v * 5.1 +
        Math.cos(u * Math.PI * 2.0 * freqScale + v * 2.15) * 0.58
    ) *
      0.34
  );
}

function drawWireframeSheet(ctx, width, height, phase, options) {
  const {
    lines,
    segments,
    yStartFrac,
    yEndFrac,
    ampFrac,
    perspectivePow,
    lineWidthBase,
    variant,
    freqScale,
    isRear,
  } = options;

  const spanY = height * (yEndFrac - yStartFrac);
  const startY = height * yStartFrac;
  const ampY = height * ampFrac;

  for (let i = 0; i < lines; i += 1) {
    const v = lines <= 1 ? 0.5 : i / (lines - 1);
    const depth = Math.pow(v, perspectivePow);
    const baseY = startY + depth * spanY;
    const localAmp = ampY * (isRear ? 0.65 + v * 0.35 : 0.62 + v * 0.56);

    // Highlight mid-ridge folds softly for layered 3D depth without harsh brightness
    const crestHighlight = Math.exp(-Math.pow((v - (isRear ? 0.46 : 0.38)) / 0.28, 2));
    const edgeFade = Math.sin(v * Math.PI);
    const accentBand = !isRear && i % 6 === 2;
    const subtleSage = !isRear && (i % 7 === 4 || (accentBand && crestHighlight > 0.35));

    let alpha;
    if (isRear) {
      alpha = 0.032 + crestHighlight * 0.052 + edgeFade * 0.018;
    } else if (subtleSage) {
      alpha = 0.072 + crestHighlight * 0.088;
    } else if (accentBand) {
      alpha = 0.068 + crestHighlight * 0.082;
    } else {
      alpha = 0.042 + crestHighlight * 0.068 + edgeFade * 0.02;
    }

    if (isRear) {
      ctx.strokeStyle = `rgba(130, 136, 134, ${alpha.toFixed(3)})`;
    } else if (subtleSage) {
      ctx.strokeStyle = `rgba(148, 178, 160, ${alpha.toFixed(3)})`;
    } else {
      const shade = Math.round(142 + crestHighlight * 34);
      ctx.strokeStyle = `rgba(${shade}, ${shade + 2}, ${shade + 1}, ${alpha.toFixed(3)})`;
    }

    ctx.lineWidth = lineWidthBase + crestHighlight * (isRear ? 0.14 : 0.26);
    ctx.beginPath();

    for (let s = 0; s <= segments; s += 1) {
      const t = s / segments;
      // Bleed beyond viewport edges so curves never detach during undulation
      const u = -0.06 + t * 1.12;
      const xBase = u * width;

      // Sweeping diagonal horizon tilt across the viewport for sculptural balance
      const sweepOffset =
        Math.sin(u * Math.PI - 0.35) * height * (isRear ? -0.055 : 0.048);

      // Gentle 3D horizontal ribbon twist
      const xWarp =
        Math.sin(v * Math.PI * 2.0 + u * Math.PI * 1.8 * freqScale - phase) *
        (isRear ? 5 : 9) *
        (0.35 + v * 0.65);

      const fold = sampleFold(u, v, phase, freqScale, variant);
      const y = baseY + sweepOffset + fold * localAmp;
      const x = xBase + xWarp;

      if (s === 0) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
    }

    ctx.stroke();
  }
}

/**
 * Continuous, lightweight 3D-inspired flowing wireframe wave background.
 * Mounted once at the app shell root so motion continues seamlessly across
 * Co-Pilot, Route, and Demo & AWS tab switches.
 */
export default function AmbientBackground() {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;

    let frameId = null;
    let cssW = window.innerWidth || 1280;
    let cssH = window.innerHeight || 720;
    let dpr = Math.min(2, window.devicePixelRatio || 1);
    let disposed = false;

    const motionQuery =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    const readEffectiveMotion = () => {
      const pref =
        typeof document !== "undefined" ? document.documentElement.dataset.motion : "system";
      if (pref === "reduce") return true;
      if (pref === "normal") return false;
      return Boolean(motionQuery?.matches);
    };
    let reducedMotion = readEffectiveMotion();

    const startTime = performance.now();

    const syncSize = () => {
      const rect = canvas.getBoundingClientRect();
      cssW = Math.max(1, rect.width || window.innerWidth || 1280);
      cssH = Math.max(1, rect.height || window.innerHeight || 720);
      dpr = Math.min(2, window.devicePixelRatio || 1);
      const targetW = Math.round(cssW * dpr);
      const targetH = Math.round(cssH * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
    };

    const drawFrame = (phase) => {
      const freqScale = cssW < 700 ? 0.72 : 1;
      const segments = Math.max(64, Math.min(130, Math.round(cssW / 12)));

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, cssW, cssH);

      // Rear wireframe sheet for soft parallax depth
      drawWireframeSheet(ctx, cssW, cssH, phase, {
        lines: 22,
        segments,
        yStartFrac: 0.24,
        yEndFrac: 0.72,
        ampFrac: cssW < 700 ? 0.068 : 0.092,
        perspectivePow: 1.08,
        lineWidthBase: 0.62,
        variant: "rear",
        freqScale,
        isRear: true,
      });

      // Foreground flowing wireframe mesh with subtle grey & sage contour highlights
      drawWireframeSheet(ctx, cssW, cssH, phase, {
        lines: 40,
        segments,
        yStartFrac: 0.3,
        yEndFrac: 0.96,
        ampFrac: cssW < 700 ? 0.088 : 0.125,
        perspectivePow: 1.18,
        lineWidthBase: 0.72,
        variant: "front",
        freqScale,
        isRear: false,
      });

      ctx.restore();
    };

    const stopLoop = () => {
      if (frameId !== null) {
        cancelAnimationFrame(frameId);
        frameId = null;
      }
    };

    const renderLoop = (now) => {
      if (disposed || reducedMotion || document.hidden) {
        frameId = null;
        return;
      }
      const elapsedSec = (now - startTime) / 1000;
      const phase = ((elapsedSec % LOOP_DURATION_SEC) / LOOP_DURATION_SEC) * Math.PI * 2;
      drawFrame(phase);
      frameId = requestAnimationFrame(renderLoop);
    };

    const startOrRenderStatic = () => {
      stopLoop();
      syncSize();
      if (reducedMotion) {
        drawFrame(STATIC_PHASE);
        return;
      }
      if (!document.hidden) {
        frameId = requestAnimationFrame(renderLoop);
      } else {
        drawFrame(STATIC_PHASE);
      }
    };

    const handleResize = () => {
      syncSize();
      if (reducedMotion || document.hidden) {
        drawFrame(STATIC_PHASE);
      }
    };

    const handleMotionChange = () => {
      reducedMotion = readEffectiveMotion();
      startOrRenderStatic();
    };

    const attrObserver =
      typeof MutationObserver !== "undefined" && typeof document !== "undefined"
        ? new MutationObserver(() => {
            const nextReduced = readEffectiveMotion();
            if (nextReduced !== reducedMotion) {
              reducedMotion = nextReduced;
              startOrRenderStatic();
            }
          })
        : null;
    if (attrObserver && typeof document !== "undefined") {
      attrObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-motion"],
      });
    }

    const handleVisibilityChange = () => {
      if (document.hidden) {
        stopLoop();
      } else {
        startOrRenderStatic();
      }
    };

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => handleResize())
        : null;
    resizeObserver?.observe(canvas);
    window.addEventListener("resize", handleResize);
    motionQuery?.addEventListener?.("change", handleMotionChange);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    startOrRenderStatic();

    return () => {
      disposed = true;
      stopLoop();
      resizeObserver?.disconnect();
      attrObserver?.disconnect();
      window.removeEventListener("resize", handleResize);
      motionQuery?.removeEventListener?.("change", handleMotionChange);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, []);

  return (
    <div className="zv-ambient-bg" aria-hidden="true">
      <canvas ref={canvasRef} className="zv-wave-canvas" />
      <div className="zv-wave-scrim" />
    </div>
  );
}

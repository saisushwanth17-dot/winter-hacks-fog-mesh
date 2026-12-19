import { useMemo } from "react";

const VIEW_W = 320;
const VIEW_H = 40;
const PAD_Y = 4;
const PLOT_H = VIEW_H - PAD_Y * 2;

function scoreToY(score) {
  const clamped = Math.max(0, Math.min(1, Number(score) || 0));
  return VIEW_H - PAD_Y - clamped * PLOT_H;
}

/**
 * Compact 40px SVG sparkline tracking live GeoHash consensus score against
 * the PATCHY_FOG (0.45) and PILEUP_RISK (0.72) hysteresis thresholds.
 */
export default function ConsensusSparkline({
  history = [],
  currentScore = 0,
  risk = "CLEAR",
  suppressed = false,
}) {
  const strokeColor =
    risk === "PILEUP_RISK"
      ? "#ef4444"
      : risk === "PATCHY_FOG" || suppressed
        ? "#f59e0b"
        : "#10b981";

  const { linePath, areaPath, lastPoint } = useMemo(() => {
    const samples =
      history.length >= 2
        ? history
        : [{ score: 0 }, { score: currentScore }];

    const count = samples.length;
    const pts = samples.map((item, idx) => {
      const x =
        count === 1 ? VIEW_W - 6 : 4 + (idx / (count - 1)) * (VIEW_W - 12);
      const y = scoreToY(item.score);
      return { x, y };
    });

    const d = pts
      .map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
      .join(" ");
    const first = pts[0];
    const last = pts[pts.length - 1];
    const area = `${d} L${last.x.toFixed(1)},${VIEW_H} L${first.x.toFixed(1)},${VIEW_H} Z`;

    return { linePath: d, areaPath: area, lastPoint: last };
  }, [history, currentScore]);

  const yPatchy = scoreToY(0.45);
  const yPileup = scoreToY(0.72);
  const formattedScore = (Number(currentScore) || 0).toFixed(2);

  return (
    <div className="consensus-sparkline-card" aria-label="Consensus score and threshold sparkline">
      <div className="sparkline-header">
        <span>CONSENSUS &amp; DECAY</span>
        <span className="sparkline-score" style={{ color: strokeColor }}>
          {formattedScore} ·{" "}
          {suppressed
            ? "1/3 SUPPRESSED"
            : risk === "PILEUP_RISK"
              ? "≥ 0.72 PILEUP"
              : risk === "PATCHY_FOG"
                ? "≥ 0.45 FOG"
                : "CLEAR"}
        </span>
      </div>

      <svg
        className="consensus-sparkline-svg"
        viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`Consensus score ${formattedScore} with 0.45 and 0.72 thresholds`}
      >
        <defs>
          <linearGradient id="consensusAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={strokeColor} stopOpacity="0.32" />
            <stop offset="100%" stopColor={strokeColor} stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {/* 0.72 PILEUP_RISK threshold */}
        <line
          x1="0"
          y1={yPileup}
          x2={VIEW_W - 24}
          y2={yPileup}
          stroke="rgba(239, 68, 68, 0.48)"
          strokeWidth="1"
          strokeDasharray="3 3"
        />
        <text
          x={VIEW_W - 2}
          y={yPileup + 3}
          textAnchor="end"
          fill="rgba(239, 68, 68, 0.78)"
          fontSize="7.5"
          fontFamily="JetBrains Mono, monospace"
        >
          0.72
        </text>

        {/* 0.45 PATCHY_FOG threshold */}
        <line
          x1="0"
          y1={yPatchy}
          x2={VIEW_W - 24}
          y2={yPatchy}
          stroke="rgba(245, 158, 11, 0.45)"
          strokeWidth="1"
          strokeDasharray="3 3"
        />
        <text
          x={VIEW_W - 2}
          y={yPatchy + 3}
          textAnchor="end"
          fill="rgba(245, 158, 11, 0.75)"
          fontSize="7.5"
          fontFamily="JetBrains Mono, monospace"
        >
          0.45
        </text>

        <path d={areaPath} fill="url(#consensusAreaGrad)" />
        <path
          d={linePath}
          fill="none"
          stroke={strokeColor}
          strokeWidth="1.75"
          strokeLinejoin="round"
          strokeLinecap="round"
        />

        <circle
          cx={lastPoint.x}
          cy={lastPoint.y}
          r="5"
          fill={strokeColor}
          fillOpacity="0.22"
        />
        <circle
          cx={lastPoint.x}
          cy={lastPoint.y}
          r="2.4"
          fill={strokeColor}
          stroke="#060709"
          strokeWidth="1"
        />
      </svg>
    </div>
  );
}

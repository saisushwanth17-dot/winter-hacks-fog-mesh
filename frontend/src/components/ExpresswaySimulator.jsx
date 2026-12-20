import { useEffect, useRef } from "react";
import { RISK_LEVELS } from "../data/demoScenarios";

const LANE_RATIOS = {
  1: 0.26,
  2: 0.5,
  3: 0.74,
};

const KM_MARKERS = [
  { label: "KM 42.0", pct: 2 },
  { label: "KM 42.5", pct: 25 },
  { label: "KM 43.0", pct: 50 },
  { label: "KM 43.5", pct: 75 },
  { label: "KM 44.0", pct: 98 },
];

const FOG_PUFFS = [
  { dx: 0.14, dy: 0.28, rx: 0.24, ry: 0.34, speed: 0.14, phase: 0.2 },
  { dx: 0.38, dy: 0.62, rx: 0.28, ry: 0.38, speed: 0.11, phase: 1.4 },
  { dx: 0.58, dy: 0.34, rx: 0.26, ry: 0.36, speed: 0.16, phase: 2.7 },
  { dx: 0.82, dy: 0.58, rx: 0.25, ry: 0.34, speed: 0.12, phase: 4.1 },
  { dx: 0.26, dy: 0.48, rx: 0.31, ry: 0.42, speed: 0.09, phase: 5.2 },
  { dx: 0.71, dy: 0.46, rx: 0.29, ry: 0.4, speed: 0.13, phase: 3.5 },
];

function getVehicleCategory(vehicle) {
  if (vehicle.state === "STOPPED") return "PARKED";
  if (vehicle.tag.includes("TRUCK") || vehicle.tag.includes("BUS")) return "TRUCK";
  if (vehicle.tag.includes("SUV")) return "SUV";
  return "CAR";
}

function getVehicleDimensions(category) {
  if (category === "TRUCK") return { w: 50, h: 19 };
  if (category === "SUV") return { w: 38, h: 17 };
  return { w: 34, h: 15 };
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawGlassPill(ctx, cx, cy, text, accentColor, bgColor = "rgba(8, 10, 14, 0.9)") {
  ctx.save();
  ctx.font = '700 10px "JetBrains Mono", monospace';
  const metrics = ctx.measureText(text);
  const padX = 10;
  const pillW = metrics.width + padX * 2;
  const pillH = 20;
  const x = Math.max(8, Math.min(ctx.canvasWidthCss - pillW - 8, cx - pillW / 2));
  const y = cy - pillH / 2;

  drawRoundedRectPath(ctx, x, y, pillW, pillH, 3);
  ctx.fillStyle = bgColor;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = accentColor;
  ctx.stroke();

  ctx.fillStyle = "#f8fafc";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + pillW / 2, y + pillH / 2 + 0.5);
  ctx.restore();
}

function drawRoadbed(ctx, w, h, sim, timeSec, visualState, reducedMotion) {
  const topEdge = 24;
  const bottomEdge = h - 24;
  const roadH = Math.max(80, bottomEdge - topEdge);

  // Obsidian expressway asphalt surface
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, "#07080c");
  bg.addColorStop(0.14, "#0d1016");
  bg.addColorStop(0.5, "#11151d");
  bg.addColorStop(0.86, "#0d1016");
  bg.addColorStop(1, "#07080c");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Subtle horizontal tire wear bands per lane
  [1, 2, 3].forEach((laneIdx) => {
    const laneY = topEdge + LANE_RATIOS[laneIdx] * roadH;
    ctx.fillStyle = "rgba(255, 255, 255, 0.015)";
    ctx.fillRect(0, laneY - 12, w, 24);
  });

  // Tactical GeoHash sector background highlights & borders (smoothly blended)
  const segs = sim.geohashSegments || [];
  segs.forEach((seg, idx) => {
    const x0 = (seg.startPct / 100) * w;
    const x1 = (seg.endPct / 100) * w;
    const segW = x1 - x0;
    const isDanger = seg.risk === "PILEUP_RISK";
    const isAmber = seg.risk === "PATCHY_FOG";
    const riskWeight = visualState.sectorRisk[seg.id] ?? (isDanger || isAmber ? 1 : 0);
    const pileupMix = visualState.sectorPileup[seg.id] ?? (isDanger ? 1 : 0);
    const selectMix = visualState.sectorSelected[seg.id] ?? 0;

    if (riskWeight > 0.01) {
      const r = Math.round(245 + (239 - 245) * pileupMix);
      const g = Math.round(158 + (68 - 158) * pileupMix);
      const b = Math.round(11 + (68 - 11) * pileupMix);
      const peakAlpha = (0.07 + 0.05 * pileupMix) * riskWeight;
      const edgeAlpha = 0.03 * riskWeight;
      const tint = ctx.createLinearGradient(x0, topEdge, x0, bottomEdge);
      tint.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${edgeAlpha.toFixed(3)})`);
      tint.addColorStop(0.5, `rgba(${r}, ${g}, ${b}, ${peakAlpha.toFixed(3)})`);
      tint.addColorStop(1, `rgba(${r}, ${g}, ${b}, ${edgeAlpha.toFixed(3)})`);
      ctx.fillStyle = tint;
      ctx.fillRect(x0, topEdge, segW, roadH);
    }

    // Subtle smooth highlight on the GeoHash cell containing the selected vehicle
    if (selectMix > 0.01) {
      ctx.save();
      ctx.fillStyle = `rgba(248, 250, 252, ${(0.035 * selectMix).toFixed(3)})`;
      ctx.fillRect(x0, topEdge, segW, roadH);
      ctx.fillStyle = `rgba(248, 250, 252, ${(0.28 * selectMix).toFixed(3)})`;
      ctx.fillRect(x0, topEdge + 1, segW, 1.5);
      ctx.restore();
    }

    if (idx > 0) {
      ctx.save();
      ctx.strokeStyle = isDanger
        ? "rgba(239, 68, 68, 0.34)"
        : isAmber
          ? "rgba(245, 158, 11, 0.28)"
          : "rgba(255, 255, 255, 0.08)";
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(x0, topEdge);
      ctx.lineTo(x0, bottomEdge);
      ctx.stroke();
      ctx.restore();
    }

    // Compact GeoHash column pill top-right inside corridor
    const badgeText = `#${seg.id} · ${seg.vehicleCount ?? 0}`;
    ctx.save();
    ctx.font = '600 9px "JetBrains Mono", monospace';
    const textW = ctx.measureText(badgeText).width + 10;
    const bx = x1 - textW - 8;
    const by = topEdge + 6;
    drawRoundedRectPath(ctx, bx, by, textW, 15, 2);
    ctx.fillStyle = "rgba(8, 10, 14, 0.8)";
    ctx.fill();
    ctx.strokeStyle = isDanger
      ? "rgba(239, 68, 68, 0.5)"
      : selectMix > 0.25
        ? `rgba(248, 250, 252, ${(0.18 + 0.34 * selectMix).toFixed(3)})`
        : "rgba(255, 255, 255, 0.11)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = isDanger ? "#fca5a5" : selectMix > 0.5 ? "#f8fafc" : "#94a3b8";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(badgeText, bx + textW / 2, by + 8);
    ctx.restore();
  });

  // Soft overhead luminaire pools along ONLY top median and bottom shoulder (no vertical stripes across road)
  [0.125, 0.375, 0.625, 0.875].forEach((pct) => {
    const lx = pct * w;
    const topGlow = ctx.createRadialGradient(lx, topEdge, 2, lx, topEdge + 10, 62);
    topGlow.addColorStop(0, "rgba(248, 250, 252, 0.09)");
    topGlow.addColorStop(1, "rgba(248, 250, 252, 0)");
    ctx.fillStyle = topGlow;
    ctx.fillRect(lx - 64, topEdge, 128, 64);

    const botGlow = ctx.createRadialGradient(lx, bottomEdge, 2, lx, bottomEdge - 10, 56);
    botGlow.addColorStop(0, "rgba(251, 191, 36, 0.05)");
    botGlow.addColorStop(1, "rgba(251, 191, 36, 0)");
    ctx.fillStyle = botGlow;
    ctx.fillRect(lx - 60, bottomEdge - 58, 120, 58);
  });

  // Median amber barrier + shoulder line
  ctx.strokeStyle = "rgba(245, 158, 11, 0.52)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(0, topEdge);
  ctx.lineTo(w, topEdge);
  ctx.stroke();

  ctx.strokeStyle = "rgba(148, 163, 184, 0.28)";
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.moveTo(0, bottomEdge);
  ctx.lineTo(w, bottomEdge);
  ctx.stroke();

  // Animated dashed lane markings between L1/L2 and L2/L3
  const hasMotion =
    !reducedMotion &&
    (sim.vehicles || []).some((v) => (v.effectiveSpeedKmh ?? v.speedKmh) > 0);
  const dashDrift = hasMotion ? (timeSec * 36) % 36 : 0;
  ctx.save();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.19)";
  ctx.lineWidth = 1.5;
  ctx.setLineDash([16, 20]);
  ctx.lineDashOffset = -dashDrift;
  [0.38, 0.62].forEach((dividerRatio) => {
    const dy = topEdge + dividerRatio * roadH;
    ctx.beginPath();
    ctx.moveTo(0, dy);
    ctx.lineTo(w, dy);
    ctx.stroke();
  });
  ctx.restore();

  // Lane labels L1 / L2 / L3 + subtle direction arrows
  ctx.save();
  ctx.font = '600 9px "JetBrains Mono", monospace';
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  [1, 2, 3].forEach((laneIdx) => {
    const ly = topEdge + LANE_RATIOS[laneIdx] * roadH;
    ctx.fillStyle = "rgba(148, 163, 184, 0.68)";
    ctx.fillText(`L${laneIdx}`, 10, ly);

    ctx.fillStyle = "rgba(148, 163, 184, 0.16)";
    ctx.fillText("›  ›  ›", w * 0.19, ly);
    ctx.fillText("›  ›  ›", w * 0.67, ly);
  });

  // Top & Bottom edge corridor metadata
  ctx.font = '600 8.5px "JetBrains Mono", monospace';
  ctx.fillStyle = "rgba(148, 163, 184, 0.72)";
  ctx.fillText("MEDIAN BARRIER", 10, 12);
  ctx.textAlign = "right";
  ctx.fillText("NORTHBOUND › › ›", w - 10, 12);

  ctx.textAlign = "left";
  ctx.fillStyle = "rgba(148, 163, 184, 0.62)";
  ctx.fillText("EMERGENCY SHOULDER", 10, h - 11);
  ctx.textAlign = "right";
  ctx.fillText("YAMUNA EXPRESSWAY", w - 10, h - 11);

  // KM ruler marks above bottom edge
  KM_MARKERS.forEach((m) => {
    const mx = (m.pct / 100) * w;
    ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(mx, bottomEdge - 5);
    ctx.lineTo(mx, bottomEdge);
    ctx.stroke();

    ctx.fillStyle = "rgba(148, 163, 184, 0.56)";
    ctx.textAlign = m.pct < 5 ? "left" : m.pct > 95 ? "right" : "center";
    ctx.fillText(m.label, m.pct < 5 ? mx + 2 : m.pct > 95 ? mx - 2 : mx, bottomEdge - 11);
  });
  ctx.restore();

  return { topEdge, bottomEdge, roadH };
}

function drawVolumetricFog(ctx, w, topEdge, roadH, sim, timeSec, points, visualState, reducedMotion) {
  const { fogZones = [], risk, visibilityMeters } = sim;
  const fogAlpha = visualState.fogIntensity;
  if (fogAlpha <= 0.01 && !fogZones.length && risk === "CLEAR") return;

  const isPileup = risk === "PILEUP_RISK";
  const zones = fogZones.length
    ? fogZones
    : [{ startPct: 25, widthPct: 50, intensity: isPileup ? "black" : "patchy" }];

  zones.forEach((zone) => {
    const zx = (zone.startPct / 100) * w;
    const zw = (zone.widthPct / 100) * w;

    // Dense drifting volumetric black-fog clouds (smoothly faded without delaying alert pill)
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, fogAlpha));
    ctx.beginPath();
    ctx.rect(Math.max(0, zx - 30), topEdge, zw + 60, roadH);
    ctx.clip();

    // Base obsidian shroud + crimson/amber fog depth
    const baseGrad = ctx.createLinearGradient(zx, topEdge, zx + zw, topEdge);
    baseGrad.addColorStop(0, "rgba(7, 8, 11, 0)");
    baseGrad.addColorStop(0.18, isPileup ? "rgba(16, 8, 10, 0.68)" : "rgba(18, 14, 10, 0.5)");
    baseGrad.addColorStop(0.5, isPileup ? "rgba(14, 6, 8, 0.78)" : "rgba(16, 13, 10, 0.58)");
    baseGrad.addColorStop(0.82, isPileup ? "rgba(16, 8, 10, 0.66)" : "rgba(18, 14, 10, 0.48)");
    baseGrad.addColorStop(1, "rgba(7, 8, 11, 0)");
    ctx.fillStyle = baseGrad;
    ctx.fillRect(zx - 30, topEdge, zw + 60, roadH);

    // Drifting multi-layered fog banks (static when reduced motion is active)
    FOG_PUFFS.forEach((puff, idx) => {
      const drift = reducedMotion
        ? 0
        : Math.sin(timeSec * puff.speed * 2 + puff.phase) * (zw * 0.14);
      const px = zx + puff.dx * zw + drift;
      const py = topEdge + puff.dy * roadH;
      const r = Math.max(zw * puff.rx, roadH * puff.ry);
      const cloud = ctx.createRadialGradient(px, py, r * 0.08, px, py, r);
      const isWarmEdge = idx % 2 === 0;
      if (isPileup) {
        cloud.addColorStop(0, isWarmEdge ? "rgba(28, 10, 12, 0.54)" : "rgba(9, 10, 14, 0.62)");
        cloud.addColorStop(0.55, isWarmEdge ? "rgba(185, 28, 28, 0.12)" : "rgba(15, 18, 24, 0.34)");
        cloud.addColorStop(1, "rgba(7, 8, 11, 0)");
      } else {
        cloud.addColorStop(0, "rgba(24, 19, 12, 0.48)");
        cloud.addColorStop(0.55, "rgba(217, 119, 6, 0.1)");
        cloud.addColorStop(1, "rgba(7, 8, 11, 0)");
      }
      ctx.fillStyle = cloud;
      ctx.fillRect(px - r, py - r, r * 2, r * 2);
    });

    ctx.restore();

    // Expanding Crimson Radar Sweep Ring inside PILEUP_RISK convoy centroid
    if (isPileup && !reducedMotion) {
      const targetPts = points.filter((p) => p.vehicle.isConvoy);
      const center = targetPts.length
        ? targetPts.reduce(
            (acc, p) => ({ x: acc.x + p.x / targetPts.length, y: acc.y + p.y / targetPts.length }),
            { x: 0, y: 0 }
          )
        : { x: zx + zw * 0.48, y: topEdge + roadH * 0.5 };

      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, fogAlpha));
      [0, 0.5].forEach((offset) => {
        const phase = (timeSec * 0.48 + offset) % 1;
        const radius = 24 + phase * Math.min(zw * 0.55, roadH * 0.78);
        const alpha = (1 - phase) * 0.52;
        ctx.strokeStyle = `rgba(239, 68, 68, ${alpha.toFixed(3)})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(center.x, center.y, radius, 0, Math.PI * 2);
        ctx.stroke();
      });

      // Subtle spinning LiDAR sweep sector
      const sweepAngle = timeSec * 1.45;
      ctx.translate(center.x, center.y);
      ctx.rotate(sweepAngle);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, 88, 0, 0.55);
      ctx.closePath();
      ctx.fillStyle = "rgba(239, 68, 68, 0.08)";
      ctx.fill();
      ctx.restore();
    }

    // Immediate crisp warning pill (never delayed for fog fade animation)
    if (risk !== "CLEAR") {
      const tagText = isPileup
        ? `● BLACK-FOG BANK · ${visibilityMeters}m VISIBILITY · PILEUP RISK`
        : `● PATCHY FOG POCKET · ${visibilityMeters}m VISIBILITY · CAUTION`;
      drawGlassPill(
        ctx,
        zx + zw * 0.5,
        topEdge + 34,
        tagText,
        isPileup ? "rgba(239, 68, 68, 0.65)" : "rgba(245, 158, 11, 0.62)",
        "rgba(10, 11, 15, 0.92)"
      );
    }
  });
}

function drawV2XMesh(ctx, points, risk, timeSec) {
  const candidates = points.filter(
    (p) => p.vehicle.isConvoy || (points.length >= 2 && p.vehicle.geohash === "ttnf8v")
  );
  if (candidates.length < 2) return;

  const isPileup = risk === "PILEUP_RISK";
  const strokeMain = isPileup ? "rgba(239, 68, 68, 0.55)" : "rgba(56, 189, 248, 0.45)";
  const packetColor = isPileup ? "#fca5a5" : "#67e8f9";

  // Connect ordered convoy chain with curved telemetry links and animated V2X packets
  const ordered = [...candidates].sort((a, b) => a.x - b.x);
  ctx.save();
  for (let i = 0; i < ordered.length - 1; i += 1) {
    const a = ordered[i];
    const b = ordered[i + 1];
    const mx = (a.x + b.x) / 2;
    const archOffset = i % 2 === 0 ? -18 : 18;
    const cy = (a.y + b.y) / 2 + archOffset;

    ctx.strokeStyle = strokeMain;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.quadraticCurveTo(mx, cy, b.x, b.y);
    ctx.stroke();

    // Moving V2X telemetry packet gliding along curve
    const t = (timeSec * 1.15 + i * 0.33) % 1;
    const inv = 1 - t;
    const px = inv * inv * a.x + 2 * inv * t * mx + t * t * b.x;
    const py = inv * inv * a.y + 2 * inv * t * cy + t * t * b.y;

    ctx.setLineDash([]);
    ctx.fillStyle = packetColor;
    ctx.beginPath();
    ctx.arc(px, py, 2.3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawBrakeAndMotionTrails(ctx, point, mapPosToXY) {
  const { vehicle } = point;
  const trail = vehicle.trail || [];
  if (trail.length < 2) return;

  const isHardBraking = (vehicle.brakingIntensity || 0) > 0.25;
  const { h } = getVehicleDimensions(getVehicleCategory(vehicle));
  const halfTrack = h * 0.31;

  ctx.save();
  for (let i = 1; i < trail.length; i += 1) {
    const prev = trail[i - 1];
    const curr = trail[i];
    if (curr.position - prev.position < -20) continue; // wrap gap guard

    const p1 = mapPosToXY(prev.position, prev.lane);
    const p2 = mapPosToXY(curr.position, curr.lane);
    const life = Math.max(0, 1 - curr.age / 0.78);
    if (life <= 0) continue;

    const brakeStrength = Math.max(curr.intensity || 0.16, isHardBraking ? 0.55 : 0.12);
    if (isHardBraking || (curr.intensity || 0) > 0.28) {
      // Glowing dual crimson tail-lamp streaks during deceleration
      ctx.strokeStyle = `rgba(239, 68, 68, ${(life * brakeStrength * 0.78).toFixed(3)})`;
      ctx.lineWidth = 2.6;
      [-halfTrack, halfTrack].forEach((offsetY) => {
        ctx.beginPath();
        ctx.moveTo(p1.x - 10, p1.y + offsetY);
        ctx.lineTo(p2.x - 10, p2.y + offsetY);
        ctx.stroke();
      });

      ctx.strokeStyle = `rgba(248, 113, 113, ${(life * brakeStrength * 0.24).toFixed(3)})`;
      ctx.lineWidth = 6.5;
      ctx.beginPath();
      ctx.moveTo(p1.x - 12, p1.y);
      ctx.lineTo(p2.x - 12, p2.y);
      ctx.stroke();
    } else {
      // Crisp cool-silver whisper slipstream in clear cruise
      ctx.strokeStyle = `rgba(226, 232, 240, ${(life * 0.14).toFixed(3)})`;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(p1.x - 12, p1.y);
      ctx.lineTo(p2.x - 12, p2.y);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawVehicleNode(
  ctx,
  point,
  sim,
  timeSec,
  selectionAlpha,
  hoverAlpha,
  reducedMotion
) {
  const { vehicle, x, y } = point;
  const category = getVehicleCategory(vehicle);
  const { w, h } = getVehicleDimensions(category);
  const isParked = category === "PARKED";
  const isConvoy = Boolean(vehicle.isConvoy);
  const isSelected = selectionAlpha > 0.55;
  const speed = Math.round(vehicle.effectiveSpeedKmh ?? vehicle.speedKmh ?? 0);
  const brakeIntensity = vehicle.brakingIntensity || 0;
  const isBraking = brakeIntensity > 0.25 || (sim.risk === "PILEUP_RISK" && isConvoy);

  // Volumetric white/warm-fog headlight cone
  const coneLen = isParked ? 30 : sim.risk === "PILEUP_RISK" ? 42 : 68;
  const coneSpread = isParked ? 10 : sim.risk === "PILEUP_RISK" ? 20 : 15;
  ctx.save();
  const frontX = x + w / 2 - 2;
  const coneGrad = ctx.createLinearGradient(frontX, y, frontX + coneLen, y);
  coneGrad.addColorStop(0, isParked ? "rgba(251, 191, 36, 0.22)" : "rgba(248, 250, 252, 0.28)");
  coneGrad.addColorStop(1, "rgba(248, 250, 252, 0)");
  ctx.fillStyle = coneGrad;
  ctx.beginPath();
  ctx.moveTo(frontX, y - h * 0.34);
  ctx.lineTo(frontX + coneLen, y - coneSpread);
  ctx.lineTo(frontX + coneLen, y + coneSpread);
  ctx.lineTo(frontX, y + h * 0.34);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Glowing crimson rear brake-light bloom
  if (isBraking || isParked) {
    const rearX = x - w / 2 + 1;
    const bloomRadius = isBraking ? 14 + brakeIntensity * 10 : 11;
    [-h * 0.31, h * 0.31].forEach((offsetY) => {
      const glow = ctx.createRadialGradient(rearX, y + offsetY, 1, rearX, y + offsetY, bloomRadius);
      glow.addColorStop(0, isParked ? "rgba(245, 158, 11, 0.85)" : "rgba(239, 68, 68, 0.92)");
      glow.addColorStop(0.45, isParked ? "rgba(245, 158, 11, 0.32)" : "rgba(239, 68, 68, 0.4)");
      glow.addColorStop(1, "rgba(239, 68, 68, 0)");
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(rearX, y + offsetY, bloomRadius, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  // Vehicle chassis
  const left = x - w / 2;
  const top = y - h / 2;
  const hullFill = isParked ? "#2c200d" : isConvoy ? "#2a1216" : "#181d25";
  const hullStroke = isParked ? "#f59e0b" : isConvoy ? "#ef4444" : "#e2e8f0";

  drawRoundedRectPath(ctx, left, top, w, h, category === "TRUCK" ? 3 : 6);
  ctx.fillStyle = hullFill;
  ctx.fill();
  ctx.lineWidth = 1.3 + selectionAlpha * 0.5;
  ctx.strokeStyle = hullStroke;
  ctx.stroke();

  if (category === "TRUCK") {
    // Cab / cargo trailer separation & windshield
    const splitX = left + w * 0.68;
    ctx.strokeStyle = hullStroke;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(splitX, top + 2);
    ctx.lineTo(splitX, top + h - 2);
    ctx.stroke();

    drawRoundedRectPath(ctx, splitX + 4, top + 3.5, 6, h - 7, 1.5);
    ctx.fillStyle = "#07090d";
    ctx.fill();
  } else {
    // Wraparound windshield & roof cabin
    drawRoundedRectPath(ctx, left + w * 0.28, top + 3.2, w * 0.46, h - 6.4, 3);
    ctx.fillStyle = "#06080c";
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.25)";
    ctx.lineWidth = 0.8;
    ctx.stroke();
  }

  // Tail & head lamps
  ctx.fillStyle = isBraking ? "#ff3b30" : "#b91c1c";
  ctx.fillRect(left + 0.8, top + 3, 2.2, 3.6);
  ctx.fillRect(left + 0.8, top + h - 6.6, 2.2, 3.6);

  const hazardOn = reducedMotion ? true : Math.sin(timeSec * 4.5) > 0;
  ctx.fillStyle = isParked
    ? hazardOn
      ? "#fbbf24"
      : "#92400e"
    : "#f8fafc";
  ctx.fillRect(left + w - 2.8, top + 3, 2.2, 3.6);
  ctx.fillRect(left + w - 2.8, top + h - 6.6, 2.2, 3.6);

  // Smoothly eased Selected / Hovered Waymo-style corner lock brackets
  const bracketAlpha = Math.max(selectionAlpha, hoverAlpha * 0.55);
  if (bracketAlpha > 0.02) {
    const pad = 12 - selectionAlpha * 5 - (1 - selectionAlpha) * hoverAlpha * 2;
    const bx = left - pad;
    const by = top - pad;
    const bw = w + pad * 2;
    const bh = h + pad * 2;
    const corner = 6;

    ctx.save();
    ctx.strokeStyle = `rgba(248, 250, 252, ${bracketAlpha.toFixed(3)})`;
    ctx.lineWidth = 1 + selectionAlpha * 0.5;
    ctx.beginPath();
    // Top-left
    ctx.moveTo(bx, by + corner);
    ctx.lineTo(bx, by);
    ctx.lineTo(bx + corner, by);
    // Top-right
    ctx.moveTo(bx + bw - corner, by);
    ctx.lineTo(bx + bw, by);
    ctx.lineTo(bx + bw, by + corner);
    // Bottom-right
    ctx.moveTo(bx + bw, by + bh - corner);
    ctx.lineTo(bx + bw, by + bh);
    ctx.lineTo(bx + bw - corner, by + bh);
    // Bottom-left
    ctx.moveTo(bx + corner, by + bh);
    ctx.lineTo(bx, by + bh);
    ctx.lineTo(bx, by + bh - corner);
    ctx.stroke();
    ctx.restore();
  }

  // False-positive inspection reticle around lone parked vehicle
  if (isParked && sim.falsePositiveSuppressed) {
    const ringRadius = 29;
    ctx.save();
    if (!reducedMotion) {
      const sonarPhase = (timeSec * 0.65) % 1;
      ctx.strokeStyle = `rgba(245, 158, 11, ${(0.5 * (1 - sonarPhase)).toFixed(3)})`;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(x, y, 22 + sonarPhase * 22, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Segmented amber reticle (calm static alignment under reduced motion)
    ctx.translate(x, y);
    if (!reducedMotion) {
      ctx.rotate(timeSec * 0.75);
    }
    ctx.strokeStyle = "rgba(245, 158, 11, 0.88)";
    ctx.lineWidth = 1.5;
    for (let seg = 0; seg < 4; seg += 1) {
      const a0 = seg * (Math.PI / 2) + 0.16;
      ctx.beginPath();
      ctx.arc(0, 0, ringRadius, a0, a0 + Math.PI / 2 - 0.34);
      ctx.stroke();
    }
    ctx.restore();

    drawGlassPill(
      ctx,
      x,
      y - 36,
      "1/3 VEHICLES · FALSE POSITIVE REJECTED",
      "rgba(245, 158, 11, 0.78)",
      "rgba(24, 17, 7, 0.92)"
    );
  }

  // Crisp vehicle ID & speed label
  const subLabel = isParked
    ? sim.falsePositiveSuppressed
      ? "STOPPED · SUPPRESSED"
      : "STOPPED"
    : isBraking
      ? `${speed} km/h · BRK`
      : `${speed} km/h`;
  const tagText = `${vehicle.id}  ${subLabel}`;

  ctx.save();
  ctx.font = '600 9px "JetBrains Mono", monospace';
  const tw = ctx.measureText(tagText).width + 10;
  const tx = Math.max(8, Math.min(ctx.canvasWidthCss - tw - 8, x - tw / 2));
  const ty = y + h / 2 + 7;
  drawRoundedRectPath(ctx, tx, ty, tw, 15, 2);
  ctx.fillStyle = "rgba(6, 7, 9, 0.88)";
  ctx.fill();
  ctx.strokeStyle = isSelected
    ? "#f8fafc"
    : isParked
      ? "rgba(245, 158, 11, 0.55)"
      : isBraking
        ? "rgba(239, 68, 68, 0.5)"
        : "rgba(255, 255, 255, 0.16)";
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = isParked ? "#fcd34d" : isBraking ? "#fecaca" : "#e2e8f0";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(tagText, tx + tw / 2, ty + 8);
  ctx.restore();

  return {
    id: vehicle.id,
    x1: left - 12,
    y1: top - 12,
    x2: left + w + 12,
    y2: top + h + 22,
  };
}

export default function ExpresswaySimulator({ simulation, onSelectVehicle }) {
  const {
    risk,
    vehicles,
    selectedVehicleId,
    geohashSegments,
  } = simulation;

  const canvasRef = useRef(null);
  const simRef = useRef(simulation);
  const hoveredVehicleIdRef = useRef(null);
  const hitBoxesRef = useRef([]);

  useEffect(() => {
    simRef.current = simulation;
  }, [simulation]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;

    let frameId = null;
    let cssW = canvas.clientWidth || 720;
    let cssH = canvas.clientHeight || 300;
    const startMs = performance.now();
    let lastFrameMs = startMs;

    const motionQuery =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    let reducedMotion = Boolean(motionQuery?.matches);
    const handleMotionChange = (event) => {
      reducedMotion = Boolean(event.matches);
    };
    motionQuery?.addEventListener?.("change", handleMotionChange);

    // Smooth visual blend state (purely cosmetic — never delays alert text or telemetry)
    const visualState = {
      fogIntensity: simRef.current?.risk === "CLEAR" ? 0 : 1,
      sectorRisk: {},
      sectorPileup: {},
      sectorSelected: {},
      vehicleSelect: {},
      vehicleHover: {},
    };

    const easeValue = (curr, target, speed, dt) => {
      if (reducedMotion) return target;
      const factor = 1 - Math.exp(-speed * dt);
      const next = curr + (target - curr) * factor;
      return Math.abs(target - next) < 0.004 ? target : next;
    };

    const syncCanvasSize = () => {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      cssW = rect.width;
      cssH = rect.height;
      const dpr = Math.min(2.5, window.devicePixelRatio || 1);
      const targetW = Math.round(cssW * dpr);
      const targetH = Math.round(cssH * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
    };

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => syncCanvasSize())
        : null;
    resizeObserver?.observe(canvas);
    syncCanvasSize();

    const renderFrame = (now) => {
      syncCanvasSize();
      const dt = Math.min(0.08, Math.max(0.004, (now - lastFrameMs) / 1000));
      lastFrameMs = now;
      const dpr = Math.min(2.5, window.devicePixelRatio || 1);
      const timeSec = (now - startMs) / 1000;
      const sim = simRef.current;

      // Update smoothed visual weights
      const fogTarget = sim.risk === "CLEAR" && !(sim.fogZones || []).length ? 0 : 1;
      visualState.fogIntensity = easeValue(visualState.fogIntensity, fogTarget, 7, dt);

      const selectedVehicle =
        (sim.vehicles || []).find((v) => v.id === sim.selectedVehicleId) ||
        sim.vehicles?.[0] ||
        null;

      (sim.geohashSegments || []).forEach((seg) => {
        const isHazard = seg.risk === "PATCHY_FOG" || seg.risk === "PILEUP_RISK";
        const isPileup = seg.risk === "PILEUP_RISK";
        const isSelectedSeg = selectedVehicle?.geohash === seg.id;
        visualState.sectorRisk[seg.id] = easeValue(
          visualState.sectorRisk[seg.id] ?? (isHazard ? 1 : 0),
          isHazard ? 1 : 0,
          8,
          dt
        );
        visualState.sectorPileup[seg.id] = easeValue(
          visualState.sectorPileup[seg.id] ?? (isPileup ? 1 : 0),
          isPileup ? 1 : 0,
          8,
          dt
        );
        visualState.sectorSelected[seg.id] = easeValue(
          visualState.sectorSelected[seg.id] ?? (isSelectedSeg ? 1 : 0),
          isSelectedSeg ? 1 : 0,
          10,
          dt
        );
      });

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.canvasWidthCss = cssW;

      const { topEdge, roadH } = drawRoadbed(
        ctx,
        cssW,
        cssH,
        sim,
        timeSec,
        visualState,
        reducedMotion
      );

      const mapPosToXY = (posPct, laneIdx) => ({
        x: (posPct / 100) * cssW,
        y: topEdge + (LANE_RATIOS[laneIdx] || 0.5) * roadH,
      });

      const points = (sim.vehicles || []).map((vehicle) => {
        const coords = mapPosToXY(vehicle.position, vehicle.lane);
        return { vehicle, x: coords.x, y: coords.y };
      });

      // Layer 1: Volumetric drifting fog clouds + radar sweep
      drawVolumetricFog(
        ctx,
        cssW,
        topEdge,
        roadH,
        sim,
        timeSec,
        points,
        visualState,
        reducedMotion
      );

      // Layer 2: Inter-vehicle V2X mesh telemetry arcs
      drawV2XMesh(ctx, points, sim.risk, reducedMotion ? 0 : timeSec);

      // Layer 3: Motion & crimson hard-braking light trails
      points.forEach((pt) => drawBrakeAndMotionTrails(ctx, pt, mapPosToXY));

      // Layer 4: Vehicles, headlight cones, brake blooms, eased reticles & hitboxes
      const boxes = [];
      points.forEach((pt) => {
        const id = pt.vehicle.id;
        const selTarget = id === sim.selectedVehicleId ? 1 : 0;
        const hovTarget = id === hoveredVehicleIdRef.current ? 1 : 0;
        const selAlpha = easeValue(visualState.vehicleSelect[id] ?? selTarget, selTarget, 12, dt);
        const hovAlpha = easeValue(visualState.vehicleHover[id] ?? hovTarget, hovTarget, 14, dt);
        visualState.vehicleSelect[id] = selAlpha;
        visualState.vehicleHover[id] = hovAlpha;

        const box = drawVehicleNode(
          ctx,
          pt,
          sim,
          timeSec,
          selAlpha,
          hovAlpha,
          reducedMotion
        );
        boxes.push(box);
      });
      hitBoxesRef.current = boxes;

      ctx.restore();
      frameId = requestAnimationFrame(renderFrame);
    };

    frameId = requestAnimationFrame(renderFrame);

    return () => {
      if (frameId) cancelAnimationFrame(frameId);
      resizeObserver?.disconnect();
      motionQuery?.removeEventListener?.("change", handleMotionChange);
    };
  }, []);

  const findHitVehicle = (clientX, clientY) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    for (let i = hitBoxesRef.current.length - 1; i >= 0; i -= 1) {
      const box = hitBoxesRef.current[i];
      if (x >= box.x1 && x <= box.x2 && y >= box.y1 && y <= box.y2) {
        return box.id;
      }
    }
    return null;
  };

  const handleCanvasClick = (event) => {
    const hitId = findHitVehicle(event.clientX, event.clientY);
    if (hitId) {
      onSelectVehicle(hitId);
    }
  };

  const handleCanvasMouseMove = (event) => {
    const hitId = findHitVehicle(event.clientX, event.clientY);
    hoveredVehicleIdRef.current = hitId;
    if (canvasRef.current) {
      canvasRef.current.style.cursor = hitId ? "pointer" : "default";
    }
  };

  const handleCanvasMouseLeave = () => {
    hoveredVehicleIdRef.current = null;
    if (canvasRef.current) {
      canvasRef.current.style.cursor = "default";
    }
  };

  const selectedVehicle =
    vehicles.find((v) => v.id === selectedVehicleId) || vehicles[0] || null;

  return (
    <div
      className={`expressway-map ${
        risk === "PILEUP_RISK"
          ? "fog-active"
          : risk === "PATCHY_FOG"
            ? "patchy-active"
            : "clear-active"
      }`}
    >
      {/* CONTINUOUS GEOSPATIAL GEOHASH TELEMETRY STRIP */}
      <div
        className="geohash-strip"
        aria-label="Continuous GeoHash corridor telemetry strip"
      >
        {geohashSegments.map((segment) => {
          const segRisk = RISK_LEVELS[segment.risk] || RISK_LEVELS.CLEAR;
          const isAffected =
            segment.risk === "PILEUP_RISK" || segment.risk === "PATCHY_FOG";
          const containsSelected = selectedVehicle?.geohash === segment.id;
          const hasConsensusScore =
            typeof segment.consensusScore === "number" &&
            !Number.isNaN(segment.consensusScore);

          return (
            <div
              key={segment.id}
              className={`geohash-cell ${
                segment.risk === "PILEUP_RISK"
                  ? "geohash-danger"
                  : segment.risk === "PATCHY_FOG"
                    ? "geohash-amber"
                    : "geohash-clear"
              } ${containsSelected ? "geohash-selected-node" : ""}`}
            >
              <div className="geohash-head">
                <span className="geohash-id-wrap">
                  <i
                    className="geohash-dot"
                    style={{
                      backgroundColor: isAffected ? segRisk.color : "#10B981",
                    }}
                  />
                  <code>#{segment.id}</code>
                </span>
                <span
                  className="geohash-risk-label"
                  style={{
                    color: isAffected ? segRisk.color : "#A1A1AA",
                  }}
                >
                  {segment.risk}
                </span>
              </div>

              <div className="geohash-meta">
                <span>VIS {segment.visibilityMeters}m</span>
                <span>{segment.vehicleCount} VEH</span>
                {hasConsensusScore && (
                  <span>CONS {Math.round(segment.consensusScore * 100)}%</span>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* HIDPI 60FPS CANVAS EXPRESSWAY DIGITAL TWIN */}
      <div
        className={`highway highway-${risk.toLowerCase()}`}
        role="region"
        aria-label="Multi-lane expressway digital twin"
      >
        <canvas
          ref={canvasRef}
          className="expressway-canvas"
          onClick={handleCanvasClick}
          onMouseMove={handleCanvasMouseMove}
          onMouseLeave={handleCanvasMouseLeave}
        />
      </div>

      {/* INLINE SELECTED NODE TELEMETRY BAR */}
      {selectedVehicle && (
        <div className="selected-node-panel" aria-label="Selected Node panel">
          <div className="selected-node-header">
            <span className="eyebrow">NODE TELEMETRY</span>
            <div className="node-quick-select">
              {vehicles.map((vehicle) => (
                <button
                  key={vehicle.id}
                  type="button"
                  className={`node-chip ${
                    selectedVehicle.id === vehicle.id ? "active" : ""
                  }`}
                  onClick={() => onSelectVehicle(vehicle.id)}
                >
                  {vehicle.id}
                </button>
              ))}
            </div>
          </div>

          <div
            key={selectedVehicle.id}
            className="vehicle-telemetry-bar telemetry-refresh"
          >
            <div className="telemetry-item">
              <span>VEHICLE ID</span>
              <strong>{selectedVehicle.id}</strong>
            </div>
            <div className="telemetry-item">
              <span>VEHICLE TYPE</span>
              <strong>{selectedVehicle.tag}</strong>
            </div>
            <div className="telemetry-item">
              <span>LANE</span>
              <strong>LANE 0{selectedVehicle.lane}</strong>
            </div>
            <div className="telemetry-item">
              <span>CURRENT SPEED</span>
              <strong>
                {Math.round(
                  selectedVehicle.effectiveSpeedKmh ?? selectedVehicle.speedKmh
                )}{" "}
                km/h
              </strong>
            </div>
            <div className="telemetry-item">
              <span>GEOHASH CELL</span>
              <code>#{selectedVehicle.geohash}</code>
            </div>
            <div className="telemetry-item">
              <span>VEHICLE STATE</span>
              <strong
                style={{
                  color:
                    selectedVehicle.state === "STOPPED" ? "#F59E0B" : "#10B981",
                }}
              >
                {selectedVehicle.state}
              </strong>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

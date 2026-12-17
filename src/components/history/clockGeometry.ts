import type { AppUsage, SessionSegment } from "../../types/tracking";

/**
 * Harmonious pastel application palette derived directly from Piku design tokens.
 * Order matches Today / History app bar hierarchy so every app carries the same
 * gentle color across the 24-hour clock and the application list.
 */
export const CLOCK_APP_PALETTE = [
  "#AEE8C8", // Piku Mint
  "#A9DCEC", // Sky Blue
  "#C7B8F0", // Lavender
  "#F5D5C5", // Peach
  "#D9EAA6", // Soft Piku Lime
  "#B4C8EE", // Soft Periwinkle
  "#B5E3DC", // Seafoam
  "#EBC9DB", // Soft Rose
] as const;

export interface ClockArc {
  session: SessionSegment;
  color: string;
  /** Exact true angular span in degrees [0, 360], 0 = 12 AM top, clockwise. */
  trueStartDeg: number;
  trueEndDeg: number;
  /** Render sweep with minimum visibility floor (clamped cleanly so neighbors never overlap). */
  renderStartDeg: number;
  renderEndDeg: number;
}

export interface ClockHitResult {
  arc: ClockArc;
  hoveredSecOfDay: number;
  hoveredAngleDeg: number;
}

/** Build a stable appId -> pastel color lookup ordered by daily usage rank. */
export function buildAppColorMap(apps: readonly AppUsage[]): Map<number, string> {
  const sorted = [...apps].sort(
    (a, b) => b.activeSecs - a.activeSecs || a.appId - b.appId
  );
  const map = new Map<number, string>();
  sorted.forEach((app, idx) => {
    map.set(app.appId, CLOCK_APP_PALETTE[idx % CLOCK_APP_PALETTE.length]);
  });
  return map;
}

export function secOfDayToAngleDeg(secOfDay: number, dayDurationSecs = 86400): number {
  const safeDur = dayDurationSecs > 0 ? dayDurationSecs : 86400;
  const clamped = Math.max(0, Math.min(safeDur, secOfDay));
  return (clamped / safeDur) * 360;
}

export function angleDegToSecOfDay(angleDeg: number, dayDurationSecs = 86400): number {
  const safeDur = dayDurationSecs > 0 ? dayDurationSecs : 86400;
  const norm = ((angleDeg % 360) + 360) % 360;
  return Math.round((norm / 360) * safeDur);
}

/** Convert clockwise clock angle (0 deg = 12 AM top) to SVG (x, y). */
export function polarToCartesian(
  cx: number,
  cy: number,
  radius: number,
  angleDeg: number
): { x: number; y: number } {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + radius * Math.cos(rad),
    y: cy + radius * Math.sin(rad),
  };
}

/** Build a clockwise SVG circular arc path from startDeg to endDeg (0 = 12 AM top). */
export function describeArcPath(
  cx: number,
  cy: number,
  radius: number,
  startDeg: number,
  endDeg: number
): string {
  const rawSweep = endDeg - startDeg;
  if (rawSweep <= 0.01) {
    // Tiny dot-arc for ultra-short sessions so stroke-linecap="round" renders a crisp pill
    const p1 = polarToCartesian(cx, cy, radius, startDeg);
    const p2 = polarToCartesian(cx, cy, radius, startDeg + 0.08);
    return `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} A ${radius} ${radius} 0 0 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
  }

  const clampedSweep = Math.min(359.85, rawSweep);
  const end = startDeg + clampedSweep;
  const startPt = polarToCartesian(cx, cy, radius, startDeg);
  const endPt = polarToCartesian(cx, cy, radius, end);
  const largeArc = clampedSweep > 180 ? 1 : 0;

  return `M ${startPt.x.toFixed(2)} ${startPt.y.toFixed(2)} A ${radius} ${radius} 0 ${largeArc} 1 ${endPt.x.toFixed(2)} ${endPt.y.toFixed(2)}`;
}

/**
 * Convert chronological sessions into non-overlapping visual clock arcs.
 * Very short sessions (< ~7 min) receive a minimum visible sweep of ~1.8 deg
 * unless bounded tightly by the next session's true start angle.
 */
export function computeClockArcs(
  sessions: readonly SessionSegment[],
  colorMap: Map<number, string>,
  minVisibleDeg = 1.8
): ClockArc[] {
  const ordered = [...sessions].sort(
    (a, b) => a.startSecOfDay - b.startSecOfDay || a.id - b.id
  );

  const arcs: ClockArc[] = ordered.map((s) => {
    const dur = s.dayDurationSecs > 0 ? s.dayDurationSecs : 86400;
    const trueStartDeg = secOfDayToAngleDeg(s.startSecOfDay, dur);
    const trueEndDeg = secOfDayToAngleDeg(s.endSecOfDay, dur);
    const color =
      colorMap.get(s.appId) ??
      CLOCK_APP_PALETTE[Math.abs(s.appId) % CLOCK_APP_PALETTE.length];

    return {
      session: s,
      color,
      trueStartDeg,
      trueEndDeg,
      renderStartDeg: trueStartDeg,
      renderEndDeg: Math.max(trueEndDeg, Math.min(360, trueStartDeg + minVisibleDeg)),
    };
  });

  // Prevent expanded short arcs from visually overlapping the next chronological session
  for (let i = 0; i < arcs.length - 1; i++) {
    const nextStart = arcs[i + 1].trueStartDeg;
    if (arcs[i].renderEndDeg > nextStart) {
      arcs[i].renderEndDeg = Math.max(arcs[i].trueEndDeg, nextStart - 0.15);
    }
    if (arcs[i].renderEndDeg < arcs[i].renderStartDeg) {
      arcs[i].renderEndDeg = arcs[i].renderStartDeg;
    }
  }

  return arcs;
}

/**
 * Polar hit-test for mouse pointer relative to clock center (dx, dy).
 * Returns the exact hovered arc + clamped hovered timestamp, or null if outside ring or on empty track.
 */
export function hitTestClockPointer(
  dx: number,
  dy: number,
  innerRadius: number,
  outerRadius: number,
  arcs: readonly ClockArc[],
  dayDurationSecs = 86400
): ClockHitResult | null {
  const dist = Math.hypot(dx, dy);
  if (dist < innerRadius || dist > outerRadius) {
    return null;
  }

  // Convert Cartesian (dx, dy) into clockwise degrees where 0 = top (12 AM)
  const rawDeg = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
  const pointerDeg = ((rawDeg % 360) + 360) % 360;

  // 1. Direct containment inside any rendered arc
  for (const arc of arcs) {
    if (pointerDeg >= arc.renderStartDeg && pointerDeg <= arc.renderEndDeg) {
      const clampedDeg = Math.max(
        arc.trueStartDeg,
        Math.min(arc.trueEndDeg, pointerDeg)
      );
      const rawSec = angleDegToSecOfDay(clampedDeg, dayDurationSecs);
      const hoveredSecOfDay = Math.max(
        arc.session.startSecOfDay,
        Math.min(arc.session.endSecOfDay, rawSec)
      );
      return {
        arc,
        hoveredSecOfDay,
        hoveredAngleDeg: secOfDayToAngleDeg(hoveredSecOfDay, dayDurationSecs),
      };
    }
  }

  // 2. Small angular tolerance (~2.2 deg) to make ultra-short sessions easy to target
  const TOLERANCE_DEG = 2.2;
  let closest: ClockArc | null = null;
  let bestDist = TOLERANCE_DEG;
  for (const arc of arcs) {
    const dStart = angularDistanceDeg(pointerDeg, arc.renderStartDeg);
    const dEnd = angularDistanceDeg(pointerDeg, arc.renderEndDeg);
    const d = Math.min(dStart, dEnd);
    if (d < bestDist) {
      bestDist = d;
      closest = arc;
    }
  }

  if (!closest) return null;

  const midDeg = (closest.trueStartDeg + closest.trueEndDeg) / 2;
  const clampedDeg =
    angularDistanceDeg(pointerDeg, closest.trueStartDeg) <
    angularDistanceDeg(pointerDeg, closest.trueEndDeg)
      ? closest.trueStartDeg
      : closest.trueEndDeg;
  const targetDeg = closest.trueEndDeg - closest.trueStartDeg < 1.5 ? midDeg : clampedDeg;
  const hoveredSecOfDay = Math.max(
    closest.session.startSecOfDay,
    Math.min(closest.session.endSecOfDay, angleDegToSecOfDay(targetDeg, dayDurationSecs))
  );
  return {
    arc: closest,
    hoveredSecOfDay,
    hoveredAngleDeg: secOfDayToAngleDeg(hoveredSecOfDay, dayDurationSecs),
  };
}

export function pointerToClockAngleDeg(dx: number, dy: number): number {
  const rawDeg = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
  return ((rawDeg % 360) + 360) % 360;
}

function angularDistanceDeg(a: number, b: number): number {
  const diff = Math.abs(a - b) % 360;
  return diff > 180 ? 360 - diff : diff;
}

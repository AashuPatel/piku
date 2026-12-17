import { useEffect, useMemo, useRef, useState } from "react";
import { AppWindow, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import type { AppUsage, DayTimeline, SessionSegment } from "../../types/tracking";
import {
  formatCompactHumanDuration,
  formatDuration,
  formatSecOfDay,
  formatSessionRangeCompact,
  formatSessionRangeFull,
} from "../panel/formatters";
import {
  ClockArc,
  ClockHitResult,
  angleDegToSecOfDay,
  computeClockArcs,
  describeArcPath,
  hitTestClockPointer,
  pointerToClockAngleDeg,
  polarToCartesian,
} from "./clockGeometry";
import { formatHourLabel, formatSelectedDateLine } from "./dateUtils";
import { groupAppSessions } from "./sessionGrouping";

interface ActivityClock24hProps {
  timeline: DayTimeline;
  todayIso: string;
  canNextDay: boolean;
  selectedApp: AppUsage | null;
  selectedSessionId: number | null;
  appColorMap: Map<number, string>;
  scrollContainerRef: React.RefObject<HTMLUListElement | null>;
  scrollResetKey: string;
  onPrevDay: () => void;
  onNextDay: () => void;
  onSelectSession: (sessionId: number | null) => void;
  onClearAppFilter?: () => void;
}

const VB = 220;
const CX = 110;
const CY = 110;
const RING_R = 74;
const HIT_INNER_R = RING_R - 16;
const HIT_OUTER_R = RING_R + 16;
const COLLAPSE_SCROLL_DISTANCE = 108;
const CARD_HEIGHT_DELTA = 182; // 246px expanded - 64px collapsed

function CenterAppIcon({
  displayName,
  iconDataUrl,
}: {
  displayName: string;
  iconDataUrl: string | null;
}) {
  const [failed, setFailed] = useState(false);
  const initial = displayName.trim().charAt(0).toUpperCase();

  if (iconDataUrl && !failed) {
    return (
      <img
        src={iconDataUrl}
        alt=""
        className="clock-pill-icon-img"
        draggable={false}
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <span className="clock-pill-icon-fallback" aria-hidden="true">
      {initial || <AppWindow size={10} strokeWidth={2.2} />}
    </span>
  );
}

export function ActivityClock24h({
  timeline,
  todayIso,
  canNextDay,
  selectedApp,
  selectedSessionId,
  appColorMap,
  scrollContainerRef,
  scrollResetKey,
  onPrevDay,
  onNextDay,
  onSelectSession,
  onClearAppFilter,
}: ActivityClock24hProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const progressRef = useRef(0);
  const expandActionRef = useRef<(() => void) | null>(null);

  const [hoverHit, setHoverHit] = useState<ClockHitResult | null>(null);
  const [hoverLegacyHour, setHoverLegacyHour] = useState<number | null>(null);
  const [emptyClickMsg, setEmptyClickMsg] = useState<string | null>(null);
  const [showInfoTip, setShowInfoTip] = useState(false);

  // Reset hover/empty/info state cleanly whenever date, mode, or app filter changes
  useEffect(() => {
    setHoverHit(null);
    setHoverLegacyHour(null);
    setEmptyClickMsg(null);
    setShowInfoTip(false);
  }, [timeline.date, timeline.dataMode, selectedApp?.appId]);

  // Continuously scrub `--p` (0..1) on `.clock-card` with damped RAF easing (zero React re-renders per scroll frame).
  // Uses continuous scroll-scrubbing on tall lists (zero bounce guaranteed) and a smooth collapse latch on
  // medium lists (4-8 items) where shrinking the clock makes the full list fit without overflow.
  useEffect(() => {
    const card = cardRef.current;
    const scroller = scrollContainerRef.current;
    if (!card) return;

    // Reset expanded state cleanly when switching date or app filter
    progressRef.current = 0;
    card.style.setProperty("--p", "0");
    card.classList.remove("is-collapsed-interactive");
    if (scroller) {
      scroller.scrollTop = 0;
    }
    if (!scroller) {
      expandActionRef.current = null;
      return;
    }

    let currentP = 0;
    let targetP = 0;
    let rafId: number | null = null;
    let latchedCollapsed = false;

    const applyP = (p: number) => {
      progressRef.current = p;
      card.style.setProperty("--p", p.toFixed(4));
      card.classList.toggle("is-collapsed-interactive", p > 0.55);
    };

    const tick = () => {
      const diff = targetP - currentP;
      if (Math.abs(diff) < 0.0025) {
        currentP = targetP;
        rafId = null;
      } else {
        currentP += diff * 0.25;
        rafId = window.requestAnimationFrame(tick);
      }
      applyP(currentP);
    };

    const startTick = () => {
      if (rafId === null) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const clearExpandedOverlays = () => {
      setHoverHit(null);
      setHoverLegacyHour(null);
      setShowInfoTip(false);
    };

    const getScrollRegime = () => {
      const expandedClientH = scroller.clientHeight - CARD_HEIGHT_DELTA * currentP;
      const collapsedClientH = scroller.clientHeight + CARD_HEIGHT_DELTA * (1 - currentP);
      const hasOverflowExpanded = scroller.scrollHeight > expandedClientH + 6;
      const supportsContinuous =
        scroller.scrollHeight >= collapsedClientH + COLLAPSE_SCROLL_DISTANCE;
      return { hasOverflowExpanded, supportsContinuous };
    };

    const handleScroll = () => {
      const { hasOverflowExpanded, supportsContinuous } = getScrollRegime();
      if (!hasOverflowExpanded) {
        latchedCollapsed = false;
        if (targetP !== 0) {
          targetP = 0;
          startTick();
        }
        return;
      }

      if (supportsContinuous) {
        latchedCollapsed = false;
        const raw = scroller.scrollTop / COLLAPSE_SCROLL_DISTANCE;
        targetP = Math.min(1, Math.max(0, raw));
        if (targetP > 0.06) clearExpandedOverlays();
        startTick();
        return;
      }

      // Medium list (4-8 items): latch cleanly to collapsed on downward scroll so shrinking
      // the header never causes scrollTop clamping oscillation.
      if (!latchedCollapsed && scroller.scrollTop > 8) {
        latchedCollapsed = true;
        targetP = 1;
        clearExpandedOverlays();
        startTick();
      }
    };

    const handleWheel = (e: WheelEvent) => {
      const { hasOverflowExpanded, supportsContinuous } = getScrollRegime();
      if (!hasOverflowExpanded || supportsContinuous) return;

      if (!latchedCollapsed && e.deltaY > 4) {
        latchedCollapsed = true;
        targetP = 1;
        clearExpandedOverlays();
        startTick();
      } else if (latchedCollapsed && e.deltaY < -4 && scroller.scrollTop <= 1) {
        latchedCollapsed = false;
        targetP = 0;
        startTick();
      }
    };

    expandActionRef.current = () => {
      latchedCollapsed = false;
      targetP = 0;
      startTick();
      if (scroller.scrollTop > 0) {
        scroller.scrollTo({ top: 0, behavior: "smooth" });
      }
    };

    scroller.addEventListener("scroll", handleScroll, { passive: true });
    scroller.addEventListener("wheel", handleWheel, { passive: true });
    return () => {
      expandActionRef.current = null;
      scroller.removeEventListener("scroll", handleScroll);
      scroller.removeEventListener("wheel", handleWheel);
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [scrollContainerRef, scrollResetKey]);

  const handleExpandClock = () => {
    if (expandActionRef.current) {
      expandActionRef.current();
      return;
    }
    const scroller = scrollContainerRef.current;
    if (scroller) {
      scroller.scrollTo({ top: 0, behavior: "smooth" });
    }
    const card = cardRef.current;
    if (card) {
      progressRef.current = 0;
      card.style.setProperty("--p", "0");
      card.classList.remove("is-collapsed-interactive");
    }
  };

  const infoNote = useMemo<string | null>(() => {
    if (timeline.dataMode === "hourly_only") {
      return "Recorded before session tracking — showing hourly totals instead of exact start/end times.";
    }
    if (timeline.hasPreSessionHourly) {
      return "Earlier activity today was recorded as hourly totals before session tracking began.";
    }
    return null;
  }, [timeline.dataMode, timeline.hasPreSessionHourly]);

  const visibleSessions = useMemo<SessionSegment[]>(() => {
    if (timeline.dataMode !== "sessions") return [];
    if (!selectedApp) return timeline.sessions;
    const rawForApp = timeline.sessions.filter((s) => s.appId === selectedApp.appId);
    return groupAppSessions(rawForApp).allGroups;
  }, [timeline.dataMode, timeline.sessions, selectedApp]);

  const arcs = useMemo<ClockArc[]>(
    () => computeClockArcs(visibleSessions, appColorMap),
    [visibleSessions, appColorMap]
  );

  const dayDurationSecs = visibleSessions[0]?.dayDurationSecs ?? 86400;

  const selectedArc = useMemo(
    () =>
      selectedSessionId !== null
        ? arcs.find((a) => a.session.id === selectedSessionId) ?? null
        : null,
    [arcs, selectedSessionId]
  );

  const legacyHourly = useMemo<number[]>(() => {
    if (timeline.dataMode !== "hourly_only") return [];
    if (selectedApp) {
      return timeline.appHourlySecs[String(selectedApp.appId)] ?? new Array(24).fill(0);
    }
    return timeline.hourlySecs;
  }, [timeline.dataMode, timeline.hourlySecs, timeline.appHourlySecs, selectedApp]);

  const legacyMaxHour = useMemo(
    () => legacyHourly.reduce((m, v) => (v > m ? v : m), 0),
    [legacyHourly]
  );

  const centerInfo = useMemo(() => {
    if (selectedArc) {
      const s = selectedArc.session;
      return {
        pillApp: { displayName: s.displayName, iconDataUrl: s.iconDataUrl },
        pillLabel: s.displayName,
        totalSecs: s.durationSecs,
        subtitle: formatSessionRangeFull(s.startSecOfDay, s.endSecOfDay),
        isSessionSelection: true,
      };
    }

    if (selectedApp) {
      const sessionSum = visibleSessions.reduce((acc, s) => acc + s.durationSecs, 0);
      const displaySecs =
        timeline.dataMode === "sessions" && !timeline.hasPreSessionHourly
          ? sessionSum
          : selectedApp.activeSecs;
      return {
        pillApp: {
          displayName: selectedApp.displayName,
          iconDataUrl: selectedApp.iconDataUrl,
        },
        pillLabel: selectedApp.displayName,
        totalSecs: displaySecs,
        subtitle: formatCompactHumanDuration(displaySecs),
        isSessionSelection: false,
      };
    }

    return {
      pillApp: null,
      pillLabel: "All apps",
      totalSecs: timeline.totalSecs,
      subtitle: formatCompactHumanDuration(timeline.totalSecs),
      isSessionSelection: false,
    };
  }, [
    selectedArc,
    selectedApp,
    visibleSessions,
    timeline.dataMode,
    timeline.hasPreSessionHourly,
    timeline.totalSecs,
  ]);

  const getPointerDelta = (
    e: React.PointerEvent<SVGSVGElement> | React.MouseEvent<SVGSVGElement>
  ) => {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const svgX = ((e.clientX - rect.left) / rect.width) * VB;
    const svgY = ((e.clientY - rect.top) / rect.height) * VB;
    return { dx: svgX - CX, dy: svgY - CY };
  };

  const handleSvgPointerMove: React.PointerEventHandler<SVGSVGElement> = (e) => {
    if (progressRef.current > 0.15) return;
    const delta = getPointerDelta(e);
    if (!delta) return;

    if (timeline.dataMode === "sessions") {
      const hit = hitTestClockPointer(
        delta.dx,
        delta.dy,
        HIT_INNER_R,
        HIT_OUTER_R,
        arcs,
        dayDurationSecs
      );
      setHoverHit(hit);
      setHoverLegacyHour(null);
      return;
    }

    if (timeline.dataMode === "hourly_only") {
      const dist = Math.hypot(delta.dx, delta.dy);
      if (dist >= HIT_INNER_R && dist <= HIT_OUTER_R) {
        const deg = pointerToClockAngleDeg(delta.dx, delta.dy);
        const hour = Math.min(23, Math.floor(deg / 15));
        setHoverLegacyHour((legacyHourly[hour] ?? 0) > 0 ? hour : null);
      } else {
        setHoverLegacyHour(null);
      }
      setHoverHit(null);
    }
  };

  const handleSvgPointerLeave = () => {
    setHoverHit(null);
    setHoverLegacyHour(null);
  };

  const handleSvgClick: React.MouseEventHandler<SVGSVGElement> = (e) => {
    // Clicking the shrunken mini clock expands it smoothly back to full size
    if (progressRef.current > 0.35) {
      handleExpandClock();
      return;
    }
    if (timeline.dataMode !== "sessions") return;
    const delta = getPointerDelta(e);
    if (!delta) return;

    const hit = hitTestClockPointer(
      delta.dx,
      delta.dy,
      HIT_INNER_R,
      HIT_OUTER_R,
      arcs,
      dayDurationSecs
    );
    if (hit) {
      setEmptyClickMsg(null);
      const nextId = selectedSessionId === hit.arc.session.id ? null : hit.arc.session.id;
      onSelectSession(nextId);
      return;
    }

    const dist = Math.hypot(delta.dx, delta.dy);
    if (dist >= HIT_INNER_R && dist <= HIT_OUTER_R) {
      if (selectedSessionId !== null) {
        onSelectSession(null);
        setEmptyClickMsg(null);
      } else {
        const deg = pointerToClockAngleDeg(delta.dx, delta.dy);
        const sec = angleDegToSecOfDay(deg, dayDurationSecs);
        setEmptyClickMsg(`No activity at ${formatSecOfDay(sec, true)}`);
      }
    }
  };

  // Outward-biased tooltip placement keeps center readout unobstructed while clamping cleanly
  const computeTooltipPos = (markerPt: { x: number; y: number }) => {
    const leftPct = Math.max(24, Math.min(76, (markerPt.x / VB) * 100));
    const inBottomHalf = markerPt.y >= CY;
    const placeBelow = inBottomHalf && markerPt.y < VB - 44;
    const topPct = placeBelow
      ? Math.min(86, ((markerPt.y + 15) / VB) * 100)
      : Math.max(6, ((markerPt.y - 15) / VB) * 100);
    return { leftPct, topPct, placeBelow };
  };

  const tooltipSpec = useMemo(() => {
    if (hoverHit) {
      const markerPt = polarToCartesian(CX, CY, RING_R, hoverHit.hoveredAngleDeg);
      const { leftPct, topPct, placeBelow } = computeTooltipPos(markerPt);
      const s = hoverHit.arc.session;
      const rangeStr = formatSessionRangeCompact(s.startSecOfDay, s.endSecOfDay);
      const durStr = formatDuration(s.durationSecs);
      return {
        markerPt,
        leftPct,
        topPct,
        placeBelow,
        heading: formatSecOfDay(hoverHit.hoveredSecOfDay, true),
        detail: selectedApp
          ? `${rangeStr} · ${durStr}`
          : `${s.displayName} · ${rangeStr} · ${durStr}`,
      };
    }

    if (hoverLegacyHour !== null) {
      const secs = legacyHourly[hoverLegacyHour] ?? 0;
      const midDeg = hoverLegacyHour * 15 + 7.5;
      const markerPt = polarToCartesian(CX, CY, RING_R, midDeg);
      const { leftPct, topPct, placeBelow } = computeTooltipPos(markerPt);
      return {
        markerPt,
        leftPct,
        topPct,
        placeBelow,
        heading: `${formatHourLabel(hoverLegacyHour)} – ${formatHourLabel(
          (hoverLegacyHour + 1) % 24
        )}`,
        detail: `${formatDuration(secs)} · Hourly summary`,
      };
    }

    return null;
  }, [hoverHit, hoverLegacyHour, legacyHourly, selectedApp]);

  const focusedSessionId = hoverHit?.arc.session.id ?? selectedSessionId;
  const dateHeading = formatSelectedDateLine(timeline.date, todayIso);
  const shortDuration = centerInfo.totalSecs > 0 ? formatDuration(centerInfo.totalSecs) : "0m";

  return (
    <div ref={cardRef} className="clock-card">
      {/* Expanded Top Bar (fades out smoothly as --p -> 1) */}
      <div className="clock-card-header">
        <div className="clock-date-inline">
          <span className="clock-date-heading">{dateHeading}</span>
          {infoNote && (
            <div
              className="clock-info-wrap"
              onMouseEnter={() => setShowInfoTip(true)}
              onMouseLeave={() => setShowInfoTip(false)}
            >
              <button
                type="button"
                className="clock-info-btn"
                aria-label="Data note"
                aria-expanded={showInfoTip}
                onClick={() => setShowInfoTip((v) => !v)}
                onBlur={() => setShowInfoTip(false)}
              >
                i
              </button>
              {showInfoTip && (
                <div className="clock-info-popover" role="tooltip">
                  {infoNote}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="clock-date-stepper" role="group" aria-label="Change selected date">
          <button
            type="button"
            className="clock-step-btn"
            aria-label="Previous day"
            onClick={() => {
              setEmptyClickMsg(null);
              onPrevDay();
            }}
          >
            <ChevronLeft size={14} strokeWidth={2.2} />
          </button>
          <button
            type="button"
            className="clock-step-btn"
            aria-label="Next day"
            disabled={!canNextDay}
            onClick={() => {
              setEmptyClickMsg(null);
              onNextDay();
            }}
          >
            <ChevronRight size={14} strokeWidth={2.2} />
          </button>
        </div>
      </div>

      {/* Continuously Scaled & Gliding 24-Hour Clock Stage */}
      <div className="clock-stage">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${VB} ${VB}`}
          className={`clock-svg${hoverHit || hoverLegacyHour !== null ? " is-pointer" : ""}`}
          role="img"
          aria-label={`24-hour activity clock for ${dateHeading}`}
          onPointerMove={handleSvgPointerMove}
          onPointerLeave={handleSvgPointerLeave}
          onClick={handleSvgClick}
        >
          {/* Subtle 24-hour inner dial ticks (fade out in mini donut mode) */}
          <g className="clock-ticks-group">
            {Array.from({ length: 24 }, (_, hour) => {
              const deg = hour * 15;
              const isCardinal = hour % 6 === 0;
              const rOuter = RING_R - 10;
              const rInner = rOuter - (isCardinal ? 5.5 : 3.2);
              const p1 = polarToCartesian(CX, CY, rInner, deg);
              const p2 = polarToCartesian(CX, CY, rOuter, deg);
              return (
                <line
                  key={hour}
                  x1={p1.x}
                  y1={p1.y}
                  x2={p2.x}
                  y2={p2.y}
                  stroke={isCardinal ? "#CEC9BB" : "#E1DDD2"}
                  strokeWidth={isCardinal ? 1.4 : 1}
                  strokeLinecap="round"
                />
              );
            })}
          </g>

          {/* Neutral 24-hour background track */}
          <circle
            cx={CX}
            cy={CY}
            r={RING_R}
            fill="none"
            stroke="#EAE8DF"
            className="clock-base-track"
          />

          {/* Exact Session Arcs */}
          {timeline.dataMode === "sessions" &&
            arcs.map((arc) => {
              const isFocused = focusedSessionId === arc.session.id;
              const isDimmed = focusedSessionId !== null && !isFocused;
              const d = describeArcPath(
                CX,
                CY,
                RING_R,
                arc.renderStartDeg,
                arc.renderEndDeg
              );
              return (
                <path
                  key={arc.session.id}
                  d={d}
                  fill="none"
                  stroke={arc.color}
                  strokeLinecap="round"
                  opacity={isDimmed ? 0.36 : 1}
                  className={`clock-arc-segment${isFocused ? " is-focused" : ""}`}
                />
              );
            })}

          {/* Legacy Hourly-Only Indicators */}
          {timeline.dataMode === "hourly_only" &&
            legacyHourly.map((secs, hour) => {
              if (secs <= 0) return null;
              const startDeg = hour * 15 + 0.8;
              const endDeg = (hour + 1) * 15 - 0.8;
              const ratio = legacyMaxHour > 0 ? secs / legacyMaxHour : 1;
              const isHovered = hoverLegacyHour === hour;
              const baseColor = selectedApp
                ? appColorMap.get(selectedApp.appId) ?? "#AEE8C8"
                : "#AEE8C8";
              return (
                <path
                  key={hour}
                  d={describeArcPath(CX, CY, RING_R, startDeg, endDeg)}
                  fill="none"
                  stroke={baseColor}
                  strokeLinecap="butt"
                  opacity={
                    hoverLegacyHour !== null && !isHovered
                      ? 0.25
                      : 0.38 + ratio * 0.48
                  }
                  className={`clock-arc-segment${isHovered ? " is-focused" : ""}`}
                />
              );
            })}

          {/* Hover Marker Dot */}
          {tooltipSpec && (
            <circle
              cx={tooltipSpec.markerPt.x}
              cy={tooltipSpec.markerPt.y}
              r={4.5}
              fill="#FFFEFA"
              stroke="#45453D"
              strokeWidth={2.1}
              className="clock-hover-dot"
            />
          )}

          {/* Cardinal 24-Hour Labels (fade out smoothly when collapsed) */}
          <text x={CX} y={15} textAnchor="middle" dominantBaseline="central" className="clock-cardinal-label">
            12 AM
          </text>
          <text x={VB - 14} y={CY} textAnchor="middle" dominantBaseline="central" className="clock-cardinal-label">
            6 AM
          </text>
          <text x={CX} y={VB - 14} textAnchor="middle" dominantBaseline="central" className="clock-cardinal-label">
            12 PM
          </text>
          <text x={14} y={CY} textAnchor="middle" dominantBaseline="central" className="clock-cardinal-label">
            6 PM
          </text>
        </svg>

        {/* Center Readout Overlay (fades out as clock collapses) */}
        <div className="clock-center-readout">
          <div
            className={`clock-center-pill${selectedApp ? " is-clickable" : ""}`}
            title={selectedApp ? "Click to show all apps" : centerInfo.pillLabel}
            onClick={() => {
              if (selectedArc) {
                onSelectSession(null);
              } else if (selectedApp && onClearAppFilter) {
                onClearAppFilter();
              }
            }}
          >
            {centerInfo.pillApp ? (
              <CenterAppIcon
                displayName={centerInfo.pillApp.displayName}
                iconDataUrl={centerInfo.pillApp.iconDataUrl}
              />
            ) : (
              <span className="clock-pill-dot" aria-hidden="true" />
            )}
            <span className="clock-pill-name">{centerInfo.pillLabel}</span>
          </div>

          <div className="clock-center-total">{shortDuration}</div>

          <div className="clock-center-sub">
            {emptyClickMsg ?? centerInfo.subtitle}
          </div>

          {timeline.dataMode === "hourly_only" && (
            <span className="clock-legacy-tag">Hourly summary</span>
          )}
        </div>

        {/* Floating Interactive Hover Tooltip */}
        {tooltipSpec && (
          <div
            className={`clock-tooltip${tooltipSpec.placeBelow ? " is-below" : " is-above"}`}
            style={{
              left: `${tooltipSpec.leftPct}%`,
              top: `${tooltipSpec.topPct}%`,
            }}
            role="status"
          >
            <div className="clock-tooltip-time">{tooltipSpec.heading}</div>
            <div className="clock-tooltip-detail">{tooltipSpec.detail}</div>
          </div>
        )}
      </div>

      {/* Collapsed Summary Row (cross-fades in beside the 44px mini donut ring) */}
      <div className="clock-collapsed-summary">
        <div className="clock-collapsed-info">
          <div className="clock-collapsed-top">
            <span className="clock-collapsed-time">{shortDuration}</span>
            <span className="clock-collapsed-app">· {centerInfo.pillLabel}</span>
          </div>
          <span className="clock-collapsed-date">
            {centerInfo.isSessionSelection ? centerInfo.subtitle : dateHeading}
          </span>
        </div>

        <button
          type="button"
          className="clock-expand-btn"
          aria-label="Expand clock"
          title="Expand 24-hour clock"
          onClick={handleExpandClock}
        >
          <ChevronDown size={14} strokeWidth={2.4} />
        </button>
      </div>
    </div>
  );
}

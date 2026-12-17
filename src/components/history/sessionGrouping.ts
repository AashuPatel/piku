import type { SessionSegment } from "../../types/tracking";

/**
 * Display-only session grouping for single-app drill-down.
 *
 * Raw forensic 1-second sessions in SQLite (`usage_sessions`) are NEVER modified
 * and the All-Apps 24-hour clock continues rendering non-overlapping raw intervals.
 *
 * In single-app drill-down only:
 * 1. Consecutive sessions of the same app separated by a short gap (<= 30s)
 *    are grouped visually into one readable span, while `durationSecs` ALWAYS
 *    equals the exact sum of true active seconds (never counting the gap!).
 * 2. Standalone micro-switches (< 5s and not currently active) are folded into
 *    an expandable "Brief glances" footer so the session list stays clean while
 *    strictly preserving `sum(sessions) + sum(briefGlances) === rawSum`.
 */
export interface DisplaySessionGroup extends SessionSegment {
  /** Number of raw forensic segments merged into this display group. */
  segmentCount: number;
  /** Wall-clock span in seconds (endSecOfDay - startSecOfDay), >= durationSecs. */
  wallSpanSecs: number;
}

export interface GroupedAppSessions {
  /** All merged groups (main + brief) in chronological order for clock arcs. */
  allGroups: DisplaySessionGroup[];
  /** Main readable sessions shown directly in the drill-down list. */
  mainSessions: DisplaySessionGroup[];
  /** Standalone < briefThresholdSecs glances folded into a collapsible footer. */
  briefGlances: DisplaySessionGroup[];
  /** Exact sum of active seconds across briefGlances. */
  briefTotalSecs: number;
  /** Exact sum of active seconds across all raw sessions (reconciliation invariant). */
  totalActiveSecs: number;
  /** Count of raw forensic sessions before grouping. */
  rawCount: number;
}

export const SESSION_MERGE_GAP_SECS = 30;
export const BRIEF_GLANCE_THRESHOLD_SECS = 5;

export function groupAppSessions(
  rawSessions: readonly SessionSegment[],
  maxGapSecs = SESSION_MERGE_GAP_SECS,
  briefThresholdSecs = BRIEF_GLANCE_THRESHOLD_SECS
): GroupedAppSessions {
  if (rawSessions.length === 0) {
    return {
      allGroups: [],
      mainSessions: [],
      briefGlances: [],
      briefTotalSecs: 0,
      totalActiveSecs: 0,
      rawCount: 0,
    };
  }

  const ordered = [...rawSessions].sort(
    (a, b) => a.startSecOfDay - b.startSecOfDay || a.id - b.id
  );

  const allGroups: DisplaySessionGroup[] = [];
  let totalActiveSecs = 0;

  for (const s of ordered) {
    totalActiveSecs += s.durationSecs;
    const prev = allGroups[allGroups.length - 1];
    const gapSecs = prev ? s.startSecOfDay - prev.endSecOfDay : Infinity;

    if (prev && prev.appId === s.appId && gapSecs >= 0 && gapSecs <= maxGapSecs) {
      prev.endedAtMs = s.endedAtMs;
      prev.clippedEndMs = Math.max(prev.clippedEndMs, s.clippedEndMs);
      prev.endSecOfDay = Math.max(prev.endSecOfDay, s.endSecOfDay);
      // Strictly sum true active seconds — NEVER add intervening gap time!
      prev.durationSecs += s.durationSecs;
      prev.wallSpanSecs = Math.max(prev.durationSecs, prev.endSecOfDay - prev.startSecOfDay);
      prev.isActive = prev.isActive || s.isActive;
      prev.clippedEnd = prev.clippedEnd || s.clippedEnd;
      prev.segmentCount += 1;
    } else {
      allGroups.push({
        ...s,
        segmentCount: 1,
        wallSpanSecs: Math.max(s.durationSecs, s.endSecOfDay - s.startSecOfDay),
      });
    }
  }

  const mainSessions: DisplaySessionGroup[] = [];
  const briefGlances: DisplaySessionGroup[] = [];
  let briefTotalSecs = 0;

  for (const g of allGroups) {
    if (!g.isActive && g.durationSecs < briefThresholdSecs) {
      briefGlances.push(g);
      briefTotalSecs += g.durationSecs;
    } else {
      mainSessions.push(g);
    }
  }

  // If every single session for an app was a brief glance (e.g. opened for 3s once),
  // keep them visible directly instead of hiding the entire list behind a fold.
  if (mainSessions.length === 0 && briefGlances.length > 0) {
    return {
      allGroups,
      mainSessions: briefGlances,
      briefGlances: [],
      briefTotalSecs: 0,
      totalActiveSecs,
      rawCount: rawSessions.length,
    };
  }

  return {
    allGroups,
    mainSessions,
    briefGlances,
    briefTotalSecs,
    totalActiveSecs,
    rawCount: rawSessions.length,
  };
}

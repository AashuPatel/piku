import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AppWindow,
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  RefreshCw,
  X,
} from "lucide-react";
import type {
  AppUsage,
  DailyTotal,
  DayTimeline,
} from "../../types/tracking";
import {
  computeRelativeBarPercent,
  formatDuration,
  formatSessionRangeFull,
} from "../panel/formatters";
import { ActivityClock24h } from "./ActivityClock24h";
import { buildAppColorMap } from "./clockGeometry";
import { groupAppSessions } from "./sessionGrouping";
import {
  addDaysIso,
  clampIsoToToday,
  firstWeekdayOfMonth,
  formatDayHeading,
  formatDayNumber,
  formatHourLabel,
  formatMonthHeading,
  formatWeekRange,
  formatWeekdayShort,
  getHeatmapTier,
  localTodayIso,
  shiftYearMonth,
  yearMonthOf,
} from "./dateUtils";

export type HistoryTab = "day" | "week" | "month";

interface HistoryViewProps {
  initialDate?: string | null;
  initialTab?: HistoryTab;
  initialAppId?: number | null;
  onBackToToday: () => void;
  onClose: () => void;
}

const WEEKDAY_HEADERS = ["S", "M", "T", "W", "T", "F", "S"] as const;

function HistoryAppIcon({
  app,
  tintColor,
}: {
  app: AppUsage;
  tintColor?: string;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const words = app.displayName.trim().split(/\s+/).filter(Boolean);
  const initials =
    words.length >= 2
      ? `${words[0][0]}${words[1][0]}`.toUpperCase()
      : app.displayName.trim().slice(0, 1).toUpperCase();

  if (app.iconDataUrl && !imgFailed) {
    return (
      <span className="today-app-icon-wrap">
        <img
          src={app.iconDataUrl}
          alt=""
          className="today-app-icon-img"
          draggable={false}
          onError={() => setImgFailed(true)}
        />
      </span>
    );
  }

  return (
    <span
      className="today-app-icon-wrap today-app-icon-fallback"
      style={tintColor ? { backgroundColor: tintColor } : undefined}
      aria-hidden="true"
    >
      {initials ? (
        <span className="today-app-icon-letter">{initials}</span>
      ) : (
        <AppWindow size={14} strokeWidth={2} />
      )}
    </span>
  );
}

function StateCard({
  title,
  text,
  onRetry,
}: {
  title: string;
  text: string;
  onRetry?: () => void;
}) {
  const illustrationSrc = onRetry
    ? "/assets/character/piku/static/error.png"
    : "/assets/character/piku/static/empty_state.png";

  return (
    <div className="history-state-card" role={onRetry ? "alert" : undefined}>
      <img
        src={illustrationSrc}
        alt=""
        className="state-illustration is-compact"
        draggable={false}
      />
      <p className="today-state-title">{title}</p>
      <p className="today-state-text">{text}</p>
      {onRetry && (
        <button type="button" className="btn-secondary today-retry-btn" onClick={onRetry}>
          <RefreshCw size={13} strokeWidth={2.2} />
          <span>Try again</span>
        </button>
      )}
    </div>
  );
}

export function HistoryView({
  initialDate,
  initialTab = "day",
  initialAppId = null,
  onBackToToday,
  onClose,
}: HistoryViewProps) {
  const todayIso = localTodayIso();
  const safeInitial = clampIsoToToday(initialDate || todayIso, todayIso);

  const [tab, setTab] = useState<HistoryTab>(initialTab);
  const [selectedDate, setSelectedDate] = useState<string>(safeInitial);
  const [selectedAppId, setSelectedAppId] = useState<number | null>(initialAppId);
  const [selectedSessionId, setSelectedSessionId] = useState<number | null>(null);
  const [showBriefGlances, setShowBriefGlances] = useState(false);

  const [weekEndDate, setWeekEndDate] = useState<string>(todayIso);
  const [monthCursor, setMonthCursor] = useState(() => yearMonthOf(safeInitial));

  const [dayTimeline, setDayTimeline] = useState<DayTimeline | null>(null);
  const [weekTotals, setWeekTotals] = useState<DailyTotal[] | null>(null);
  const [monthTotals, setMonthTotals] = useState<DailyTotal[] | null>(null);
  const [loadedDayKey, setLoadedDayKey] = useState<string | null>(null);
  const [loadedWeekKey, setLoadedWeekKey] = useState<string | null>(null);
  const [loadedMonthKey, setLoadedMonthKey] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hoveredMonthDay, setHoveredMonthDay] = useState<DailyTotal | null>(null);
  const dayListScrollRef = useRef<HTMLUListElement | null>(null);

  const loadCurrentTab = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (tab === "day") {
        const res = await invoke<DayTimeline>("get_day_timeline", { date: selectedDate });
        setDayTimeline(res);
        setLoadedDayKey(selectedDate);
      } else if (tab === "week") {
        const res = await invoke<DailyTotal[]>("get_week_summary", {
          endDate: weekEndDate,
        });
        setWeekTotals(res);
        setLoadedWeekKey(weekEndDate);
      } else {
        const key = `${monthCursor.year}-${monthCursor.month}`;
        const res = await invoke<DailyTotal[]>("get_month_summary", {
          year: monthCursor.year,
          month: monthCursor.month,
        });
        setMonthTotals(res);
        setLoadedMonthKey(key);
      }
    } catch (err) {
      setError(typeof err === "string" ? err : "Could not load local history");
    } finally {
      setLoading(false);
    }
  }, [tab, selectedDate, weekEndDate, monthCursor.year, monthCursor.month]);

  useEffect(() => {
    setHoveredMonthDay(null);
    setSelectedSessionId(null);
    void loadCurrentTab();
  }, [loadCurrentTab]);

  const handleSwitchTab = (nextTab: HistoryTab) => {
    if (nextTab === tab) return;
    if (nextTab === "week") {
      const sevenDaysAgo = addDaysIso(todayIso, -6);
      if (selectedDate >= sevenDaysAgo && selectedDate <= todayIso) {
        setWeekEndDate(todayIso);
      } else {
        setWeekEndDate(clampIsoToToday(addDaysIso(selectedDate, 3), todayIso));
      }
    } else if (nextTab === "month") {
      setMonthCursor(yearMonthOf(selectedDate));
    }
    setTab(nextTab);
  };

  const openDateInDayView = (iso: string) => {
    const safe = clampIsoToToday(iso, todayIso);
    setSelectedDate(safe);
    setMonthCursor(yearMonthOf(safe));
    setSelectedAppId(null);
    setSelectedSessionId(null);
    setTab("day");
  };

  // --- Day view derived values ---
  const dayApps = useMemo(() => {
    if (!dayTimeline) return [];
    return [...dayTimeline.apps].sort((a, b) => b.activeSecs - a.activeSecs);
  }, [dayTimeline]);

  const appColorMap = useMemo(() => buildAppColorMap(dayApps), [dayApps]);
  const dayMaxAppSecs = dayApps[0]?.activeSecs ?? 0;
  const canNextDay = selectedDate < todayIso;

  const selectedApp = useMemo(
    () =>
      selectedAppId !== null
        ? dayApps.find((a) => a.appId === selectedAppId) ?? null
        : null,
    [dayApps, selectedAppId]
  );

  // If the user navigated to another date where the previously filtered app has no usage, clear filter gently
  useEffect(() => {
    if (
      dayTimeline &&
      loadedDayKey === selectedDate &&
      selectedAppId !== null &&
      !dayApps.some((a) => a.appId === selectedAppId)
    ) {
      setSelectedAppId(null);
      setSelectedSessionId(null);
    }
  }, [dayTimeline, loadedDayKey, selectedDate, selectedAppId, dayApps]);

  const groupedAppSessions = useMemo(() => {
    if (!dayTimeline || !selectedApp) {
      return groupAppSessions([]);
    }
    const rawForApp = dayTimeline.sessions.filter((s) => s.appId === selectedApp.appId);
    return groupAppSessions(rawForApp);
  }, [dayTimeline, selectedApp]);

  const selectedAppHourly = useMemo<Array<{ hour: number; secs: number }>>(() => {
    if (!dayTimeline || !selectedApp) return [];
    const arr = dayTimeline.appHourlySecs[String(selectedApp.appId)] ?? [];
    return arr
      .map((secs, hour) => ({ hour, secs }))
      .filter((h) => h.secs > 0);
  }, [dayTimeline, selectedApp]);

  const handleSelectApp = (appId: number) => {
    setSelectedAppId(appId);
    setSelectedSessionId(null);
    setShowBriefGlances(false);
  };

  const handleClearApp = () => {
    setSelectedAppId(null);
    setSelectedSessionId(null);
    setShowBriefGlances(false);
  };

  // --- Week view derived values ---
  const weekStartDate = weekTotals?.[0]?.date ?? addDaysIso(weekEndDate, -6);
  const weekActualEnd = weekTotals?.[weekTotals.length - 1]?.date ?? weekEndDate;
  const weekSumSecs = useMemo(
    () => (weekTotals ?? []).reduce((sum, d) => sum + d.totalSecs, 0),
    [weekTotals]
  );
  const weekMaxSecs = useMemo(
    () => (weekTotals ?? []).reduce((m, d) => (d.totalSecs > m ? d.totalSecs : m), 0),
    [weekTotals]
  );
  const weekActiveDays = useMemo(
    () => (weekTotals ?? []).filter((d) => d.totalSecs > 0).reverse(),
    [weekTotals]
  );
  const canNextWeek = weekEndDate < todayIso;

  // --- Month view derived values ---
  const todayYM = yearMonthOf(todayIso);
  const canNextMonth =
    monthCursor.year < todayYM.year ||
    (monthCursor.year === todayYM.year && monthCursor.month < todayYM.month);
  const monthLeadingBlanks = firstWeekdayOfMonth(monthCursor.year, monthCursor.month);
  const monthSumSecs = useMemo(
    () => (monthTotals ?? []).reduce((sum, d) => sum + d.totalSecs, 0),
    [monthTotals]
  );
  const monthMaxSecs = useMemo(
    () => (monthTotals ?? []).reduce((m, d) => (d.totalSecs > m ? d.totalSecs : m), 0),
    [monthTotals]
  );
  const monthActiveCount = useMemo(
    () => (monthTotals ?? []).filter((d) => d.totalSecs > 0).length,
    [monthTotals]
  );

  const dayRefreshing = loading && loadedDayKey !== selectedDate;
  const weekRefreshing = loading && loadedWeekKey !== weekEndDate;
  const monthKey = `${monthCursor.year}-${monthCursor.month}`;
  const monthRefreshing = loading && loadedMonthKey !== monthKey;

  return (
    <section className="history-card" aria-label="Screen time history">
      <header className="history-header">
        <button
          type="button"
          className="history-back-btn"
          onClick={onBackToToday}
          aria-label="Back to Today"
        >
          <ArrowLeft size={14} strokeWidth={2.2} />
          <span>Today</span>
        </button>

        <h1 className="history-title">Activity Journal</h1>

        <button
          type="button"
          className="today-close-btn"
          aria-label="Close"
          onClick={onClose}
        >
          <X size={16} strokeWidth={2.2} />
        </button>
      </header>

      <nav className="history-tabs" aria-label="History timeframe">
        {(["day", "week", "month"] as const).map((key) => (
          <button
            key={key}
            type="button"
            className={`history-tab-btn${tab === key ? " is-active" : ""}`}
            aria-pressed={tab === key}
            onClick={() => handleSwitchTab(key)}
          >
            {key === "day" ? "Day" : key === "week" ? "Week" : "Month"}
          </button>
        ))}
      </nav>

      {/* ===================== DAY VIEW (24-Hour Clock + App Drill-Down) ===================== */}
      {tab === "day" && (
        <div className={`history-stage${dayRefreshing ? " is-refreshing" : ""}`} key="tab-day">
          {loading && !dayTimeline ? (
            <div className="history-loading-stack" aria-label="Loading day timeline">
              <div className="history-skeleton-card is-clock" />
              <div className="today-skeleton-row" />
              <div className="today-skeleton-row" />
            </div>
          ) : error ? (
            <StateCard
              title="Couldn't open this page"
              text="Piku had a tiny hiccup reading this day's local notes."
              onRetry={() => void loadCurrentTab()}
            />
          ) : dayTimeline ? (
            <>
              <ActivityClock24h
                timeline={dayTimeline}
                todayIso={todayIso}
                canNextDay={canNextDay}
                selectedApp={selectedApp}
                selectedSessionId={selectedSessionId}
                appColorMap={appColorMap}
                scrollContainerRef={dayListScrollRef}
                scrollResetKey={`${selectedDate}|${selectedApp?.appId ?? "all"}|${dayTimeline.dataMode}`}
                onPrevDay={() => setSelectedDate(addDaysIso(selectedDate, -1))}
                onNextDay={() =>
                  setSelectedDate(clampIsoToToday(addDaysIso(selectedDate, 1), todayIso))
                }
                onSelectSession={(sid) => setSelectedSessionId(sid)}
                onClearAppFilter={handleClearApp}
              />

              <div className="history-list-region">
                {dayApps.length === 0 || dayTimeline.totalSecs <= 0 ? (
                  <StateCard
                    title="No recorded activity"
                    text="Piku didn't note any screen time on this day — you may have been away, resting, or Piku wasn't open."
                  />
                ) : selectedApp ? (
                  /* --- Application Drill-Down: Individual Sessions --- */
                  <div className="history-drill-region">
                    <div className="history-drill-bar">
                      <button
                        type="button"
                        className="history-drill-back"
                        onClick={handleClearApp}
                      >
                        <ArrowLeft size={13} strokeWidth={2.2} />
                        <span>All apps</span>
                      </button>

                      <span className="history-drill-summary">
                        {dayTimeline.dataMode === "sessions"
                          ? `${groupedAppSessions.mainSessions.length} ${
                              groupedAppSessions.mainSessions.length === 1
                                ? "session"
                                : "sessions"
                            }`
                          : "Hourly breakdown"}
                      </span>
                    </div>

                    {dayTimeline.dataMode === "sessions" ? (
                      groupedAppSessions.allGroups.length > 0 ? (
                        <ul
                          ref={dayListScrollRef}
                          className="history-session-list history-app-scroll"
                          aria-label={`${selectedApp.displayName} sessions`}
                        >
                          {groupedAppSessions.mainSessions.map((sess) => {
                            const isSelected = selectedSessionId === sess.id;
                            const color = appColorMap.get(sess.appId) ?? "var(--color-mint)";
                            const gapSecs = sess.wallSpanSecs - sess.durationSecs;
                            return (
                              <li key={sess.id}>
                                <button
                                  type="button"
                                  className={`history-session-row${
                                    isSelected ? " is-selected" : ""
                                  }`}
                                  title={
                                    sess.segmentCount > 1 && gapSecs > 0
                                      ? `${formatDuration(sess.durationSecs)} active across ${sess.segmentCount} segments`
                                      : undefined
                                  }
                                  onClick={() =>
                                    setSelectedSessionId(isSelected ? null : sess.id)
                                  }
                                >
                                  <span
                                    className="history-session-swatch"
                                    style={{ backgroundColor: color }}
                                    aria-hidden="true"
                                  />
                                  <span className="history-session-range">
                                    {formatSessionRangeFull(
                                      sess.startSecOfDay,
                                      sess.endSecOfDay
                                    )}
                                    {sess.isActive && (
                                      <span className="history-live-tag">Active</span>
                                    )}
                                    {sess.clippedStart && (
                                      <span className="history-clip-tag">cont.</span>
                                    )}
                                  </span>
                                  <span className="history-session-dur">
                                    {formatDuration(sess.durationSecs)}
                                  </span>
                                </button>
                              </li>
                            );
                          })}

                          {groupedAppSessions.briefGlances.length > 0 && (
                            <li className="history-brief-group">
                              <button
                                type="button"
                                className="history-brief-toggle"
                                aria-expanded={showBriefGlances}
                                onClick={() => setShowBriefGlances((v) => !v)}
                              >
                                <span>
                                  Brief glances ({groupedAppSessions.briefGlances.length} ·{" "}
                                  {formatDuration(groupedAppSessions.briefTotalSecs)})
                                </span>
                                <ChevronDown
                                  size={13}
                                  strokeWidth={2.2}
                                  className={`history-brief-chevron${
                                    showBriefGlances ? " is-open" : ""
                                  }`}
                                />
                              </button>
                              {showBriefGlances && (
                                <ul className="history-brief-list">
                                  {groupedAppSessions.briefGlances.map((sess) => {
                                    const isSelected = selectedSessionId === sess.id;
                                    const color =
                                      appColorMap.get(sess.appId) ?? "var(--color-mint)";
                                    return (
                                      <li key={sess.id}>
                                        <button
                                          type="button"
                                          className={`history-session-row is-brief${
                                            isSelected ? " is-selected" : ""
                                          }`}
                                          onClick={() =>
                                            setSelectedSessionId(isSelected ? null : sess.id)
                                          }
                                        >
                                          <span
                                            className="history-session-swatch"
                                            style={{ backgroundColor: color }}
                                            aria-hidden="true"
                                          />
                                          <span className="history-session-range">
                                            {formatSessionRangeFull(
                                              sess.startSecOfDay,
                                              sess.endSecOfDay
                                            )}
                                          </span>
                                          <span className="history-session-dur">
                                            {formatDuration(sess.durationSecs)}
                                          </span>
                                        </button>
                                      </li>
                                    );
                                  })}
                                </ul>
                              )}
                            </li>
                          )}
                        </ul>
                      ) : (
                        <div className="history-legacy-note">
                          <Clock size={14} strokeWidth={2} />
                          <span>
                            Earlier time for {selectedApp.displayName} was recorded as hourly
                            totals before session tracking started.
                          </span>
                        </div>
                      )
                    ) : (
                      /* Legacy hourly-only historical day for this app */
                      <div className="history-drill-legacy">
                        <div className="history-legacy-note">
                          <Clock size={13} strokeWidth={2} />
                          <span>
                            Recorded before session tracking — showing hourly totals.
                          </span>
                        </div>
                        <ul
                          ref={dayListScrollRef}
                          className="history-session-list history-app-scroll"
                        >
                          {selectedAppHourly.map(({ hour, secs }) => (
                            <li key={hour} className="history-session-row is-static">
                              <span
                                className="history-session-swatch"
                                style={{
                                  backgroundColor:
                                    appColorMap.get(selectedApp.appId) ?? "var(--color-mint)",
                                }}
                                aria-hidden="true"
                              />
                              <span className="history-session-range">
                                {formatHourLabel(hour)} – {formatHourLabel((hour + 1) % 24)}
                              </span>
                              <span className="history-session-dur">
                                {formatDuration(secs)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                ) : (
                  /* --- All Applications List (Click any app to drill into its sessions) --- */
                  <>
                    <div className="history-list-heading">
                      <span className="history-list-title">Apps visited ({dayApps.length})</span>
                      <span className="history-tap-hint">Tap an app to filter</span>
                    </div>
                    <ul
                      ref={dayListScrollRef}
                      className="history-app-card-list history-app-scroll"
                    >
                      {dayApps.map((app) => {
                        const pct = computeRelativeBarPercent(app.activeSecs, dayMaxAppSecs);
                        const color = appColorMap.get(app.appId) ?? "var(--color-peach)";
                        return (
                          <li key={app.appId}>
                            <button
                              type="button"
                              className="history-app-card-row"
                              onClick={() => handleSelectApp(app.appId)}
                            >
                              <HistoryAppIcon app={app} tintColor={color} />
                              <div className="today-app-main">
                                <div className="today-app-meta">
                                  <span className="today-app-name" title={app.displayName}>
                                    {app.displayName}
                                  </span>
                                  <span className="today-app-time-chevron">
                                    <span className="today-app-time">
                                      {formatDuration(app.activeSecs)}
                                    </span>
                                    <ChevronRight
                                      size={14}
                                      strokeWidth={2}
                                      className="today-app-chevron"
                                      aria-hidden="true"
                                    />
                                  </span>
                                </div>
                                <div className="today-bar-track" aria-hidden="true">
                                  <div
                                    className="today-bar-fill"
                                    style={{ width: `${pct}%`, backgroundColor: color }}
                                  />
                                </div>
                              </div>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </>
                )}
              </div>
            </>
          ) : null}
        </div>
      )}

      {/* ===================== WEEK VIEW ===================== */}
      {tab === "week" && (
        <div className={`history-stage${weekRefreshing ? " is-refreshing" : ""}`} key="tab-week">
          <div className="history-nav-bar">
            <button
              type="button"
              className="history-nav-arrow"
              aria-label="Previous 7 days"
              onClick={() => setWeekEndDate(addDaysIso(weekEndDate, -7))}
            >
              <ChevronLeft size={16} strokeWidth={2.2} />
            </button>

            <div className="history-nav-center">
              <span className="history-nav-label">
                {formatWeekRange(weekStartDate, weekActualEnd)}
              </span>
            </div>

            <button
              type="button"
              className="history-nav-arrow"
              aria-label="Next 7 days"
              disabled={!canNextWeek}
              onClick={() =>
                setWeekEndDate(clampIsoToToday(addDaysIso(weekEndDate, 7), todayIso))
              }
            >
              <ChevronRight size={16} strokeWidth={2.2} />
            </button>
          </div>

          {loading && !weekTotals ? (
            <div className="history-loading-stack" aria-label="Loading week history">
              <div className="history-skeleton-card is-tall" />
              <div className="today-skeleton-row" />
            </div>
          ) : error ? (
            <StateCard
              title="Couldn't peek at this week"
              text="Piku had trouble reading your weekly notes."
              onRetry={() => void loadCurrentTab()}
            />
          ) : (
            <>
              <div className="history-surface-card">
                <div className="history-day-top">
                  <div>
                    <div className="history-day-total">
                      {weekSumSecs > 0 ? formatDuration(weekSumSecs) : "Quiet week"}
                    </div>
                    <p className="history-sub-caption">
                      {weekSumSecs > 0
                        ? `Recorded across ${weekActiveDays.length} ${
                            weekActiveDays.length === 1 ? "day" : "days"
                          }`
                        : "No recorded activity in these 7 days"}
                    </p>
                  </div>
                  <span className="history-tap-hint">Tap a day</span>
                </div>

                <div className="history-week-bars" role="list" aria-label="7-day screen time">
                  {(weekTotals ?? []).map((day) => {
                    const isSelected = day.date === selectedDate;
                    const hasActivity = day.totalSecs > 0;
                    const heightPct =
                      hasActivity && weekMaxSecs > 0
                        ? Math.max(14, Math.round((day.totalSecs / weekMaxSecs) * 100))
                        : 0;
                    return (
                      <button
                        key={day.date}
                        type="button"
                        role="listitem"
                        className={`history-week-col${isSelected ? " is-selected" : ""}`}
                        aria-label={`${formatDayHeading(day.date)}: ${
                          hasActivity ? formatDuration(day.totalSecs) : "no recorded activity"
                        }`}
                        onClick={() => openDateInDayView(day.date)}
                      >
                        <span className="history-week-val">
                          {hasActivity ? formatDuration(day.totalSecs) : "·"}
                        </span>
                        <span className="history-week-bar-slot">
                          <span
                            className={`history-week-bar${
                              hasActivity ? " has-activity" : ""
                            }${isSelected ? " is-selected" : ""}`}
                            style={hasActivity ? { height: `${heightPct}%` } : undefined}
                          />
                        </span>
                        <span className="history-week-dow">{formatWeekdayShort(day.date)}</span>
                        <span className="history-week-num">{formatDayNumber(day.date)}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="history-list-region">
                {weekActiveDays.length === 0 ? (
                  <StateCard
                    title="A quiet stretch of days"
                    text="Tap any day above to inspect it, or wander back to an earlier week."
                  />
                ) : (
                  <>
                    <div className="today-section-label">
                      <span>Days with notes</span>
                    </div>
                    <ul className="history-week-list">
                      {weekActiveDays.map((day) => {
                        const isSelected = day.date === selectedDate;
                        return (
                          <li key={day.date}>
                            <button
                              type="button"
                              className={`history-day-pill-row${isSelected ? " is-selected" : ""}`}
                              onClick={() => openDateInDayView(day.date)}
                            >
                              <span className="history-day-pill-date">
                                {formatDayHeading(day.date)}
                                {day.date === todayIso && (
                                  <span className="history-inline-tag">Today</span>
                                )}
                              </span>
                              <span className="history-day-pill-right">
                                <span className="today-app-time">
                                  {formatDuration(day.totalSecs)}
                                </span>
                                <ChevronRight size={14} strokeWidth={2} />
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* ===================== MONTH VIEW ===================== */}
      {tab === "month" && (
        <div className={`history-stage${monthRefreshing ? " is-refreshing" : ""}`} key="tab-month">
          <div className="history-nav-bar">
            <button
              type="button"
              className="history-nav-arrow"
              aria-label="Previous month"
              onClick={() =>
                setMonthCursor(shiftYearMonth(monthCursor.year, monthCursor.month, -1))
              }
            >
              <ChevronLeft size={16} strokeWidth={2.2} />
            </button>

            <div className="history-nav-center">
              <span className="history-nav-label">
                {formatMonthHeading(monthCursor.year, monthCursor.month)}
              </span>
            </div>

            <button
              type="button"
              className="history-nav-arrow"
              aria-label="Next month"
              disabled={!canNextMonth}
              onClick={() =>
                setMonthCursor(shiftYearMonth(monthCursor.year, monthCursor.month, 1))
              }
            >
              <ChevronRight size={16} strokeWidth={2.2} />
            </button>
          </div>

          {loading && !monthTotals ? (
            <div className="history-loading-stack" aria-label="Loading month calendar">
              <div className="history-skeleton-card is-calendar" />
            </div>
          ) : error ? (
            <StateCard
              title="Couldn't load this month"
              text="Piku couldn't open the monthly calendar right now."
              onRetry={() => void loadCurrentTab()}
            />
          ) : (
            <>
              <div className="history-surface-card history-month-card">
                <div className="history-cal-weekdays" aria-hidden="true">
                  {WEEKDAY_HEADERS.map((d, i) => (
                    <span key={i} className="history-cal-weekday">
                      {d}
                    </span>
                  ))}
                </div>

                <div
                  className="history-cal-grid"
                  role="grid"
                  aria-label={formatMonthHeading(monthCursor.year, monthCursor.month)}
                  onMouseLeave={() => setHoveredMonthDay(null)}
                >
                  {Array.from({ length: monthLeadingBlanks }, (_, i) => (
                    <span key={`blank-${i}`} className="history-cal-blank" aria-hidden="true" />
                  ))}

                  {(monthTotals ?? []).map((day) => {
                    const isFuture = day.date > todayIso;
                    const isSelected = day.date === selectedDate;
                    const isToday = day.date === todayIso;
                    const tier = isFuture ? 0 : getHeatmapTier(day.totalSecs, monthMaxSecs);
                    return (
                      <button
                        key={day.date}
                        type="button"
                        disabled={isFuture}
                        className={`history-cal-cell tier-${tier}${
                          isSelected ? " is-selected" : ""
                        }${isToday ? " is-today" : ""}${isFuture ? " is-future" : ""}`}
                        aria-label={`${formatDayHeading(day.date)}: ${
                          isFuture
                            ? "upcoming date"
                            : day.totalSecs > 0
                              ? formatDuration(day.totalSecs)
                              : "no recorded activity"
                        }`}
                        onMouseEnter={() => !isFuture && setHoveredMonthDay(day)}
                        onFocus={() => !isFuture && setHoveredMonthDay(day)}
                        onBlur={() => setHoveredMonthDay(null)}
                        onClick={() => openDateInDayView(day.date)}
                      >
                        <span className="history-cal-daynum">{formatDayNumber(day.date)}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="history-cal-caption">
                  {hoveredMonthDay ? (
                    <span>
                      {formatDayHeading(hoveredMonthDay.date)} ·{" "}
                      <strong>
                        {hoveredMonthDay.totalSecs > 0
                          ? formatDuration(hoveredMonthDay.totalSecs)
                          : "No recorded activity"}
                      </strong>
                    </span>
                  ) : (
                    <span>Tap any day to open its 24-hour clock</span>
                  )}
                </div>
              </div>

              <div className="history-month-footer">
                <div className="history-month-summary">
                  {monthSumSecs > 0 ? (
                    <>
                      <strong>{formatDuration(monthSumSecs)}</strong> across{" "}
                      {monthActiveCount} {monthActiveCount === 1 ? "day" : "days"}
                    </>
                  ) : (
                    <span>No recorded activity this month</span>
                  )}
                </div>

                <div className="history-legend" aria-label="Activity intensity legend">
                  <span className="history-legend-label">No notes</span>
                  <span className="history-legend-swatch tier-0" />
                  <span className="history-legend-swatch tier-1" />
                  <span className="history-legend-swatch tier-2" />
                  <span className="history-legend-swatch tier-3" />
                  <span className="history-legend-swatch tier-4" />
                  <span className="history-legend-label">More</span>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}

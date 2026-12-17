export function formatDuration(totalSecs: number): string {
  const secs = Math.max(0, Math.floor(totalSecs));
  if (secs === 0) return "0m";
  if (secs < 60) return `${secs}s`;

  const totalMins = Math.floor(secs / 60);
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;

  if (hours === 0) return `${mins}m`;
  if (mins === 0) return `${hours}h`;
  return `${hours}h ${mins}m`;
}

export function formatGreetingDuration(totalSecs: number): string {
  const secs = Math.max(0, Math.floor(totalSecs));
  if (secs === 0) return "No recorded time";
  if (secs < 60) {
    return secs === 1 ? "1 second" : `${secs} seconds`;
  }

  const totalMins = Math.floor(secs / 60);
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;

  const hPart = hours === 1 ? "1 hour" : `${hours} hours`;
  const mPart = mins === 1 ? "1 minute" : `${mins} minutes`;

  if (hours === 0) return mPart;
  if (mins === 0) return hPart;
  return `${hPart} ${mPart}`;
}

export function formatCompactHumanDuration(totalSecs: number): string {
  const secs = Math.max(0, Math.floor(totalSecs));
  if (secs === 0) return "Quiet day";
  if (secs < 60) {
    return secs === 1 ? "1 sec" : `${secs} secs`;
  }

  const totalMins = Math.floor(secs / 60);
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;

  const hPart = hours === 1 ? "1 hr" : `${hours} hrs`;
  const mPart = mins === 1 ? "1 min" : `${mins} mins`;

  if (hours === 0) return mPart;
  if (mins === 0) return hPart;
  return `${hPart} ${mPart}`;
}

export function formatSecOfDay(secOfDay: number, includePeriod = true): string {
  const clamped = Math.max(0, Math.min(86400, Math.floor(secOfDay)));
  if (clamped >= 86400) {
    return includePeriod ? "12:00 AM" : "12:00";
  }
  const totalMins = Math.floor(clamped / 60);
  const hour24 = Math.floor(totalMins / 60) % 24;
  const mins = totalMins % 60;
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  const mm = String(mins).padStart(2, "0");
  if (!includePeriod) {
    return `${hour12}:${mm}`;
  }
  const period = hour24 < 12 ? "AM" : "PM";
  return `${hour12}:${mm} ${period}`;
}

export function formatSessionRangeCompact(
  startSec: number,
  endSec: number
): string {
  const s = Math.max(0, Math.min(86400, Math.floor(startSec)));
  const e = Math.max(s, Math.min(86400, Math.floor(endSec)));
  const sPeriod = s < 43200 || s >= 86400 ? "AM" : "PM";
  const ePeriod = e < 43200 || e >= 86400 ? "AM" : "PM";
  if (sPeriod === ePeriod) {
    return `${formatSecOfDay(s, false)} – ${formatSecOfDay(e, false)}`;
  }
  return `${formatSecOfDay(s, true)} – ${formatSecOfDay(e, true)}`;
}

export function formatSessionRangeFull(
  startSec: number,
  endSec: number
): string {
  return `${formatSecOfDay(startSec, true)} – ${formatSecOfDay(endSec, true)}`;
}

export function formatFriendlyDate(isoDate?: string | null): string {
  let date: Date;
  if (isoDate && /^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    const [year, month, day] = isoDate.split("-").map(Number);
    date = new Date(year, month - 1, day);
  } else {
    date = new Date();
  }

  return new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(date);
}

export function computeRelativeBarPercent(activeSecs: number, maxSecs: number): number {
  if (activeSecs <= 0 || maxSecs <= 0) return 0;
  const raw = (activeSecs / maxSecs) * 100;
  return Math.max(4, Math.min(100, Number(raw.toFixed(1))));
}

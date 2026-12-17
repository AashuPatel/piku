export interface AppUsage {
  appId: number;
  exeName: string;
  displayName: string;
  activeSecs: number;
  iconDataUrl: string | null;
}

export interface DaySummary {
  date: string; // YYYY-MM-DD
  totalSecs: number;
  apps: AppUsage[];
  hourlySecs: number[]; // length 24 (local hours 0..23)
}

export interface DailyTotal {
  date: string; // YYYY-MM-DD
  totalSecs: number;
}

export interface SessionSegment {
  id: number;
  appId: number;
  exeName: string;
  displayName: string;
  iconDataUrl: string | null;
  startedAtMs: number;
  endedAtMs: number;
  clippedStartMs: number;
  clippedEndMs: number;
  startSecOfDay: number;
  endSecOfDay: number;
  dayDurationSecs: number;
  durationSecs: number;
  isActive: boolean;
  clippedStart: boolean;
  clippedEnd: boolean;
}

export type TimelineDataMode = "sessions" | "hourly_only" | "empty";

export interface DayTimeline {
  date: string; // YYYY-MM-DD
  dataMode: TimelineDataMode;
  totalSecs: number;
  sessionTotalSecs: number;
  hasPreSessionHourly: boolean;
  apps: AppUsage[];
  hourlySecs: number[]; // length 24
  appHourlySecs: Record<string, number[]>; // appId -> length 24
  sessions: SessionSegment[];
}

export interface AppSettings {
  trackingPaused: boolean;
  petVisible: boolean;
  petX: number;
  petY: number;
  hasSavedPosition: boolean;
  petSize: number;
  idleThresholdSecs: number;
  cuteMomentsEnabled: boolean;
  cuteFrequency: "low" | "normal" | "off";
  launchOnStartup: boolean;
}

export type AppSettingsPatch = Partial<Omit<AppSettings, "hasSavedPosition">>;

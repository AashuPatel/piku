use crate::tracking::passive_probe::{
    EffectiveIdleDecision, EffectiveIdleTracker, PassiveSignals, PASSIVE_PROBE_ACTIVATION_SECS,
};
use crate::tracking::tracker_core::{
    friendly_name_from_exe, is_excluded_explorer_window_class, is_excluded_process, AppIdentity,
    ForegroundSample,
};
use std::collections::HashMap;

#[cfg(windows)]
use crate::tracking::passive_probe::{
    is_display_sleep_prevented, is_foreground_call_active, AudioActivityProbe, SystemPowerMonitor,
    XInputGamepadMonitor,
};
#[cfg(windows)]
use std::ffi::OsStr;
#[cfg(windows)]
use std::os::windows::ffi::OsStrExt;
#[cfg(windows)]
use windows_sys::core::BOOL;
#[cfg(windows)]
use windows_sys::Win32::Foundation::{CloseHandle, HWND, LPARAM, RECT};
#[cfg(windows)]
use windows_sys::Win32::Graphics::Dwm::{
    DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS,
};
#[cfg(windows)]
use windows_sys::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
#[cfg(windows)]
use windows_sys::Win32::Storage::FileSystem::{
    GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW,
};
#[cfg(windows)]
use windows_sys::Win32::System::StationsAndDesktops::{CloseDesktop, OpenInputDesktop};
#[cfg(windows)]
use windows_sys::Win32::System::SystemInformation::GetTickCount;
#[cfg(windows)]
use windows_sys::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
};
#[cfg(windows)]
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
#[cfg(windows)]
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumChildWindows, GetClassNameW, GetForegroundWindow, GetWindowRect, GetWindowTextW,
    GetWindowThreadProcessId, IsIconic, IsWindowVisible,
};

#[cfg(windows)]
const DESKTOP_READOBJECTS: u32 = 0x0001;

/// Pure 32-bit tick difference with wraparound support AND future-skew clamping.
/// Guards against the documented Microsoft race where `LASTINPUTINFO.dwTime` can land
/// 1-16ms ahead of `GetTickCount()`, which would otherwise underflow to ~49.7 days.
pub fn compute_idle_secs_from_ticks(now_tick: u32, last_input_tick: u32) -> u64 {
    let elapsed_ms = now_tick.wrapping_sub(last_input_tick);
    if elapsed_ms > 0x8000_0000 {
        return 0;
    }
    (elapsed_ms / 1000) as u64
}

/// Lightweight Windows foreground, idle/lock, Modern Standby, and passive-presence prober
/// with in-memory PE display-name caching.
pub struct WindowsProbe {
    #[cfg(windows)]
    self_pid: u32,
    #[cfg(windows)]
    display_name_cache: HashMap<String, Option<String>>,
    #[cfg(windows)]
    power_monitor: SystemPowerMonitor,
    #[cfg(windows)]
    audio_probe: AudioActivityProbe,
    #[cfg(windows)]
    gamepad_monitor: XInputGamepadMonitor,
    effective_idle: EffectiveIdleTracker,
}

impl WindowsProbe {
    pub fn new() -> Self {
        Self {
            #[cfg(windows)]
            self_pid: std::process::id(),
            #[cfg(windows)]
            display_name_cache: HashMap::new(),
            #[cfg(windows)]
            power_monitor: SystemPowerMonitor::start(),
            #[cfg(windows)]
            audio_probe: AudioActivityProbe::start(),
            #[cfg(windows)]
            gamepad_monitor: XInputGamepadMonitor::new(),
            effective_idle: EffectiveIdleTracker::new(),
        }
    }

    pub fn shutdown(&mut self) {
        #[cfg(windows)]
        {
            self.power_monitor.shutdown();
            self.audio_probe.shutdown();
        }
    }

    pub fn idle_secs(&self) -> u64 {
        #[cfg(windows)]
        {
            idle_duration_secs()
        }
        #[cfg(not(windows))]
        {
            0
        }
    }

    /// Full Phase 1 + Phase 2 tick probe returning `(ForegroundSample, effective_idle_secs)`.
    ///
    /// Order of checks:
    /// 1. Hard Away override (`WTS_SESSION_LOCK`, `GUID_CONSOLE_DISPLAY_STATE == PowerMonitorOff`,
    ///    `PBT_APMSUSPEND`, or `OpenInputDesktop` lock) immediately emits `Locked`.
    /// 2. Foreground window resolved with `DWMWA_CLOAKED`, UWP `CoreWindow` preference, and
    ///    anti-cheat/PPL `NtQuerySystemInformation` fallback.
    /// 3. Passive presence signals (MTA WASAPI 4-gate foreground audio, filtered mic/cam call
    ///    registry metadata, non-admin `ES_DISPLAY_REQUIRED` + fullscreen) ONLY run when
    ///    `raw_hid_idle >= 30s`, keeping active-use CPU overhead at ~0%.
    /// 4. `EffectiveIdleTracker` enforces tiered hands-off caps (60m media, 2h call) and ensures
    ///    post-lecture silence rolls back ONLY the silent tail, never the lecture itself.
    pub fn sample_tick(
        &mut self,
        now_unix_secs: i64,
        idle_threshold_secs: u64,
    ) -> (ForegroundSample, u64) {
        #[cfg(not(windows))]
        {
            let _ = (now_unix_secs, idle_threshold_secs, &mut self.effective_idle);
            return (ForegroundSample::None, 0);
        }

        #[cfg(windows)]
        {
            let hard_away = self.power_monitor.is_hard_away() || is_desktop_locked();
            if hard_away {
                self.effective_idle.evaluate(
                    now_unix_secs,
                    0,
                    PassiveSignals {
                        hard_away: true,
                        ..Default::default()
                    },
                );
                return (ForegroundSample::Locked, 0);
            }

            let raw_hid_idle = self.idle_secs();
            let gamepad_moved = self.gamepad_monitor.poll_moved();
            let (fg_sample, fg_fullscreen) = self.probe_foreground_window();

            let mut signals = PassiveSignals {
                hard_away: false,
                gamepad_moved,
                foreground_fullscreen: fg_fullscreen,
                ..Default::default()
            };

            // Only query WASAPI / Registry / Power APIs once hands-off >= 30s (0% overhead when active)
            if raw_hid_idle >= PASSIVE_PROBE_ACTIVATION_SECS {
                if let ForegroundSample::Active(ref app) = fg_sample {
                    let audible_exes = self.audio_probe.query_audible_exes();
                    signals.foreground_audio_active = audible_exes.contains(&app.exe_name);
                    signals.foreground_call_active = is_foreground_call_active(&app.exe_name);
                    signals.display_required = is_display_sleep_prevented();
                }
            }

            match self
                .effective_idle
                .evaluate(now_unix_secs, raw_hid_idle, signals)
            {
                EffectiveIdleDecision::HardAway => (ForegroundSample::Locked, 0),
                EffectiveIdleDecision::Running {
                    effective_idle_secs,
                } => {
                    if effective_idle_secs >= idle_threshold_secs {
                        (
                            ForegroundSample::Idle {
                                idle_secs: effective_idle_secs,
                            },
                            effective_idle_secs,
                        )
                    } else {
                        (fg_sample, effective_idle_secs)
                    }
                }
            }
        }
    }

    #[cfg(windows)]
    fn probe_foreground_window(&mut self) -> (ForegroundSample, bool) {
        let hwnd = unsafe { GetForegroundWindow() };
        if hwnd.is_null() {
            return (ForegroundSample::None, false);
        }

        // Gate out invisible, minimized, or DWM-cloaked (background Virtual Desktop) ghost windows
        unsafe {
            if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 || is_window_cloaked(hwnd) {
                return (ForegroundSample::None, false);
            }
        }

        let mut pid: u32 = 0;
        unsafe {
            GetWindowThreadProcessId(hwnd, &mut pid);
        }
        if pid == 0 {
            return (ForegroundSample::None, false);
        }
        if pid == self.self_pid {
            return (ForegroundSample::SelfOrExcluded, false);
        }

        let fullscreen = is_window_fullscreen(hwnd);
        let exe_path = query_process_image_path(pid);
        let fallback_exe_name = if exe_path.is_none() {
            nt_query_process_exe_name(pid)
        } else {
            None
        };
        let fallback_window_title = if exe_path.is_none() && fallback_exe_name.is_some() {
            read_window_title(hwnd)
        } else {
            None
        };

        let window_class = if exe_path
            .as_deref()
            .and_then(extract_exe_name)
            .as_deref()
            == Some("explorer.exe")
        {
            read_window_class_name(hwnd)
        } else {
            None
        };

        let uwp_child_path = if exe_path
            .as_deref()
            .and_then(extract_exe_name)
            .as_deref()
            == Some("applicationframehost.exe")
        {
            match find_uwp_child_pid(hwnd, pid) {
                Some(child_pid) if child_pid == self.self_pid => {
                    return (ForegroundSample::SelfOrExcluded, false);
                }
                Some(child_pid) => query_process_image_path(child_pid),
                None => None,
            }
        } else {
            None
        };

        let sample = classify_foreground_process(
            exe_path,
            fallback_exe_name,
            fallback_window_title.as_deref(),
            window_class.as_deref(),
            uwp_child_path,
            |path| self.cached_pe_display_name(path),
        );
        (sample, fullscreen)
    }

    #[cfg(windows)]
    fn cached_pe_display_name(&mut self, exe_path: &str) -> Option<String> {
        if let Some(cached) = self.display_name_cache.get(exe_path) {
            return cached.clone();
        }
        let fetched = read_pe_friendly_name(exe_path);
        // Keep cache bounded
        if self.display_name_cache.len() > 256 {
            self.display_name_cache.clear();
        }
        self.display_name_cache
            .insert(exe_path.to_string(), fetched.clone());
        fetched
    }
}

#[cfg(windows)]
fn is_desktop_locked() -> bool {
    unsafe {
        let hdesk = OpenInputDesktop(0, 0, DESKTOP_READOBJECTS);
        if hdesk.is_null() {
            true
        } else {
            CloseDesktop(hdesk);
            false
        }
    }
}

#[cfg(windows)]
fn idle_duration_secs() -> u64 {
    unsafe {
        let mut lii = LASTINPUTINFO {
            cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
            dwTime: 0,
        };
        // Always call GetLastInputInfo BEFORE GetTickCount to minimize future-skew races
        if GetLastInputInfo(&mut lii) == 0 {
            return 0;
        }
        let now_tick = GetTickCount();
        compute_idle_secs_from_ticks(now_tick, lii.dwTime)
    }
}

#[cfg(windows)]
fn is_window_cloaked(hwnd: HWND) -> bool {
    let mut cloaked: u32 = 0;
    let hr = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED as u32,
            &mut cloaked as *mut u32 as *mut core::ffi::c_void,
            std::mem::size_of::<u32>() as u32,
        )
    };
    hr == 0 && cloaked != 0
}

#[cfg(windows)]
fn is_window_fullscreen(hwnd: HWND) -> bool {
    unsafe {
        let mut rect: RECT = std::mem::zeroed();
        let hr = DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS as u32,
            &mut rect as *mut RECT as *mut core::ffi::c_void,
            std::mem::size_of::<RECT>() as u32,
        );
        if hr != 0 && GetWindowRect(hwnd, &mut rect) == 0 {
            return false;
        }

        let hmon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        if hmon.is_null() {
            return false;
        }
        let mut mi: MONITORINFO = std::mem::zeroed();
        mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(hmon, &mut mi) == 0 {
            return false;
        }

        let mon = mi.rcMonitor;
        let mon_w = mon.right - mon.left;
        let mon_h = mon.bottom - mon.top;
        if mon_w <= 0 || mon_h <= 0 {
            return false;
        }

        let win_w = rect.right - rect.left;
        let win_h = rect.bottom - rect.top;
        rect.left <= mon.left + 2
            && rect.top <= mon.top + 2
            && win_w >= mon_w - 4
            && win_h >= mon_h - 4
    }
}

#[cfg(windows)]
fn query_process_image_path(pid: u32) -> Option<String> {
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut buf = vec![0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len);
        CloseHandle(handle);
        if ok == 0 || len == 0 {
            return None;
        }
        buf.truncate(len as usize);
        Some(String::from_utf16_lossy(&buf))
    }
}

/// Non-handle fallback for Protected Processes (PPL) and kernel anti-cheat games (Vanguard,
/// EasyAntiCheat, BattlEye) where `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION)` returns
/// `ERROR_ACCESS_DENIED`. Uses `NtQuerySystemInformation(SystemProcessIdInformation = 88)`
/// to resolve the executable filename without opening a process handle.
#[cfg(windows)]
fn nt_query_process_exe_name(pid: u32) -> Option<String> {
    #[repr(C)]
    struct UnicodeString {
        length: u16,
        maximum_length: u16,
        buffer: *mut u16,
    }

    #[repr(C)]
    struct SystemProcessIdInformation {
        process_id: usize,
        image_name: UnicodeString,
    }

    #[link(name = "ntdll")]
    extern "system" {
        fn NtQuerySystemInformation(
            system_information_class: u32,
            system_information: *mut core::ffi::c_void,
            system_information_length: u32,
            return_length: *mut u32,
        ) -> i32;
    }

    const SYSTEM_PROCESS_ID_INFORMATION: u32 = 88;
    let mut buf = vec![0u16; 1024];
    let mut info = SystemProcessIdInformation {
        process_id: pid as usize,
        image_name: UnicodeString {
            length: 0,
            maximum_length: (buf.len() * 2) as u16,
            buffer: buf.as_mut_ptr(),
        },
    };
    let mut ret_len: u32 = 0;

    let status = unsafe {
        NtQuerySystemInformation(
            SYSTEM_PROCESS_ID_INFORMATION,
            &mut info as *mut _ as *mut core::ffi::c_void,
            std::mem::size_of::<SystemProcessIdInformation>() as u32,
            &mut ret_len,
        )
    };
    if status < 0 || info.image_name.length == 0 {
        return None;
    }

    let char_len = (info.image_name.length as usize / 2).min(buf.len());
    let nt_path = String::from_utf16_lossy(&buf[..char_len]);
    extract_exe_name(&nt_path)
}

#[cfg(windows)]
fn read_window_title(hwnd: HWND) -> Option<String> {
    let mut buf = vec![0u16; 128];
    let len = unsafe { GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
    if len <= 0 {
        return None;
    }
    buf.truncate(len as usize);
    let text = String::from_utf16_lossy(&buf).trim().to_string();
    if text.is_empty() || text.len() > 80 {
        None
    } else {
        Some(text)
    }
}

#[cfg(windows)]
fn extract_exe_name(full_path: &str) -> Option<String> {
    full_path
        .rsplit(['\\', '/'])
        .next()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
}

#[cfg(windows)]
struct UwpSearchCtx {
    host_pid: u32,
    core_window_pid: u32,
    fallback_pid: u32,
}

#[cfg(windows)]
unsafe extern "system" fn enum_uwp_child_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let ctx = &mut *(lparam as *mut UwpSearchCtx);
    let mut pid: u32 = 0;
    GetWindowThreadProcessId(hwnd, &mut pid);
    if pid != 0 && pid != ctx.host_pid {
        if ctx.fallback_pid == 0 {
            ctx.fallback_pid = pid;
        }
        if read_window_class_name(hwnd).as_deref() == Some("Windows.UI.Core.CoreWindow") {
            ctx.core_window_pid = pid;
            return 0; // exact UWP CoreWindow match found; stop enumeration
        }
    }
    1
}

#[cfg(windows)]
fn find_uwp_child_pid(hwnd: HWND, host_pid: u32) -> Option<u32> {
    let mut ctx = UwpSearchCtx {
        host_pid,
        core_window_pid: 0,
        fallback_pid: 0,
    };
    unsafe {
        EnumChildWindows(hwnd, Some(enum_uwp_child_proc), &mut ctx as *mut _ as LPARAM);
    }
    if ctx.core_window_pid != 0 {
        Some(ctx.core_window_pid)
    } else if ctx.fallback_pid != 0 {
        Some(ctx.fallback_pid)
    } else {
        None
    }
}

#[cfg(windows)]
fn read_window_class_name(hwnd: HWND) -> Option<String> {
    let mut buf = vec![0u16; 128];
    let len = unsafe { GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
    if len <= 0 {
        return None;
    }
    buf.truncate(len as usize);
    let s = String::from_utf16_lossy(&buf).trim().to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

#[cfg(windows)]
fn read_pe_friendly_name(exe_path: &str) -> Option<String> {
    let wide_path: Vec<u16> = OsStr::new(exe_path)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    unsafe {
        let mut handle: u32 = 0;
        let size = GetFileVersionInfoSizeW(wide_path.as_ptr(), &mut handle);
        if size == 0 {
            return None;
        }
        let mut data = vec![0u8; size as usize];
        if GetFileVersionInfoW(wide_path.as_ptr(), 0, size, data.as_mut_ptr() as *mut _) == 0 {
            return None;
        }

        // Discover translation codepage table first; fallback to US English (040904B0)
        let trans_query: Vec<u16> = OsStr::new("\\VarFileInfo\\Translation")
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut ptr: *mut core::ffi::c_void = std::ptr::null_mut();
        let mut len: u32 = 0;
        let lang_code = if VerQueryValueW(
            data.as_ptr() as *const _,
            trans_query.as_ptr(),
            &mut ptr,
            &mut len,
        ) != 0
            && len >= 4
            && !ptr.is_null()
        {
            let pair = std::slice::from_raw_parts(ptr as *const u16, 2);
            format!("{:04X}{:04X}", pair[0], pair[1])
        } else {
            "040904B0".to_string()
        };

        for field in ["FileDescription", "ProductName"] {
            let subblock = format!("\\StringFileInfo\\{lang_code}\\{field}");
            let wide_sub: Vec<u16> = OsStr::new(&subblock)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            let mut val_ptr: *mut core::ffi::c_void = std::ptr::null_mut();
            let mut val_len: u32 = 0;
            if VerQueryValueW(
                data.as_ptr() as *const _,
                wide_sub.as_ptr(),
                &mut val_ptr,
                &mut val_len,
            ) != 0
                && val_len > 1
                && !val_ptr.is_null()
            {
                let slice = std::slice::from_raw_parts(val_ptr as *const u16, val_len as usize);
                let text = String::from_utf16_lossy(slice)
                    .trim_matches('\0')
                    .trim()
                    .to_string();
                if !text.is_empty() {
                    return Some(text);
                }
            }
        }
        None
    }
}

/// Pure classification step for resolved foreground process metadata.
/// Keeps Explorer shell-class filtering, UWP child unwrapping, anti-cheat fallback,
/// shell exclusions, and unresolvable-process filtering deterministic and unit-testable.
#[cfg(windows)]
fn classify_foreground_process<F>(
    mut exe_path: Option<String>,
    fallback_exe_name: Option<String>,
    fallback_window_title: Option<&str>,
    window_class: Option<&str>,
    uwp_child_path: Option<String>,
    mut resolve_friendly_name: F,
) -> ForegroundSample
where
    F: FnMut(&str) -> Option<String>,
{
    let mut exe_name = exe_path
        .as_deref()
        .and_then(extract_exe_name)
        .or_else(|| fallback_exe_name.map(|s| s.trim().to_lowercase()));

    // If neither OpenProcess nor NtQuerySystemInformation resolved an exe name,
    // skip rather than fabricating a persistent "Unknown App" record.
    let Some(initial_name) = exe_name.as_deref() else {
        return ForegroundSample::None;
    };

    // Exclude Windows Desktop & Taskbar shell chrome hosted by explorer.exe
    // while keeping real File Explorer windows (e.g. CabinetWClass) tracked.
    if initial_name == "explorer.exe" {
        if let Some(cls) = window_class {
            if is_excluded_explorer_window_class(cls) {
                return ForegroundSample::SelfOrExcluded;
            }
        }
    }

    // Unwrap UWP host windows (ApplicationFrameHost.exe). Skip unresolved transitional
    // frames until the real child process attaches so no temporary `uwp_*` rows are created.
    if initial_name == "applicationframehost.exe" {
        let Some(child_path) = uwp_child_path else {
            return ForegroundSample::None;
        };
        let Some(child_exe) = extract_exe_name(&child_path) else {
            return ForegroundSample::None;
        };
        if child_exe == "applicationframehost.exe" {
            return ForegroundSample::None;
        }
        exe_name = Some(child_exe);
        exe_path = Some(child_path);
    }

    let Some(ref resolved_name) = exe_name else {
        return ForegroundSample::None;
    };
    if is_excluded_process(resolved_name) {
        return ForegroundSample::SelfOrExcluded;
    }

    let friendly = exe_path
        .as_deref()
        .and_then(&mut resolve_friendly_name)
        .or_else(|| {
            fallback_window_title
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
        })
        .unwrap_or_else(|| friendly_name_from_exe(resolved_name));

    ForegroundSample::Active(AppIdentity::normalized(
        Some(resolved_name.as_str()),
        exe_path.as_deref(),
        Some(friendly.as_str()),
    ))
}

#[cfg(test)]
mod unit_tests {
    use super::*;

    #[test]
    fn tick_difference_handles_49_day_wraparound_and_future_skew_race() {
        // Normal progression
        assert_eq!(compute_idle_secs_from_ticks(15_000, 10_000), 5);
        // Exact 32-bit wraparound across u32::MAX -> 0
        assert_eq!(compute_idle_secs_from_ticks(5_000, u32::MAX - 4_999), 10);
        // Documented Microsoft race: dwTime slightly ahead of GetTickCount() by 1ms..50ms
        // MUST return 0, NEVER ~4,294,967s (49.7 days)!
        assert_eq!(compute_idle_secs_from_ticks(10_000, 10_001), 0);
        assert_eq!(compute_idle_secs_from_ticks(10_000, 10_016), 0);
        assert_eq!(compute_idle_secs_from_ticks(0, 16), 0);
    }
}

#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;

    #[test]
    fn probes_real_windows_process_path_nt_fallback_and_pe_friendly_name() {
        let self_path = query_process_image_path(std::process::id());
        assert!(
            self_path.is_some(),
            "should resolve current test process path via PROCESS_QUERY_LIMITED_INFORMATION"
        );

        let nt_exe = nt_query_process_exe_name(std::process::id());
        assert!(
            nt_exe
                .as_deref()
                .map(|s| s.ends_with(".exe"))
                .unwrap_or(false),
            "NtQuerySystemInformation(SystemProcessIdInformation) should resolve current exe, got {:?}",
            nt_exe
        );

        let notepad = r"C:\Windows\System32\notepad.exe";
        if std::path::Path::new(notepad).exists() {
            let friendly = read_pe_friendly_name(notepad);
            assert!(
                friendly
                    .as_deref()
                    .map(|s| s.to_lowercase().contains("notepad"))
                    .unwrap_or(false),
                "expected Notepad PE FileDescription, got {:?}",
                friendly
            );
        }
    }

    #[test]
    fn resolves_protected_anticheat_process_via_nt_fallback() {
        let sample = classify_foreground_process(
            None,
            Some("VALORANT-Win64-Shipping.exe".to_string()),
            Some("VALORANT"),
            None,
            None,
            |_| None,
        );
        match sample {
            ForegroundSample::Active(app) => {
                assert_eq!(app.exe_name, "valorant-win64-shipping.exe");
                assert_eq!(app.display_name, "VALORANT");
                assert!(app.exe_path.is_none());
            }
            other => panic!("expected Active protected game fallback, got {other:?}"),
        }
    }

    #[test]
    fn excludes_desktop_and_taskbar_but_tracks_file_explorer() {
        let explorer = Some(r"C:\Windows\explorer.exe".to_string());

        for shell_class in [
            "Progman",
            "WorkerW",
            "Shell_TrayWnd",
            "Shell_SecondaryTrayWnd",
            "NotifyIconOverflowWindow",
            "TaskListThumbnailWnd",
            "TopLevelWindowForOverflowXamlIsland",
            "XamlExplorerHostIslandWindow",
        ] {
            let sample = classify_foreground_process(
                explorer.clone(),
                None,
                None,
                Some(shell_class),
                None,
                |_| Some("Windows Explorer".to_string()),
            );
            assert_eq!(
                sample,
                ForegroundSample::SelfOrExcluded,
                "explorer shell class {shell_class} must be excluded"
            );
        }

        // Real File Explorer window (CabinetWClass) and unknown classes stay tracked
        for tracked_class in ["CabinetWClass", "ExploreWClass", "#32770"] {
            let sample = classify_foreground_process(
                explorer.clone(),
                None,
                None,
                Some(tracked_class),
                None,
                |_| Some("Windows Explorer".to_string()),
            );
            match sample {
                ForegroundSample::Active(app) => {
                    assert_eq!(app.exe_name, "explorer.exe");
                    assert_eq!(app.display_name, "Windows Explorer");
                }
                other => panic!("expected explorer class {tracked_class} to be tracked, got {other:?}"),
            }
        }
    }

    #[test]
    fn skips_unresolved_uwp_transition_and_stabilizes_resolved_uwp_apps() {
        let host = Some(r"C:\Windows\System32\ApplicationFrameHost.exe".to_string());

        // Unresolved launch/transition frame must NOT mint a temporary `uwp_*` app
        let transitional = classify_foreground_process(host.clone(), None, None, None, None, |_| None);
        assert_eq!(transitional, ForegroundSample::None);

        // Resolved UWP Calculator
        let calc = classify_foreground_process(
            host.clone(),
            None,
            None,
            None,
            Some(r"C:\Program Files\WindowsApps\Microsoft.WindowsCalculator\CalculatorApp.exe".to_string()),
            |_| Some("Calculator".to_string()),
        );
        match calc {
            ForegroundSample::Active(app) => {
                assert_eq!(app.exe_name, "calculatorapp.exe");
                assert_eq!(app.display_name, "Calculator");
                assert!(app.exe_path.is_some());
            }
            other => panic!("expected Active Calculator, got {other:?}"),
        }

        // Resolved UWP Settings
        let settings = classify_foreground_process(
            host,
            None,
            None,
            None,
            Some(r"C:\Windows\ImmersiveControlPanel\SystemSettings.exe".to_string()),
            |_| Some("Settings".to_string()),
        );
        match settings {
            ForegroundSample::Active(app) => {
                assert_eq!(app.exe_name, "systemsettings.exe");
                assert_eq!(app.display_name, "Settings");
                assert!(app.exe_path.is_some());
            }
            other => panic!("expected Active Settings, got {other:?}"),
        }
    }

    #[test]
    fn excludes_win11_shell_and_skips_unresolvable_processes_while_keeping_user_apps() {
        for shell_path in [
            r"C:\Windows\System32\ShellHost.exe",
            r"C:\Windows\System32\PickerHost.exe",
        ] {
            let sample = classify_foreground_process(
                Some(shell_path.to_string()),
                None,
                None,
                None,
                None,
                |_| Some("Shell".to_string()),
            );
            assert_eq!(
                sample,
                ForegroundSample::SelfOrExcluded,
                "{shell_path} must be excluded"
            );
        }

        // Unresolvable protected/system process must NOT create "Unknown App"
        let unresolvable = classify_foreground_process(None, None, None, None, None, |_| None);
        assert_eq!(unresolvable, ForegroundSample::None);

        // Normal user app stays tracked normally
        let chrome = classify_foreground_process(
            Some(r"C:\Program Files\Google\Chrome\Application\chrome.exe".to_string()),
            None,
            None,
            None,
            None,
            |_| Some("Google Chrome".to_string()),
        );
        match chrome {
            ForegroundSample::Active(app) => {
                assert_eq!(app.exe_name, "chrome.exe");
                assert_eq!(app.display_name, "Google Chrome");
            }
            other => panic!("expected Active Chrome, got {other:?}"),
        }
    }

    #[test]
    fn power_monitor_and_audio_probe_start_query_and_shutdown_cleanly() {
        let mut power = SystemPowerMonitor::start();
        let mut audio = AudioActivityProbe::start();
        let _away = power.is_hard_away();
        let _exes = audio.query_audible_exes();
        let _disp = is_display_sleep_prevented();
        let _call = is_foreground_call_active("zoom.exe");
        power.shutdown();
        audio.shutdown();
    }
}

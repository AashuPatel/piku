//! Phase 2 Passive Presence, Modern Standby / Lock Monitor, MTA WASAPI Audio,
//! Filtered Mic/Cam Call Metadata, Non-Admin Display Wake-Lock & XInput Gamepad Probe.
//!
//! Privacy guarantee:
//! - Strictly local-only OS metadata.
//! - NEVER captures microphone audio, webcam frames, or lights up OS privacy LEDs.
//! - Hard overrides (`WTS_SESSION_LOCK`, `GUID_CONSOLE_DISPLAY_STATE == PowerMonitorOff`,
//!   `PBT_APMSUSPEND`) immediately terminate passive credit so overnight autoplay or
//!   controller drift can never inflate daily totals.

#[cfg(windows)]
use std::collections::HashSet;
#[cfg(windows)]
use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
#[cfg(windows)]
use std::sync::{mpsc, Arc};
#[cfg(windows)]
use std::thread::{self, JoinHandle};

/// Minimum raw HID inactivity (seconds) before passive probes (WASAPI/Registry/Power) run.
/// Keeps CPU and COM overhead at 0% during normal active keyboard/mouse use.
pub const PASSIVE_PROBE_ACTIVATION_SECS: u64 = 30;

/// Maximum hands-off duration (seconds) credited via foreground media/audio playback
/// without keyboard/mouse input (60 minutes). Guards against overnight YouTube autoplay.
pub const PASSIVE_MEDIA_MAX_IDLE_SECS: u64 = 3600;

/// Maximum hands-off duration (seconds) credited via verified active call (mic/cam active
/// on foreground app) without keyboard/mouse input (2 hours).
pub const PASSIVE_CALL_MAX_IDLE_SECS: u64 = 7200;

/// Snapshot of passive & hardware presence signals for a single tracking tick.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PassiveSignals {
    /// Hard away: screen locked, monitor powered off (S0ix/display sleep), or system suspended.
    pub hard_away: bool,
    /// An XInput gamepad reported a new packet number since the previous tick.
    pub gamepad_moved: bool,
    /// Foreground app's executable family has an audible, unmuted WASAPI playback stream.
    pub foreground_audio_active: bool,
    /// Foreground app has an active, verified non-virtual mic/webcam handle in CapabilityAccessManager.
    pub foreground_call_active: bool,
    /// Non-admin `CallNtPowerInformation(SystemExecutionState)` reports `ES_DISPLAY_REQUIRED`.
    pub display_required: bool,
    /// Foreground window covers its monitor bounds (fullscreen video / presentation).
    pub foreground_fullscreen: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EffectiveIdleDecision {
    /// Screen locked, monitor off, or suspended — close session immediately.
    HardAway,
    /// System awake & unlocked; `effective_idle_secs` drives idle threshold & rollback accurately.
    Running { effective_idle_secs: u64 },
}

/// Pure, OS-independent state machine that reconciles raw HID inactivity with passive signals.
///
/// Key invariant: when a 45-minute hands-off lecture ends and audio stops, `effective_idle_secs`
/// starts counting from `0` at minute 45 — so subsequent 5-min idle rollback subtracts ONLY
/// the 5 silent post-lecture minutes, NEVER the 45-minute lecture itself.
#[derive(Debug, Default)]
pub struct EffectiveIdleTracker {
    last_confirmed_active_at: Option<i64>,
}

impl EffectiveIdleTracker {
    pub fn new() -> Self {
        Self {
            last_confirmed_active_at: None,
        }
    }

    pub fn evaluate(
        &mut self,
        now_secs: i64,
        raw_hid_idle_secs: u64,
        signals: PassiveSignals,
    ) -> EffectiveIdleDecision {
        if signals.hard_away {
            self.last_confirmed_active_at = None;
            return EffectiveIdleDecision::HardAway;
        }

        // Physical HID input or active gamepad movement resets effective idle to 0.
        if raw_hid_idle_secs == 0 || signals.gamepad_moved {
            self.last_confirmed_active_at = Some(now_secs);
            return EffectiveIdleDecision::Running {
                effective_idle_secs: 0,
            };
        }

        // Below passive activation threshold: stay synchronized with raw HID idle.
        if raw_hid_idle_secs < PASSIVE_PROBE_ACTIVATION_SECS {
            let inferred_last = now_secs.saturating_sub(raw_hid_idle_secs as i64);
            let effective = match self.last_confirmed_active_at {
                Some(prev) if prev > inferred_last => {
                    now_secs.saturating_sub(prev).max(0) as u64
                }
                _ => {
                    self.last_confirmed_active_at = Some(inferred_last);
                    raw_hid_idle_secs
                }
            };
            return EffectiveIdleDecision::Running {
                effective_idle_secs: effective.min(raw_hid_idle_secs),
            };
        }

        let call_engaged =
            signals.foreground_call_active && raw_hid_idle_secs <= PASSIVE_CALL_MAX_IDLE_SECS;
        let media_engaged = (signals.foreground_audio_active
            || (signals.display_required && signals.foreground_fullscreen))
            && raw_hid_idle_secs <= PASSIVE_MEDIA_MAX_IDLE_SECS;

        if call_engaged || media_engaged {
            self.last_confirmed_active_at = Some(now_secs);
            return EffectiveIdleDecision::Running {
                effective_idle_secs: 0,
            };
        }

        // Passive engagement ended or hit its hands-off safety cap: count effective idle
        // strictly from `last_confirmed_active_at`, never exceeding `raw_hid_idle_secs`.
        let effective = match self.last_confirmed_active_at {
            Some(last) => now_secs.saturating_sub(last).max(0) as u64,
            None => raw_hid_idle_secs,
        };
        EffectiveIdleDecision::Running {
            effective_idle_secs: effective.min(raw_hid_idle_secs),
        }
    }
}

/// Always-on virtual audio/video drivers and background tools excluded from live-call mic/cam detection
/// because they hold persistent open handles (`LastUsedTimeStop == 0`) 24/7.
pub fn is_excluded_virtual_device_app(exe_name_lower: &str) -> bool {
    matches!(
        exe_name_lower,
        "krisp.exe"
            | "nvidia broadcast.exe"
            | "nvidiabroadcast.exe"
            | "nvidia broadcast ui.exe"
            | "rtxvoice.exe"
            | "obs64.exe"
            | "obs32.exe"
            | "streamlabs obs.exe"
            | "svchost.exe"
            | "audiodg.exe"
            | "camerahost.exe"
            | "windowscamera.exe"
            | "steelseriesgg.exe"
            | "steelseriessonard.exe"
    ) || exe_name_lower.starts_with("voicemeeter")
}

/// Extract normalized lowercase executable filename from a `CapabilityAccessManager` NonPackaged
/// registry subkey name (e.g. `C:#Program Files#Zoom#bin#Zoom.exe` -> `zoom.exe`).
pub fn exe_name_from_consent_subkey(subkey: &str) -> Option<String> {
    let tail = subkey
        .rsplit(['#', '\\', '/'])
        .next()?
        .trim()
        .to_lowercase();
    if tail.ends_with(".exe") && tail.len() > 4 {
        Some(tail)
    } else {
        None
    }
}

// ============================================================================
// Windows-only Native Monitors & Probes
// ============================================================================

#[cfg(windows)]
mod win_impl {
    use super::*;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::Media::Audio::Endpoints::{IAudioEndpointVolume, IAudioMeterInformation};
    use windows::Win32::Media::Audio::{
        eRender, AudioSessionStateActive, IAudioSessionControl2, IAudioSessionManager2,
        IMMDeviceEnumerator, ISimpleAudioVolume, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED,
    };
    use windows::core::Interface;
    use windows_sys::Win32::Foundation::{CloseHandle, HWND, LPARAM, LRESULT, S_OK, WPARAM};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Power::{
        CallNtPowerInformation, RegisterPowerSettingNotification,
        RegisterSuspendResumeNotification, SystemExecutionState,
        UnregisterPowerSettingNotification, UnregisterSuspendResumeNotification,
        ES_DISPLAY_REQUIRED, POWERBROADCAST_SETTING,
    };
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegEnumKeyExW, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER,
        KEY_READ, REG_QWORD,
    };
    use windows_sys::Win32::System::RemoteDesktop::{
        WTSRegisterSessionNotification, WTSUnRegisterSessionNotification, NOTIFY_FOR_THIS_SESSION,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::Input::XboxController::{XInputGetState, XINPUT_STATE};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW,
        PostMessageW, PostQuitMessage, RegisterClassW, TranslateMessage, UnregisterClassW,
        DEVICE_NOTIFY_WINDOW_HANDLE, MSG, PBT_APMRESUMESUSPEND, PBT_APMSUSPEND,
        PBT_POWERSETTINGCHANGE, WM_CLOSE, WM_DESTROY, WM_POWERBROADCAST, WM_WTSSESSION_CHANGE,
        WNDCLASSW, WTS_CONSOLE_CONNECT, WTS_CONSOLE_DISCONNECT, WTS_REMOTE_CONNECT,
        WTS_REMOTE_DISCONNECT, WTS_SESSION_LOCK, WTS_SESSION_LOGOFF, WTS_SESSION_UNLOCK,
    };

    /// `{6FE69556-704A-47A0-8F24-C28D936FDA47}` — `GUID_CONSOLE_DISPLAY_STATE`
    /// Reports `0 = Off`, `1 = On`, `2 = Dimmed` under Modern Standby (S0ix) & monitor sleep.
    const GUID_CONSOLE_DISPLAY_STATE_SYS: windows_sys::core::GUID = windows_sys::core::GUID {
        data1: 0x6FE69556,
        data2: 0x704A,
        data3: 0x47A0,
        data4: [0x8F, 0x24, 0xC2, 0x8D, 0x93, 0x6F, 0xDA, 0x47],
    };

    /// Shared lock-free power & session lock flags updated by the hidden Win32 monitor window.
    #[derive(Default)]
    pub struct PowerMonitorFlags {
        pub locked: AtomicBool,
        pub display_off: AtomicBool,
        pub suspended: AtomicBool,
    }

    impl PowerMonitorFlags {
        pub fn is_hard_away(&self) -> bool {
            self.locked.load(Ordering::Relaxed)
                || self.display_off.load(Ordering::Relaxed)
                || self.suspended.load(Ordering::Relaxed)
        }
    }

    /// Hidden normal top-level Win32 window (NOT `HWND_MESSAGE`, which drops broadcasts!)
    /// listening to `WM_WTSSESSION_CHANGE` and `WM_POWERBROADCAST`.
    pub struct SystemPowerMonitor {
        flags: Arc<PowerMonitorFlags>,
        hwnd: Arc<AtomicIsize>,
        stop_requested: Arc<AtomicBool>,
        thread: Option<JoinHandle<()>>,
    }

    struct MonitorWindowState {
        flags: Arc<PowerMonitorFlags>,
        wts_registered: bool,
        display_notify: isize,
        suspend_notify: isize,
    }

    impl SystemPowerMonitor {
        pub fn start() -> Self {
            let flags = Arc::new(PowerMonitorFlags::default());
            let hwnd_cell = Arc::new(AtomicIsize::new(0));
            let stop_requested = Arc::new(AtomicBool::new(false));
            let flags_bg = Arc::clone(&flags);
            let hwnd_bg = Arc::clone(&hwnd_cell);
            let stop_bg = Arc::clone(&stop_requested);

            let thread = thread::Builder::new()
                .name("piku-power-monitor".to_string())
                .spawn(move || {
                    run_power_monitor_loop(flags_bg, hwnd_bg, stop_bg);
                })
                .ok();

            Self {
                flags,
                hwnd: hwnd_cell,
                stop_requested,
                thread,
            }
        }

        pub fn is_hard_away(&self) -> bool {
            self.flags.is_hard_away()
        }

        pub fn shutdown(&mut self) {
            self.stop_requested.store(true, Ordering::SeqCst);
            let raw_hwnd = self.hwnd.swap(0, Ordering::SeqCst);
            if raw_hwnd != 0 {
                unsafe {
                    PostMessageW(raw_hwnd as HWND, WM_CLOSE, 0, 0);
                }
            }
            if let Some(handle) = self.thread.take() {
                let _ = handle.join();
            }
        }
    }

    impl Drop for SystemPowerMonitor {
        fn drop(&mut self) {
            self.shutdown();
        }
    }

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    unsafe extern "system" fn power_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        let ptr = windows_sys::Win32::UI::WindowsAndMessaging::GetWindowLongPtrW(
            hwnd,
            windows_sys::Win32::UI::WindowsAndMessaging::GWLP_USERDATA,
        ) as *mut MonitorWindowState;

        match msg {
            WM_WTSSESSION_CHANGE if !ptr.is_null() => {
                let state = &*ptr;
                match wparam as u32 {
                    WTS_SESSION_LOCK
                    | WTS_CONSOLE_DISCONNECT
                    | WTS_REMOTE_DISCONNECT
                    | WTS_SESSION_LOGOFF => {
                        state.flags.locked.store(true, Ordering::Relaxed);
                    }
                    WTS_SESSION_UNLOCK | WTS_CONSOLE_CONNECT | WTS_REMOTE_CONNECT => {
                        state.flags.locked.store(false, Ordering::Relaxed);
                    }
                    _ => {}
                }
                0
            }
            WM_POWERBROADCAST if !ptr.is_null() => {
                let state = &*ptr;
                match wparam as u32 {
                    PBT_APMSUSPEND => {
                        state.flags.suspended.store(true, Ordering::Relaxed);
                    }
                    // Intentionally ignore PBT_APMRESUMEAUTOMATIC (unattended Modern Standby wake)
                    PBT_APMRESUMESUSPEND => {
                        state.flags.suspended.store(false, Ordering::Relaxed);
                    }
                    PBT_POWERSETTINGCHANGE if lparam != 0 => {
                        let setting = &*(lparam as *const POWERBROADCAST_SETTING);
                        if setting.PowerSetting.data1 == GUID_CONSOLE_DISPLAY_STATE_SYS.data1
                            && setting.PowerSetting.data2 == GUID_CONSOLE_DISPLAY_STATE_SYS.data2
                            && setting.PowerSetting.data3 == GUID_CONSOLE_DISPLAY_STATE_SYS.data3
                            && setting.PowerSetting.data4 == GUID_CONSOLE_DISPLAY_STATE_SYS.data4
                            && setting.DataLength >= 4
                        {
                            let val = *(setting.Data.as_ptr() as *const u32);
                            // 0 = PowerMonitorOff, 1 = PowerMonitorOn, 2 = PowerMonitorDim
                            state.flags.display_off.store(val == 0, Ordering::Relaxed);
                        }
                    }
                    _ => {}
                }
                1
            }
            WM_CLOSE => {
                DestroyWindow(hwnd);
                0
            }
            WM_DESTROY => {
                if !ptr.is_null() {
                    let state = Box::from_raw(ptr);
                    windows_sys::Win32::UI::WindowsAndMessaging::SetWindowLongPtrW(
                        hwnd,
                        windows_sys::Win32::UI::WindowsAndMessaging::GWLP_USERDATA,
                        0,
                    );
                    if state.wts_registered {
                        WTSUnRegisterSessionNotification(hwnd);
                    }
                    if state.display_notify != 0 {
                        UnregisterPowerSettingNotification(state.display_notify);
                    }
                    if state.suspend_notify != 0 {
                        UnregisterSuspendResumeNotification(state.suspend_notify);
                    }
                }
                PostQuitMessage(0);
                0
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    fn run_power_monitor_loop(
        flags: Arc<PowerMonitorFlags>,
        hwnd_cell: Arc<AtomicIsize>,
        stop_requested: Arc<AtomicBool>,
    ) {
        if stop_requested.load(Ordering::SeqCst) {
            return;
        }
        // Unique class name per thread instance to avoid collisions in unit tests
        let class_name = format!(
            "PikuPowerMonitorWnd_{}_{:?}",
            std::process::id(),
            thread::current().id()
        );
        let wide_class = to_wide(&class_name);
        let wide_title = to_wide("PikuPowerMonitor");

        unsafe {
            let wc = WNDCLASSW {
                style: 0,
                lpfnWndProc: Some(power_wnd_proc),
                cbClsExtra: 0,
                cbWndExtra: 0,
                hInstance: std::ptr::null_mut(),
                hIcon: std::ptr::null_mut(),
                hCursor: std::ptr::null_mut(),
                hbrBackground: std::ptr::null_mut(),
                lpszMenuName: std::ptr::null(),
                lpszClassName: wide_class.as_ptr(),
            };
            RegisterClassW(&wc);

            // Hidden normal top-level window (hwndParent = NULL, NOT HWND_MESSAGE!)
            // so Windows routes WM_POWERBROADCAST and WM_WTSSESSION_CHANGE reliably.
            let hwnd = CreateWindowExW(
                0,
                wide_class.as_ptr(),
                wide_title.as_ptr(),
                0,
                0,
                0,
                0,
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null(),
            );
            if hwnd.is_null() {
                UnregisterClassW(wide_class.as_ptr(), std::ptr::null_mut());
                return;
            }

            // Retry WTS registration briefly in case TermService RPC is still booting at logon
            let mut wts_registered = false;
            for _ in 0..5 {
                if stop_requested.load(Ordering::SeqCst) {
                    break;
                }
                if WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION) != 0 {
                    wts_registered = true;
                    break;
                }
                thread::sleep(std::time::Duration::from_millis(150));
            }

            let display_notify = RegisterPowerSettingNotification(
                hwnd as *mut core::ffi::c_void,
                &GUID_CONSOLE_DISPLAY_STATE_SYS,
                DEVICE_NOTIFY_WINDOW_HANDLE,
            );
            let suspend_notify = RegisterSuspendResumeNotification(
                hwnd as *mut core::ffi::c_void,
                DEVICE_NOTIFY_WINDOW_HANDLE,
            );

            let boxed_state = Box::new(MonitorWindowState {
                flags,
                wts_registered,
                display_notify,
                suspend_notify,
            });
            windows_sys::Win32::UI::WindowsAndMessaging::SetWindowLongPtrW(
                hwnd,
                windows_sys::Win32::UI::WindowsAndMessaging::GWLP_USERDATA,
                Box::into_raw(boxed_state) as isize,
            );
            hwnd_cell.store(hwnd as isize, Ordering::SeqCst);
            if stop_requested.load(Ordering::SeqCst) {
                if hwnd_cell.swap(0, Ordering::SeqCst) != 0 {
                    DestroyWindow(hwnd);
                }
            }

            let mut msg: MSG = std::mem::zeroed();
            while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }

            hwnd_cell.store(0, Ordering::SeqCst);
            UnregisterClassW(wide_class.as_ptr(), std::ptr::null_mut());
        }
    }

    // ------------------------------------------------------------------------
    // Dedicated MTA WASAPI Audible Exe Probe (Zero STA/Tauri COM Conflicts!)
    // ------------------------------------------------------------------------

    enum AudioCmd {
        QueryAudibleExes(mpsc::Sender<HashSet<String>>),
        Shutdown,
    }

    pub struct AudioActivityProbe {
        tx: Option<mpsc::Sender<AudioCmd>>,
        thread: Option<JoinHandle<()>>,
    }

    impl AudioActivityProbe {
        pub fn start() -> Self {
            let (tx, rx) = mpsc::channel::<AudioCmd>();
            let thread = thread::Builder::new()
                .name("piku-audio-probe".to_string())
                .spawn(move || {
                    run_mta_audio_loop(rx);
                })
                .ok();
            Self {
                tx: Some(tx),
                thread,
            }
        }

        /// Query currently audible, unmuted render executable names (lowercase).
        /// Fast, bounded timeout so a stuck audio driver can never block tracking ticks.
        pub fn query_audible_exes(&self) -> HashSet<String> {
            let Some(tx) = self.tx.as_ref() else {
                return HashSet::new();
            };
            let (resp_tx, resp_rx) = mpsc::channel();
            if tx.send(AudioCmd::QueryAudibleExes(resp_tx)).is_err() {
                return HashSet::new();
            }
            resp_rx
                .recv_timeout(std::time::Duration::from_millis(250))
                .unwrap_or_default()
        }

        pub fn shutdown(&mut self) {
            if let Some(tx) = self.tx.take() {
                let _ = tx.send(AudioCmd::Shutdown);
            }
            if let Some(handle) = self.thread.take() {
                let _ = handle.join();
            }
        }
    }

    impl Drop for AudioActivityProbe {
        fn drop(&mut self) {
            self.shutdown();
        }
    }

    fn run_mta_audio_loop(rx: mpsc::Receiver<AudioCmd>) {
        unsafe {
            let init_hr = CoInitializeEx(None, COINIT_MULTITHREADED);
            let should_uninit = init_hr.is_ok();

            while let Ok(cmd) = rx.recv() {
                match cmd {
                    AudioCmd::QueryAudibleExes(reply) => {
                        let exes = enumerate_audible_render_exes();
                        let _ = reply.send(exes);
                    }
                    AudioCmd::Shutdown => break,
                }
            }

            if should_uninit {
                CoUninitialize();
            }
        }
    }

    /// Enumerate ALL active render audio endpoints (covering speakers, HDMI, Bluetooth A2DP
    /// `eMultimedia`, AND Bluetooth HFP `eCommunications` headsets) and apply the 4-Condition
    /// Audibility Gate to return lowercase `.exe` names of actively audible apps.
    unsafe fn enumerate_audible_render_exes() -> HashSet<String> {
        let mut audible = HashSet::new();

        let Ok(enumerator): windows::core::Result<IMMDeviceEnumerator> =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
        else {
            return audible;
        };

        let Ok(collection) = enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE) else {
            return audible;
        };

        let Ok(dev_count) = collection.GetCount() else {
            return audible;
        };

        for dev_idx in 0..dev_count {
            let Ok(device) = collection.Item(dev_idx) else {
                continue;
            };

            // Endpoint-level mute/volume check (GetPeakValue is pre-volume & pre-mute!)
            if let Ok(ep_vol) = device.Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None) {
                let muted = ep_vol.GetMute().map(|b| b.as_bool()).unwrap_or(false);
                let vol = ep_vol.GetMasterVolumeLevelScalar().unwrap_or(1.0);
                if muted || vol <= 0.001 {
                    continue;
                }
            }

            let Ok(mgr) = device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else {
                continue;
            };
            let Ok(sess_enum) = mgr.GetSessionEnumerator() else {
                continue;
            };
            let Ok(sess_count) = sess_enum.GetCount() else {
                continue;
            };

            for s_idx in 0..sess_count {
                let Ok(ctrl) = sess_enum.GetSession(s_idx) else {
                    continue;
                };

                // Gate 1: Must be AudioSessionStateActive
                let Ok(state) = ctrl.GetState() else {
                    continue;
                };
                if state != AudioSessionStateActive {
                    continue;
                }

                // Gate 2: Exclude Windows System Sounds
                let Ok(ctrl2) = ctrl.cast::<IAudioSessionControl2>() else {
                    continue;
                };
                if ctrl2.IsSystemSoundsSession().0 == S_OK {
                    continue;
                }

                // Gate 3: Session must not be muted or zero volume
                if let Ok(s_vol) = ctrl.cast::<ISimpleAudioVolume>() {
                    let s_muted = s_vol.GetMute().map(|b| b.as_bool()).unwrap_or(false);
                    let s_level = s_vol.GetMasterVolume().unwrap_or(1.0);
                    if s_muted || s_level <= 0.001 {
                        continue;
                    }
                }

                // Gate 4: Real audio signal peak > noise floor (filters silent active WebRTC/tabs)
                let peak = ctrl
                    .cast::<IAudioMeterInformation>()
                    .and_then(|m| m.GetPeakValue())
                    .unwrap_or(0.0);
                if peak <= 0.0005 {
                    continue;
                }

                if let Ok(pid) = ctrl2.GetProcessId() {
                    if pid != 0 {
                        if let Some(exe) = query_exe_name_for_pid(pid) {
                            audible.insert(exe);
                        }
                    }
                }
            }
        }

        audible
    }

    fn query_exe_name_for_pid(pid: u32) -> Option<String> {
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
            let path = String::from_utf16_lossy(&buf);
            path.rsplit(['\\', '/'])
                .next()
                .map(|s| s.trim().to_lowercase())
                .filter(|s| !s.is_empty())
        }
    }

    // ------------------------------------------------------------------------
    // Privacy-Safe Mic / Webcam Call Metadata (Registry-only, ZERO LEDs!)
    // ------------------------------------------------------------------------

    /// Returns true if `target_exe_lower` currently has an active microphone or webcam
    /// consent session (`LastUsedTimeStart > 0 && LastUsedTimeStop == 0`), is NOT an
    /// always-on virtual driver (Krisp/OBS/NVIDIA Broadcast/Voicemeeter), AND is genuinely
    /// running right now (filters crashed zombie handles).
    pub fn is_foreground_call_active(target_exe_lower: &str) -> bool {
        if target_exe_lower.is_empty() || is_excluded_virtual_device_app(target_exe_lower) {
            return false;
        }

        let active_exes = query_active_consent_exes();
        if !active_exes.contains(target_exe_lower) {
            return false;
        }

        // Cross-check process list so crashed apps with stale LastUsedTimeStop == 0 never match
        running_exe_names().contains(target_exe_lower)
    }

    fn query_active_consent_exes() -> HashSet<String> {
        let mut out = HashSet::new();
        for cap in ["microphone", "webcam"] {
            let non_packaged = format!(
                "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\{cap}\\NonPackaged"
            );
            scan_consent_store_subkeys(&non_packaged, &mut out);
        }
        out
    }

    fn scan_consent_store_subkeys(parent_path: &str, out: &mut HashSet<String>) {
        let wide_parent = to_wide(parent_path);
        unsafe {
            let mut parent_key: HKEY = std::ptr::null_mut();
            if RegOpenKeyExW(
                HKEY_CURRENT_USER,
                wide_parent.as_ptr(),
                0,
                KEY_READ,
                &mut parent_key,
            ) != 0
            {
                return;
            }

            let mut idx: u32 = 0;
            let mut name_buf = vec![0u16; 512];
            loop {
                let mut name_len = name_buf.len() as u32;
                let rc = RegEnumKeyExW(
                    parent_key,
                    idx,
                    name_buf.as_mut_ptr(),
                    &mut name_len,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                );
                if rc != 0 {
                    break;
                }
                idx += 1;

                let sub_name = String::from_utf16_lossy(&name_buf[..name_len as usize]);
                if let Some(exe) = exe_name_from_consent_subkey(&sub_name) {
                    if !is_excluded_virtual_device_app(&exe) {
                        let wide_sub = to_wide(&sub_name);
                        let mut sub_key: HKEY = std::ptr::null_mut();
                        if RegOpenKeyExW(
                            parent_key,
                            wide_sub.as_ptr(),
                            0,
                            KEY_READ,
                            &mut sub_key,
                        ) == 0
                        {
                            let start = read_reg_qword(sub_key, "LastUsedTimeStart").unwrap_or(0);
                            let stop = read_reg_qword(sub_key, "LastUsedTimeStop").unwrap_or(1);
                            RegCloseKey(sub_key);
                            if start > 0 && stop == 0 {
                                out.insert(exe);
                            }
                        }
                    }
                }
            }

            RegCloseKey(parent_key);
        }
    }

    unsafe fn read_reg_qword(key: HKEY, value_name: &str) -> Option<u64> {
        let wide_val = to_wide(value_name);
        let mut reg_type: u32 = 0;
        let mut data: u64 = 0;
        let mut data_len: u32 = std::mem::size_of::<u64>() as u32;
        let rc = RegQueryValueExW(
            key,
            wide_val.as_ptr(),
            std::ptr::null_mut(),
            &mut reg_type,
            &mut data as *mut u64 as *mut u8,
            &mut data_len,
        );
        if rc == 0 && reg_type == REG_QWORD && data_len == 8 {
            Some(data)
        } else {
            None
        }
    }

    fn running_exe_names() -> HashSet<String> {
        let mut out = HashSet::new();
        unsafe {
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snap.is_null() || snap == (-1isize as *mut core::ffi::c_void) {
                return out;
            }
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            if Process32FirstW(snap, &mut entry) != 0 {
                loop {
                    let nul_pos = entry
                        .szExeFile
                        .iter()
                        .position(|&c| c == 0)
                        .unwrap_or(entry.szExeFile.len());
                    let name = String::from_utf16_lossy(&entry.szExeFile[..nul_pos])
                        .trim()
                        .to_lowercase();
                    if !name.is_empty() {
                        out.insert(name);
                    }
                    if Process32NextW(snap, &mut entry) == 0 {
                        break;
                    }
                }
            }
            CloseHandle(snap);
        }
        out
    }

    // ------------------------------------------------------------------------
    // Non-Admin Display Wake-Lock & XInput Gamepad Monitor
    // ------------------------------------------------------------------------

    /// Non-admin check for `ES_DISPLAY_REQUIRED` via `CallNtPowerInformation(SystemExecutionState)`.
    pub fn is_display_sleep_prevented() -> bool {
        unsafe {
            let mut state: u32 = 0;
            let status = CallNtPowerInformation(
                SystemExecutionState,
                std::ptr::null(),
                0,
                &mut state as *mut u32 as *mut core::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            );
            status == 0 && (state & ES_DISPLAY_REQUIRED) != 0
        }
    }

    /// Lightweight XInput gamepad activity tracker (slots 0..4).
    /// Returns `true` ONLY when a connected controller's `dwPacketNumber` actually changed
    /// since the previous tick (stationary/disconnected controllers return `false`).
    #[derive(Default)]
    pub struct XInputGamepadMonitor {
        last_packets: [Option<u32>; 4],
    }

    impl XInputGamepadMonitor {
        pub fn new() -> Self {
            Self::default()
        }

        pub fn poll_moved(&mut self) -> bool {
            let mut moved = false;
            for slot in 0..4u32 {
                let mut state: XINPUT_STATE = unsafe { std::mem::zeroed() };
                let rc = unsafe { XInputGetState(slot, &mut state) };
                if rc == 0 {
                    if let Some(prev) = self.last_packets[slot as usize] {
                        if prev != state.dwPacketNumber {
                            moved = true;
                        }
                    }
                    self.last_packets[slot as usize] = Some(state.dwPacketNumber);
                } else {
                    self.last_packets[slot as usize] = None;
                }
            }
            moved
        }
    }
}

#[cfg(windows)]
pub use win_impl::{
    is_display_sleep_prevented, is_foreground_call_active, AudioActivityProbe, SystemPowerMonitor,
    XInputGamepadMonitor,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lecture_45m_then_5m_silence_rolls_back_only_5m_not_lecture() {
        let mut tracker = EffectiveIdleTracker::new();
        let base = 1_700_000_000i64;

        // User starts lecture with click at t=0
        assert_eq!(
            tracker.evaluate(base, 0, PassiveSignals::default()),
            EffectiveIdleDecision::Running {
                effective_idle_secs: 0
            }
        );

        // 0:01..45:00 hands-off watching lecture (foreground audio playing)
        for sec in 1..=2700i64 {
            let sig = PassiveSignals {
                foreground_audio_active: true,
                ..Default::default()
            };
            let dec = tracker.evaluate(base + sec, sec as u64, sig);
            if sec >= PASSIVE_PROBE_ACTIVATION_SECS as i64 {
                assert_eq!(
                    dec,
                    EffectiveIdleDecision::Running {
                        effective_idle_secs: 0
                    }
                );
            }
        }

        // Video finishes at t=2700s -> audio stops, user stays hands-off for 5 more minutes
        for extra in 1..=300i64 {
            let dec = tracker.evaluate(
                base + 2700 + extra,
                (2700 + extra) as u64,
                PassiveSignals::default(),
            );
            assert_eq!(
                dec,
                EffectiveIdleDecision::Running {
                    effective_idle_secs: extra as u64
                },
                "effective idle must count ONLY post-lecture silence ({extra}s), never the 2700s lecture"
            );
        }
    }

    #[test]
    fn overnight_autoplay_hits_60m_cap_and_stops_extending_idle() {
        let mut tracker = EffectiveIdleTracker::new();
        let base = 1_700_000_000i64;

        tracker.evaluate(base, 0, PassiveSignals::default());

        // At 60m exact (3600s), still within media cap
        let at_cap = tracker.evaluate(
            base + 3600,
            3600,
            PassiveSignals {
                foreground_audio_active: true,
                ..Default::default()
            },
        );
        assert_eq!(
            at_cap,
            EffectiveIdleDecision::Running {
                effective_idle_secs: 0
            }
        );

        // At 65m (3900s), cap exceeded at 3600s -> effective idle = 300s (triggers idle rollback of 60..65m)
        let after_cap = tracker.evaluate(
            base + 3900,
            3900,
            PassiveSignals {
                foreground_audio_active: true,
                ..Default::default()
            },
        );
        assert_eq!(
            after_cap,
            EffectiveIdleDecision::Running {
                effective_idle_secs: 300
            }
        );
    }

    #[test]
    fn hard_away_monitor_off_overrides_audio_call_and_gamepad() {
        let mut tracker = EffectiveIdleTracker::new();
        let base = 1_700_000_000i64;
        let dec = tracker.evaluate(
            base,
            0,
            PassiveSignals {
                hard_away: true,
                gamepad_moved: true,
                foreground_audio_active: true,
                foreground_call_active: true,
                display_required: true,
                foreground_fullscreen: true,
            },
        );
        assert_eq!(dec, EffectiveIdleDecision::HardAway);
    }

    #[test]
    fn verified_call_extends_up_to_2h_cap() {
        let mut tracker = EffectiveIdleTracker::new();
        let base = 1_700_000_000i64;
        tracker.evaluate(base, 0, PassiveSignals::default());

        // 90 minutes into a Zoom class with mic/cam active -> still engaged
        assert_eq!(
            tracker.evaluate(
                base + 5400,
                5400,
                PassiveSignals {
                    foreground_call_active: true,
                    ..Default::default()
                }
            ),
            EffectiveIdleDecision::Running {
                effective_idle_secs: 0
            }
        );
    }

    #[test]
    fn gamepad_movement_resets_effective_idle() {
        let mut tracker = EffectiveIdleTracker::new();
        let base = 1_700_000_000i64;
        assert_eq!(
            tracker.evaluate(
                base + 600,
                600,
                PassiveSignals {
                    gamepad_moved: true,
                    ..Default::default()
                }
            ),
            EffectiveIdleDecision::Running {
                effective_idle_secs: 0
            }
        );
        // Put controller down for 300s -> effective idle is 300s
        assert_eq!(
            tracker.evaluate(base + 900, 900, PassiveSignals::default()),
            EffectiveIdleDecision::Running {
                effective_idle_secs: 300
            }
        );
    }

    #[test]
    fn virtual_mic_drivers_and_consent_subkey_parsing() {
        assert!(is_excluded_virtual_device_app("krisp.exe"));
        assert!(is_excluded_virtual_device_app("nvidia broadcast.exe"));
        assert!(is_excluded_virtual_device_app("obs64.exe"));
        assert!(is_excluded_virtual_device_app("voicemeeter8.exe"));
        assert!(!is_excluded_virtual_device_app("zoom.exe"));
        assert!(!is_excluded_virtual_device_app("chrome.exe"));

        assert_eq!(
            exe_name_from_consent_subkey("C:#Program Files#Zoom#bin#Zoom.exe"),
            Some("zoom.exe".to_string())
        );
        assert_eq!(exe_name_from_consent_subkey("invalid_key"), None);
    }
}

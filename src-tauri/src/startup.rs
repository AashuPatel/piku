use std::path::Path;

#[cfg(windows)]
use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, ERROR_FILE_NOT_FOUND, HANDLE,
};
#[cfg(windows)]
use windows_sys::Win32::System::Registry::{
    RegCloseKey, RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW, HKEY,
    HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE, REG_SZ,
};

#[cfg(windows)]
#[link(name = "kernel32")]
extern "system" {
    fn CreateMutexW(
        lp_mutex_attributes: *const std::ffi::c_void,
        b_initial_owner: i32,
        lp_name: *const u16,
    ) -> HANDLE;
    fn GetCurrentPackageFullName(
        package_full_name_length: *mut u32,
        package_full_name: *mut u16,
    ) -> i32;
    fn LoadLibraryW(lp_lib_file_name: *const u16) -> *mut std::ffi::c_void;
    fn GetProcAddress(
        h_module: *mut std::ffi::c_void,
        lp_proc_name: *const u8,
    ) -> *const std::ffi::c_void;
}

#[cfg(windows)]
#[repr(C)]
#[derive(Clone, Copy)]
struct Guid {
    data1: u32,
    data2: u16,
    data3: u16,
    data4: [u8; 8],
}

#[cfg(windows)]
const APPMODEL_ERROR_NO_PACKAGE: i32 = 15700;
#[cfg(windows)]
const MSIX_STARTUP_TASK_ID: &str = "PikuStartupTask";
#[cfg(windows)]
const SINGLE_INSTANCE_MUTEX: &str = "Local\\com.piku.desktop.single_instance";
#[cfg(windows)]
const RUN_SUBKEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
#[cfg(windows)]
const RUN_VALUE_NAME: &str = "Piku";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReconcileOutcome {
    Unchanged,
    UpdatedStale,
    RestoredMissing,
    RemovedStale,
}

/// Native per-session Windows named mutex guard preventing duplicate Piku instances.
/// Uses `bInitialOwner = FALSE` so ownership/abandonment deadlocks cannot occur;
/// the kernel releases the handle automatically on process exit or Drop.
pub struct SingleInstanceGuard {
    #[cfg(windows)]
    handle: HANDLE,
}

impl SingleInstanceGuard {
    pub fn acquire() -> Option<Self> {
        #[cfg(windows)]
        {
            Self::acquire_named(SINGLE_INSTANCE_MUTEX)
        }
        #[cfg(not(windows))]
        {
            Some(Self {})
        }
    }

    #[cfg(windows)]
    fn acquire_named(name: &str) -> Option<Self> {
        let name_w = to_wide_null(name);
        let handle = unsafe { CreateMutexW(std::ptr::null(), 0, name_w.as_ptr()) };
        if handle.is_null() {
            // Unexpected OS error: fail-open rather than preventing the user from launching Piku
            return Some(Self {
                handle: std::ptr::null_mut(),
            });
        }
        let last_err = unsafe { GetLastError() };
        if last_err == ERROR_ALREADY_EXISTS {
            unsafe {
                CloseHandle(handle);
            }
            return None;
        }
        Some(Self { handle })
    }
}

#[cfg(windows)]
impl Drop for SingleInstanceGuard {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            unsafe {
                CloseHandle(self.handle);
            }
            self.handle = std::ptr::null_mut();
        }
    }
}

pub fn format_startup_command(exe_path: &Path) -> String {
    format!("\"{}\"", exe_path.display())
}

/// Returns true when Piku is executing inside a packaged MSIX / Microsoft Store container.
pub fn is_packaged_msix() -> bool {
    #[cfg(windows)]
    {
        let mut len: u32 = 0;
        let rc = unsafe { GetCurrentPackageFullName(&mut len, std::ptr::null_mut()) };
        rc != APPMODEL_ERROR_NO_PACKAGE
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[cfg(windows)]
mod msix_startup {
    use super::*;
    use std::ffi::c_void;
    use std::time::{Duration, Instant};

    // Official Windows SDK IIDs (verified against Windows Kits 10.0.19041.0 winrt headers)
    const IID_ISTARTUP_TASK_STATICS: Guid = Guid {
        data1: 0xee5b60bd,
        data2: 0xa148,
        data3: 0x41a7,
        data4: [0xb2, 0x6e, 0xe8, 0xb8, 0x8a, 0x1e, 0x62, 0xf8],
    };
    const IID_IASYNC_INFO: Guid = Guid {
        data1: 0x00000036,
        data2: 0x0000,
        data3: 0x0000,
        data4: [0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46],
    };

    const RO_INIT_MULTITHREADED: i32 = 1;
    const S_OK: i32 = 0;
    const S_FALSE: i32 = 1;
    const RPC_E_CHANGED_MODE: i32 = 0x80010106u32 as i32;

    // ABI::Windows::Foundation::AsyncStatus
    const ASYNC_STARTED: i32 = 0;
    const ASYNC_COMPLETED: i32 = 1;

    // ABI::Windows::ApplicationModel::StartupTaskState
    const STARTUP_DISABLED: i32 = 0;
    const STARTUP_DISABLED_BY_USER: i32 = 1;
    const STARTUP_ENABLED: i32 = 2;
    const STARTUP_DISABLED_BY_POLICY: i32 = 3;
    const STARTUP_ENABLED_BY_POLICY: i32 = 4;

    type RoInitializeFn = unsafe extern "system" fn(i32) -> i32;
    type RoUninitializeFn = unsafe extern "system" fn();
    type RoGetActivationFactoryFn =
        unsafe extern "system" fn(*mut c_void, *const Guid, *mut *mut c_void) -> i32;
    type WindowsCreateStringFn =
        unsafe extern "system" fn(*const u16, u32, *mut *mut c_void) -> i32;
    type WindowsDeleteStringFn = unsafe extern "system" fn(*mut c_void) -> i32;

    struct CombaseApi {
        ro_initialize: RoInitializeFn,
        ro_uninitialize: RoUninitializeFn,
        ro_get_activation_factory: RoGetActivationFactoryFn,
        windows_create_string: WindowsCreateStringFn,
        windows_delete_string: WindowsDeleteStringFn,
    }

    impl CombaseApi {
        fn load() -> Result<Self, String> {
            let dll = to_wide_null("combase.dll");
            let hmod = unsafe { LoadLibraryW(dll.as_ptr()) };
            if hmod.is_null() {
                return Err("Failed to load combase.dll".to_string());
            }
            unsafe {
                let get = |name: &'static [u8]| -> Result<*const c_void, String> {
                    let p = GetProcAddress(hmod, name.as_ptr());
                    if p.is_null() {
                        Err(format!(
                            "Missing combase.dll export: {}",
                            String::from_utf8_lossy(name)
                        ))
                    } else {
                        Ok(p)
                    }
                };
                Ok(Self {
                    ro_initialize: std::mem::transmute(get(b"RoInitialize\0")?),
                    ro_uninitialize: std::mem::transmute(get(b"RoUninitialize\0")?),
                    ro_get_activation_factory: std::mem::transmute(get(
                        b"RoGetActivationFactory\0",
                    )?),
                    windows_create_string: std::mem::transmute(get(b"WindowsCreateString\0")?),
                    windows_delete_string: std::mem::transmute(get(b"WindowsDeleteString\0")?),
                })
            }
        }
    }

    struct ComGuard<'a> {
        api: &'a CombaseApi,
        should_uninit: bool,
    }
    impl<'a> ComGuard<'a> {
        fn init(api: &'a CombaseApi) -> Result<Self, String> {
            let hr = unsafe { (api.ro_initialize)(RO_INIT_MULTITHREADED) };
            if hr == S_OK || hr == S_FALSE {
                Ok(Self {
                    api,
                    should_uninit: true,
                })
            } else if hr == RPC_E_CHANGED_MODE {
                Ok(Self {
                    api,
                    should_uninit: false,
                })
            } else {
                Err(format!("RoInitialize failed (HRESULT 0x{:08X})", hr as u32))
            }
        }
    }
    impl Drop for ComGuard<'_> {
        fn drop(&mut self) {
            if self.should_uninit {
                unsafe { (self.api.ro_uninitialize)() };
            }
        }
    }

    struct HString<'a> {
        api: &'a CombaseApi,
        raw: *mut c_void,
    }
    impl<'a> HString<'a> {
        fn new(api: &'a CombaseApi, s: &str) -> Result<Self, String> {
            let wide: Vec<u16> = s.encode_utf16().collect();
            let mut raw: *mut c_void = std::ptr::null_mut();
            let hr =
                unsafe { (api.windows_create_string)(wide.as_ptr(), wide.len() as u32, &mut raw) };
            if hr < 0 {
                return Err(format!("WindowsCreateString failed (0x{:08X})", hr as u32));
            }
            Ok(Self { api, raw })
        }
    }
    impl Drop for HString<'_> {
        fn drop(&mut self) {
            if !self.raw.is_null() {
                unsafe { (self.api.windows_delete_string)(self.raw) };
            }
        }
    }

    struct ComPtr(*mut c_void);
    impl ComPtr {
        unsafe fn vtable_fn(&self, slot: usize) -> *const c_void {
            let vt = *(self.0 as *const *const *const c_void);
            *vt.add(slot)
        }
        unsafe fn query_interface(&self, iid: &Guid) -> Result<ComPtr, i32> {
            type QiFn = unsafe extern "system" fn(*mut c_void, *const Guid, *mut *mut c_void) -> i32;
            let f: QiFn = std::mem::transmute(self.vtable_fn(0));
            let mut out: *mut c_void = std::ptr::null_mut();
            let hr = f(self.0, iid as *const Guid, &mut out);
            if hr < 0 || out.is_null() {
                Err(hr)
            } else {
                Ok(ComPtr(out))
            }
        }
    }
    impl Drop for ComPtr {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    type ReleaseFn = unsafe extern "system" fn(*mut c_void) -> u32;
                    let f: ReleaseFn = std::mem::transmute(self.vtable_fn(2));
                    f(self.0);
                }
            }
        }
    }

    unsafe fn wait_async_completed(op: &ComPtr) -> Result<(), String> {
        let info = op
            .query_interface(&IID_IASYNC_INFO)
            .map_err(|hr| format!("QueryInterface(IAsyncInfo) failed (0x{:08X})", hr as u32))?;
        type GetStatusFn = unsafe extern "system" fn(*mut c_void, *mut i32) -> i32;
        type GetErrFn = unsafe extern "system" fn(*mut c_void, *mut i32) -> i32;
        let get_status: GetStatusFn = std::mem::transmute(info.vtable_fn(7));
        let get_error: GetErrFn = std::mem::transmute(info.vtable_fn(8));

        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let mut status: i32 = ASYNC_STARTED;
            let hr = get_status(info.0, &mut status);
            if hr < 0 {
                return Err(format!("IAsyncInfo::get_Status failed (0x{:08X})", hr as u32));
            }
            if status == ASYNC_COMPLETED {
                return Ok(());
            }
            if status != ASYNC_STARTED {
                let mut err_hr: i32 = 0;
                let _ = get_error(info.0, &mut err_hr);
                return Err(format!(
                    "StartupTask async op ended with status {status} (0x{:08X})",
                    err_hr as u32
                ));
            }
            if Instant::now() >= deadline {
                return Err("StartupTask async op timed out".to_string());
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    unsafe fn get_startup_task(api: &CombaseApi, task_id: &str) -> Result<ComPtr, String> {
        let class_name = HString::new(api, "Windows.ApplicationModel.StartupTask")?;
        let mut raw_factory: *mut c_void = std::ptr::null_mut();
        let hr = (api.ro_get_activation_factory)(
            class_name.raw,
            &IID_ISTARTUP_TASK_STATICS,
            &mut raw_factory,
        );
        if hr < 0 || raw_factory.is_null() {
            return Err(format!(
                "RoGetActivationFactory(StartupTask) failed (0x{:08X})",
                hr as u32
            ));
        }
        let factory = ComPtr(raw_factory);
        let id_hstr = HString::new(api, task_id)?;

        // IStartupTaskStatics::GetAsync is vtable slot 7 (after GetForCurrentPackageAsync at slot 6)
        type GetAsyncFn =
            unsafe extern "system" fn(*mut c_void, *mut c_void, *mut *mut c_void) -> i32;
        let get_async: GetAsyncFn = std::mem::transmute(factory.vtable_fn(7));
        let mut raw_op: *mut c_void = std::ptr::null_mut();
        let hr = get_async(factory.0, id_hstr.raw, &mut raw_op);
        if hr < 0 || raw_op.is_null() {
            return Err(format!("IStartupTaskStatics::GetAsync failed (0x{:08X})", hr as u32));
        }
        let op = ComPtr(raw_op);
        wait_async_completed(&op)?;

        // IAsyncOperation<IStartupTask>::GetResults is vtable slot 8
        type GetResultsFn = unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> i32;
        let get_results: GetResultsFn = std::mem::transmute(op.vtable_fn(8));
        let mut raw_task: *mut c_void = std::ptr::null_mut();
        let hr = get_results(op.0, &mut raw_task);
        if hr < 0 || raw_task.is_null() {
            return Err(format!("StartupTask GetResults failed (0x{:08X})", hr as u32));
        }
        Ok(ComPtr(raw_task))
    }

    pub fn query_enabled() -> Result<bool, String> {
        let api = CombaseApi::load()?;
        let _com = ComGuard::init(&api)?;
        unsafe {
            let task = get_startup_task(&api, MSIX_STARTUP_TASK_ID)?;
            // IStartupTask::get_State is vtable slot 8
            type GetStateFn = unsafe extern "system" fn(*mut c_void, *mut i32) -> i32;
            let get_state: GetStateFn = std::mem::transmute(task.vtable_fn(8));
            let mut state: i32 = STARTUP_DISABLED;
            let hr = get_state(task.0, &mut state);
            if hr < 0 {
                return Err(format!("IStartupTask::get_State failed (0x{:08X})", hr as u32));
            }
            Ok(state == STARTUP_ENABLED || state == STARTUP_ENABLED_BY_POLICY)
        }
    }

    pub fn set_enabled(desired: bool) -> Result<(), String> {
        let api = CombaseApi::load()?;
        let _com = ComGuard::init(&api)?;
        unsafe {
            let task = get_startup_task(&api, MSIX_STARTUP_TASK_ID)?;
            if desired {
                // IStartupTask::RequestEnableAsync is vtable slot 6
                type ReqEnableFn = unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> i32;
                let req_enable: ReqEnableFn = std::mem::transmute(task.vtable_fn(6));
                let mut raw_op: *mut c_void = std::ptr::null_mut();
                let hr = req_enable(task.0, &mut raw_op);
                if hr < 0 || raw_op.is_null() {
                    return Err(format!(
                        "IStartupTask::RequestEnableAsync failed (0x{:08X})",
                        hr as u32
                    ));
                }
                let op = ComPtr(raw_op);
                wait_async_completed(&op)?;

                type GetStateResultFn = unsafe extern "system" fn(*mut c_void, *mut i32) -> i32;
                let get_res: GetStateResultFn = std::mem::transmute(op.vtable_fn(8));
                let mut new_state: i32 = STARTUP_DISABLED;
                let hr = get_res(op.0, &mut new_state);
                if hr < 0 {
                    return Err(format!(
                        "StartupTask RequestEnableAsync GetResults failed (0x{:08X})",
                        hr as u32
                    ));
                }
                match new_state {
                    STARTUP_ENABLED | STARTUP_ENABLED_BY_POLICY => Ok(()),
                    STARTUP_DISABLED_BY_USER => Err(
                        "Launch on startup was disabled in Windows Settings -> Apps -> Startup. Re-enable Piku there to turn it back on.".to_string(),
                    ),
                    STARTUP_DISABLED_BY_POLICY => Err(
                        "Launch on startup is disabled by Windows group policy.".to_string(),
                    ),
                    _ => Err("Windows declined enabling launch on startup.".to_string()),
                }
            } else {
                // IStartupTask::Disable is vtable slot 7
                type DisableFn = unsafe extern "system" fn(*mut c_void) -> i32;
                let disable: DisableFn = std::mem::transmute(task.vtable_fn(7));
                let hr = disable(task.0);
                if hr < 0 {
                    return Err(format!("IStartupTask::Disable failed (0x{:08X})", hr as u32));
                }
                Ok(())
            }
        }
    }
}

#[cfg(windows)]
fn commands_match(existing: &str, expected: &str) -> bool {
    existing.trim().eq_ignore_ascii_case(expected.trim())
}

#[cfg(windows)]
fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
fn write_run_value(value_name: &str, command: &str) -> Result<(), String> {
    let subkey_w = to_wide_null(RUN_SUBKEY);
    let name_w = to_wide_null(value_name);

    let mut hkey: HKEY = std::ptr::null_mut();
    let open_status = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            subkey_w.as_ptr(),
            0,
            KEY_SET_VALUE,
            &mut hkey,
        )
    };
    if open_status != 0 {
        return Err(format!(
            "Failed to open per-user Windows Run key (error {open_status})"
        ));
    }

    let data_w = to_wide_null(command);
    let byte_len = (data_w.len() * std::mem::size_of::<u16>()) as u32;
    let status = unsafe {
        RegSetValueExW(
            hkey,
            name_w.as_ptr(),
            0,
            REG_SZ,
            data_w.as_ptr() as *const u8,
            byte_len,
        )
    };
    unsafe {
        RegCloseKey(hkey);
    }
    if status == 0 {
        Ok(())
    } else {
        Err(format!("Failed to write launch on startup value (error {status})"))
    }
}

#[cfg(windows)]
fn delete_run_value(value_name: &str) -> Result<(), String> {
    let subkey_w = to_wide_null(RUN_SUBKEY);
    let name_w = to_wide_null(value_name);

    let mut hkey: HKEY = std::ptr::null_mut();
    let open_status = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            subkey_w.as_ptr(),
            0,
            KEY_SET_VALUE,
            &mut hkey,
        )
    };
    if open_status != 0 {
        return Err(format!(
            "Failed to open per-user Windows Run key (error {open_status})"
        ));
    }

    let status = unsafe { RegDeleteValueW(hkey, name_w.as_ptr()) };
    unsafe {
        RegCloseKey(hkey);
    }
    if status == 0 || status == ERROR_FILE_NOT_FOUND {
        Ok(())
    } else {
        Err(format!("Failed to remove launch on startup value (error {status})"))
    }
}

#[cfg(windows)]
fn read_run_value(value_name: &str) -> Option<String> {
    let subkey_w = to_wide_null(RUN_SUBKEY);
    let name_w = to_wide_null(value_name);

    let mut hkey: HKEY = std::ptr::null_mut();
    let open_status = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            subkey_w.as_ptr(),
            0,
            KEY_QUERY_VALUE,
            &mut hkey,
        )
    };
    if open_status != 0 {
        return None;
    }

    let mut value_type: u32 = 0;
    let mut byte_len: u32 = 0;
    let size_status = unsafe {
        RegQueryValueExW(
            hkey,
            name_w.as_ptr(),
            std::ptr::null_mut(),
            &mut value_type,
            std::ptr::null_mut(),
            &mut byte_len,
        )
    };
    if size_status != 0 || value_type != REG_SZ || byte_len < 2 {
        unsafe {
            RegCloseKey(hkey);
        }
        return None;
    }

    let word_len = (byte_len as usize).div_ceil(2);
    let mut buf = vec![0u16; word_len];
    let mut out_len = byte_len;
    let read_status = unsafe {
        RegQueryValueExW(
            hkey,
            name_w.as_ptr(),
            std::ptr::null_mut(),
            &mut value_type,
            buf.as_mut_ptr() as *mut u8,
            &mut out_len,
        )
    };
    unsafe {
        RegCloseKey(hkey);
    }
    if read_status != 0 {
        return None;
    }

    let used_words = (out_len as usize / 2).min(buf.len());
    let trimmed_end = buf[..used_words]
        .iter()
        .position(|&c| c == 0)
        .unwrap_or(used_words);
    Some(String::from_utf16_lossy(&buf[..trimmed_end]))
}

#[cfg(windows)]
fn reconcile_run_value(
    value_name: &str,
    desired_enabled: bool,
    exe_path: &Path,
) -> Result<ReconcileOutcome, String> {
    let existing = read_run_value(value_name);
    if desired_enabled {
        let expected = format_startup_command(exe_path);
        match existing {
            Some(ref cur) if commands_match(cur, &expected) => Ok(ReconcileOutcome::Unchanged),
            Some(_) => {
                write_run_value(value_name, &expected)?;
                Ok(ReconcileOutcome::UpdatedStale)
            }
            None => {
                write_run_value(value_name, &expected)?;
                Ok(ReconcileOutcome::RestoredMissing)
            }
        }
    } else {
        match existing {
            None => Ok(ReconcileOutcome::Unchanged),
            Some(_) => {
                delete_run_value(value_name)?;
                Ok(ReconcileOutcome::RemovedStale)
            }
        }
    }
}

pub fn set_launch_on_startup(enabled: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        if is_packaged_msix() {
            return msix_startup::set_enabled(enabled);
        }
        if enabled {
            let exe = std::env::current_exe()
                .map_err(|e| format!("Failed to resolve Piku executable path: {e}"))?;
            let command = format_startup_command(&exe);
            write_run_value(RUN_VALUE_NAME, &command)
        } else {
            delete_run_value(RUN_VALUE_NAME)
        }
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Ok(())
    }
}

/// When running inside a packaged MSIX container, returns the authoritative OS StartupTask state.
/// Returns `None` for unpackaged installs (NSIS / dev) where SQLite + `HKCU\Run` remain authoritative.
pub fn query_packaged_startup_enabled() -> Option<bool> {
    #[cfg(windows)]
    {
        if is_packaged_msix() {
            return msix_startup::query_enabled().ok();
        }
    }
    None
}

pub fn reconcile_launch_on_startup(desired_enabled: bool) -> Result<ReconcileOutcome, String> {
    #[cfg(windows)]
    {
        if is_packaged_msix() {
            // In MSIX, Windows Settings -> Apps -> Startup owns the StartupTask toggle.
            // Never write HKCU\...\Run inside a Store package (violates Store policy).
            let current = msix_startup::query_enabled()?;
            if current == desired_enabled {
                return Ok(ReconcileOutcome::Unchanged);
            }
            return Ok(ReconcileOutcome::Unchanged);
        }
        let exe = std::env::current_exe()
            .map_err(|e| format!("Failed to resolve Piku executable path: {e}"))?;
        reconcile_run_value(RUN_VALUE_NAME, desired_enabled, &exe)
    }
    #[cfg(not(windows))]
    {
        let _ = desired_enabled;
        Ok(ReconcileOutcome::Unchanged)
    }
}

#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn single_instance_mutex_blocks_second_acquire_until_released() {
        let name = format!("Local\\com.piku.desktop.test_mutex_{}", std::process::id());
        let first = SingleInstanceGuard::acquire_named(&name);
        assert!(first.is_some(), "first mutex acquisition should succeed");

        let second = SingleInstanceGuard::acquire_named(&name);
        assert!(
            second.is_none(),
            "second mutex acquisition must fail while first guard is held"
        );

        drop(first);

        let third = SingleInstanceGuard::acquire_named(&name);
        assert!(
            third.is_some(),
            "acquisition should succeed again after first guard drops"
        );
    }

    #[test]
    fn startup_reconciliation_handles_all_path_and_quoting_cases() {
        const TEST_VALUE: &str = "PikuStartupUnitTestTemp";
        let current_exe = PathBuf::from(r"C:\Program Files\Piku App\piku.exe");
        let stale_exe = PathBuf::from(r"C:\Old Folder\piku.exe");

        // Ensure clean initial state
        delete_run_value(TEST_VALUE).expect("initial cleanup");
        assert!(read_run_value(TEST_VALUE).is_none());

        // Case 3: Startup enabled + missing entry -> restored with quotes for paths with spaces
        let r_missing =
            reconcile_run_value(TEST_VALUE, true, &current_exe).expect("restore missing");
        assert_eq!(r_missing, ReconcileOutcome::RestoredMissing);
        assert_eq!(
            read_run_value(TEST_VALUE).as_deref(),
            Some("\"C:\\Program Files\\Piku App\\piku.exe\"")
        );

        // Case 1: Startup enabled + correct path (case-insensitive) -> unchanged (no rewrite)
        let r_same =
            reconcile_run_value(TEST_VALUE, true, &PathBuf::from(r"c:\program files\piku app\piku.exe"))
                .expect("unchanged on match");
        assert_eq!(r_same, ReconcileOutcome::Unchanged);

        // Case 2: Startup enabled + stale path -> updated automatically
        write_run_value(TEST_VALUE, &format_startup_command(&stale_exe)).expect("seed stale");
        let r_stale = reconcile_run_value(TEST_VALUE, true, &current_exe).expect("update stale");
        assert_eq!(r_stale, ReconcileOutcome::UpdatedStale);
        assert_eq!(
            read_run_value(TEST_VALUE).as_deref(),
            Some("\"C:\\Program Files\\Piku App\\piku.exe\"")
        );

        // Case 4: Startup disabled + stale entry -> removed
        let r_removed =
            reconcile_run_value(TEST_VALUE, false, &current_exe).expect("remove stale when off");
        assert_eq!(r_removed, ReconcileOutcome::RemovedStale);
        assert!(read_run_value(TEST_VALUE).is_none());

        // Case 5: Startup disabled + already absent -> unchanged
        let r_off_clean =
            reconcile_run_value(TEST_VALUE, false, &current_exe).expect("unchanged when off");
        assert_eq!(r_off_clean, ReconcileOutcome::Unchanged);
    }

    #[test]
    fn unpackaged_test_runner_reports_non_msix_and_no_packaged_startup_override() {
        assert!(!is_packaged_msix());
        assert_eq!(query_packaged_startup_enabled(), None);
    }
}

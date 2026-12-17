# Publishing Piku to the Microsoft Store (MSIX)

Piku supports **dual Windows packaging** from the exact same Rust + React codebase:
- **GitHub Releases (NSIS `.exe`)** — per-user installer using `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\Piku`.
- **Microsoft Store (MSIX `.msix`)** — packaged with `runFullTrust` and Windows' native `<desktop:StartupTask>` (`PikuStartupTask`). Piku automatically detects MSIX package identity at runtime via `GetCurrentPackageFullName` and uses `Windows.ApplicationModel.StartupTask` instead of modifying the `HKCU\...\Run` registry key.

Microsoft **signs Store MSIX packages automatically for free**, eliminating Windows SmartScreen "Unknown publisher" warnings and enabling automatic Store updates.

---

## Step 1 — Create a Free Microsoft Store Developer Account

1. Go to **[storedeveloper.microsoft.com](https://storedeveloper.microsoft.com)**.
2. Choose **Individual developer (free)** (no registration fee or credit card required; verifies via government ID + selfie).
3. In Partner Center, open **Apps and games → New product → MSIX or PWA app**, and reserve the app name **`Piku`** (or e.g. `Piku Desktop Companion` if `Piku` is already taken).

---

## Step 2 — Copy Your Partner Center Package Identity

1. In Partner Center, open your reserved product → **Product management → Product Identity**.
2. Copy these exact three values:
   - `Package/Identity/Name` (e.g., `12345AashuPatel.Piku`)
   - `Package/Identity/Publisher` (e.g., `CN=XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX`)
   - `Package/Properties/PublisherDisplayName` (your verified publisher name)
3. Copy `packaging/msix/store-identity.example.json` to `packaging/msix/store-identity.local.json` *(already gitignored)* and paste your real values:

```json
{
  "identityName": "12345AashuPatel.Piku",
  "publisher": "CN=XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX",
  "publisherDisplayName": "Your Verified Publisher Name",
  "displayName": "Piku"
}
```

---

## Step 3 — Build the Store-Ready `.msix`

From the project root (`piku_project_bundle`):

```powershell
# Full clean release build + MSIX package:
.\scripts\build_msix.ps1

# Or if target\release\piku.exe is already freshly built:
.\scripts\build_msix.ps1 -SkipCargoBuild
```

This outputs:
```text
src-tauri\target\release\bundle\msix\Piku_0.2.0_x64.msix
```

> **Upload the unsigned `Piku_0.2.0_x64.msix` directly to Partner Center.** Microsoft automatically signs it with the official Microsoft Store certificate during certification.

---

## Step 4 — Local Sideload & WACK Verification (Recommended Before Uploading)

1. Build a local dev-signed copy for testing on your own PC:
   ```powershell
   .\scripts\build_msix.ps1 -SkipCargoBuild -SelfSign
   ```
2. Run **Windows App Certification Kit (WACK)** (`C:\Program Files (x86)\Windows Kits\10\App Certification Kit\appcertui.exe`) against the packaged app to verify Store policy compliance before uploading.

---

## Step 5 — Fill Out Partner Center Submission Fields

- **Packages:** Upload `src-tauri\target\release\bundle\msix\Piku_0.2.0_x64.msix`.
- **Category:** `Personalization` or `Utilities & tools`.
- **Privacy Policy URL:**
  ```text
  https://github.com/AashuPatel/piku/blob/main/docs/privacy.md
  ```
- **App Icon (`300 × 300`):** Upload `packaging/msix/store-listing/AppIconStore300.png`.
- **Screenshots:** Upload from `assets/screenshots/` (`desktop-pet.png`, `greeting.png`, `today.png`, `history-day.png`, `preferences.png`).
- **Age Rating:** Complete the IARC questionnaire (no violence, no chat, no online content, no purchases → All Ages / Everyone).
- **Notes for Certification (required for `runFullTrust`):** Copy and paste this exact note:

```text
Piku is a lightweight, local-first desktop pet and personal screen-time companion built with Tauri 2 (Rust + WebView2).

Why runFullTrust is required:
1. Transparent desktop-layer companion window positioned above the Windows wallpaper without stealing focus (Win32 window styling).
2. Local foreground application and system idle/lock detection (GetForegroundWindow, QueryFullProcessImageNameW, GetLastInputInfo, OpenInputDesktop) solely to measure the user's own screen time locally.
3. System tray icon and local SQLite storage inside the app's local data folder.

Privacy: Piku performs zero external network requests, has no accounts, no analytics, and no telemetry. It never records window titles, URLs, keystrokes, clipboard data, or screenshots.

How to test:
1. Launch Piku — the animated pet appears on the desktop and a Piku icon appears in the Windows system tray.
2. Left-click Piku to open the Greeting and Today summary panels, switch to History (Day/Week/Month), or open Preferences.
3. Drag Piku anywhere on the desktop; position persists across restarts.
4. Right-click the system tray icon to Hide/Show Piku, Pause/Resume Tracking, open Preferences, or Quit cleanly.
```

# WebView2 desktop host

The desktop shell uses Microsoft WebView2 WinForms SDK 1.0.4402.50, x64.
The official NuGet package URL and SHA-256 are recorded in sdk.json. SDK binary redistribution notices are in vendor/WebView2-SDK-LICENSE.txt and vendor/WebView2-SDK-NOTICE.txt.
The installed Microsoft Evergreen WebView2 Runtime is required; it is not bundled. Official install: https://developer.microsoft.com/microsoft-edge/webview2/
Run build.ps1 to download the pinned official SDK (or provide an already-downloaded package as -PackagePath) and compile with the Windows .NET Framework compiler. No credentials or private machine paths are used.
The desktop shell uses its own local WebView2 profile and disables OS-primary-account single sign-on; it does not launch the signed-in Edge browser profile.


Windows HiDPI: the manifest and startup API opt into Per-Monitor V2 DPI awareness; the host and WebView2 render at the actual monitor scale. The app configuration enables WinForms DPI scaling.

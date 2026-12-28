# Third-party notices

The extension's own code is under the MIT license (see `LICENSE`). The handwriting recognizer helper
in `bin/recognizer/` also ships two unmodified Microsoft files that are not covered by that license:

| File | From | License |
|---|---|---|
| `Microsoft.Windows.SDK.NET.dll` | Microsoft.Windows.SDK.NET.Ref 10.0.19041.87 (Windows SDK projection for .NET) | Microsoft Software License Terms for the Windows SDK, https://aka.ms/WinSDKLicenseURL |
| `WinRT.Runtime.dll` | C#/WinRT 2.3.1, delivered in the same package | MIT, https://github.com/microsoft/CsWinRT/blob/master/LICENSE |

They are included only so that the helper can call the Windows handwriting recognizer.
Handwriting recognition itself is part of Windows and is not shipped with the extension.

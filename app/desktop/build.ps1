param([string]$PackagePath)
$ErrorActionPreference='Stop'
$desktop=$PSScriptRoot
$sdk=Get-Content -LiteralPath (Join-Path $desktop 'sdk.json') -Raw -Encoding utf8 | ConvertFrom-Json
if(!$PackagePath){
  $PackagePath=Join-Path $env:TEMP ('microsoft.web.webview2.'+$sdk.version+'.nupkg')
  if(!(Test-Path -LiteralPath $PackagePath)){Invoke-WebRequest -Uri $sdk.packageUrl -OutFile $PackagePath -TimeoutSec 120}
}
if((Get-FileHash -LiteralPath $PackagePath -Algorithm SHA256).Hash -ne $sdk.sha256){throw 'WebView2 SDK SHA256 mismatch'}
Add-Type -AssemblyName System.IO.Compression.FileSystem
$vendor=Join-Path $desktop 'vendor';New-Item -ItemType Directory -Path $vendor -Force|Out-Null
$map=[ordered]@{
 'lib/net462/Microsoft.Web.WebView2.Core.dll'='Microsoft.Web.WebView2.Core.dll';
 'lib/net462/Microsoft.Web.WebView2.WinForms.dll'='Microsoft.Web.WebView2.WinForms.dll';
 'runtimes/win-x64/native/WebView2Loader.dll'='WebView2Loader.dll';
 'LICENSE.txt'='vendor/WebView2-SDK-LICENSE.txt';
 'NOTICE.txt'='vendor/WebView2-SDK-NOTICE.txt'
}
$zip=[IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $PackagePath).Path)
try{
 foreach($k in $map.Keys){
   $e=$zip.GetEntry($k);if(!$e){throw "Missing SDK entry $k"}
   $target=Join-Path $desktop $map[$k]
   [IO.Compression.ZipFileExtensions]::ExtractToFile($e,$target,$true)
 }
}finally{$zip.Dispose()}
$csc=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if(!(Test-Path -LiteralPath $csc)){throw 'Windows .NET Framework C# compiler not found'}
& $csc /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Core.dll "/reference:$desktop\Microsoft.Web.WebView2.Core.dll" "/reference:$desktop\Microsoft.Web.WebView2.WinForms.dll" "/win32icon:$desktop\..\public\app.ico" "/win32manifest:$desktop\DesktopHost.manifest" "/out:$desktop\KreaDesktop.exe" "$desktop\DesktopHost.cs"
if($LASTEXITCODE -ne 0){throw 'Native host compile failed'}
Write-Output 'Built KreaDesktop.exe; Windows WebView2 Runtime is required to run.'

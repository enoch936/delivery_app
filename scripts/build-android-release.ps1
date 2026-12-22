param(
  [Parameter(Mandatory = $true)]
  [ValidatePattern('^\d+\.\d+\.\d+$')]
  [string]$BuildName,

  [Parameter(Mandatory = $true)]
  [ValidateRange(1, 2100000000)]
  [int]$BuildNumber,

  [ValidatePattern('^https://[^/]+(?:/.*)?$')]
  [string]$ApiBaseUrl = 'https://delivery-app-api-v2i0.onrender.com/api'
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$artifactRoot = Join-Path $repoRoot 'var\release\android'
$signingEnvFile = Join-Path $repoRoot 'var\android-signing.ps1'
if (Test-Path -LiteralPath $signingEnvFile -PathType Leaf) {
  . $signingEnvFile
}

$apps = @(
  [pscustomobject]@{
    Name = 'customer'
    Directory = 'apps\customer-mobile'
    KeystorePath = 'CUSTOMER_ANDROID_KEYSTORE_PATH'
    StorePassword = 'CUSTOMER_ANDROID_STORE_PASSWORD'
    KeyAlias = 'CUSTOMER_ANDROID_KEY_ALIAS'
    KeyPassword = 'CUSTOMER_ANDROID_KEY_PASSWORD'
  },
  [pscustomobject]@{
    Name = 'courier'
    Directory = 'apps\courier-mobile'
    KeystorePath = 'COURIER_ANDROID_KEYSTORE_PATH'
    StorePassword = 'COURIER_ANDROID_STORE_PASSWORD'
    KeyAlias = 'COURIER_ANDROID_KEY_ALIAS'
    KeyPassword = 'COURIER_ANDROID_KEY_PASSWORD'
  }
)

foreach ($app in $apps) {
  foreach ($variableName in @($app.KeystorePath, $app.StorePassword, $app.KeyAlias, $app.KeyPassword)) {
    if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($variableName))) {
      throw "Missing required local signing variable: $variableName"
    }
  }

  $keystorePath = [Environment]::GetEnvironmentVariable($app.KeystorePath)
  if (-not (Test-Path -LiteralPath $keystorePath -PathType Leaf)) {
    throw "Keystore file for $($app.Name) was not found at the configured path."
  }

  $versionedName = "$($app.Name)-$BuildName-$BuildNumber"
  $artifactPath = Join-Path $artifactRoot "$versionedName.aab"
  $symbolPath = Join-Path $artifactRoot "$versionedName-symbols"
  if (Test-Path -LiteralPath $artifactPath) {
    throw "Release output already exists for $versionedName. Use a new build number to avoid overwriting it."
  }
}

foreach ($app in $apps) {
  $versionedName = "$($app.Name)-$BuildName-$BuildNumber"
  $appRoot = Join-Path $repoRoot $app.Directory
  $symbolPath = Join-Path $artifactRoot "$versionedName-symbols"
  $artifactPath = Join-Path $artifactRoot "$versionedName.aab"
  New-Item -ItemType Directory -Force -Path $symbolPath | Out-Null

  Push-Location $appRoot
  try {
    $previousErrorActionPreference = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      $flutterOutput = & flutter build appbundle `
        --release `
        --obfuscate `
        "--split-debug-info=$symbolPath" `
        "--build-name=$BuildName" `
        "--build-number=$BuildNumber" `
        "--dart-define=API_BASE_URL=$ApiBaseUrl" 2>&1 | Tee-Object -Variable flutterOutput
      $flutterExitCode = $LASTEXITCODE
    } finally {
      $ErrorActionPreference = $previousErrorActionPreference
    }

    $bundlePath = Join-Path $appRoot 'build\app\outputs\bundle\release\app-release.aab'
    if (-not (Test-Path -LiteralPath $bundlePath -PathType Leaf)) {
      throw "Flutter did not produce the expected App Bundle for $($app.Name)."
    }
    if ($flutterExitCode -ne 0) {
      # Flutter 3.47 verifies stripped libraries with apkanalyzer after Gradle
      # succeeds. If Android cmdline-tools are absent, verify those same entries
      # directly from the freshly generated AAB before accepting the artifact.
      $verificationOnlyFailure = (($flutterOutput -join "`n") -match 'Release app bundle failed to strip debug symbols from native libraries')
      if (-not $verificationOnlyFailure) {
        throw "Flutter release build failed for $($app.Name)."
      }
      Add-Type -AssemblyName System.IO.Compression.FileSystem
      $archive = [System.IO.Compression.ZipFile]::OpenRead($bundlePath)
      try {
        $bundleEntries = @($archive.Entries | ForEach-Object FullName)
      } finally {
        $archive.Dispose()
      }
      $requiredBundleEntries = @(
        'base/manifest/AndroidManifest.xml',
        'BUNDLE-METADATA/com.android.tools.build.debugsymbols/arm64-v8a/libapp.so.sym',
        'BUNDLE-METADATA/com.android.tools.build.debugsymbols/arm64-v8a/libflutter.so.sym'
      )
      $missingBundleEntries = @($requiredBundleEntries | Where-Object { $_ -notin $bundleEntries })
      if ($missingBundleEntries.Count -gt 0) {
        throw "Flutter release build failed for $($app.Name); the generated bundle did not pass direct archive verification."
      }
      Write-Warning "Flutter's final bundle inspection returned exit code $flutterExitCode. The new AAB manifest and stripped native debug-symbol entries passed direct archive verification."
    }
    Copy-Item -LiteralPath $bundlePath -Destination $artifactPath

    $mappingPath = Join-Path $appRoot 'build\app\outputs\mapping\release\mapping.txt'
    if (Test-Path -LiteralPath $mappingPath -PathType Leaf) {
      Copy-Item -LiteralPath $mappingPath -Destination (Join-Path $symbolPath 'r8-mapping.txt')
    }
  } finally {
    Pop-Location
  }
}

foreach ($app in $apps) {
  $artifactPath = Join-Path $artifactRoot "$($app.Name)-$BuildName-$BuildNumber.aab"
  $hash = (Get-FileHash -LiteralPath $artifactPath -Algorithm SHA256).Hash
  Write-Output "$($app.Name): $artifactPath (SHA-256 $hash)"
}

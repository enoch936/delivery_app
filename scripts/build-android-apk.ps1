param(
  [ValidatePattern('^\d+\.\d+\.\d+$')]
  [string]$BuildName = '1.0.1',

  [ValidateRange(1, 2100000000)]
  [int]$BuildNumber = 2,

  [ValidatePattern('^https://[^/]+(?:/.*)?$')]
  [string]$ApiBaseUrl = 'https://delivery-app-api-v2i0.onrender.com/api',

  [ValidateSet('android-arm64', 'android-arm32', 'android-x64', 'android-x86', 'all')]
  [string]$TargetPlatform = 'android-arm64',

  [switch]$Overwrite
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$artifactRoot = Join-Path $repoRoot 'var\release\android'
$signingEnvFile = Join-Path $repoRoot 'var\android-signing.ps1'
if (-not (Test-Path -LiteralPath $signingEnvFile -PathType Leaf)) {
  throw 'Local Android signing configuration was not found.'
}
. $signingEnvFile

$apps = @(
  [pscustomobject]@{
    Name = 'customer'
    FileName = 'parchxa-customer.apk'
    Directory = 'apps\customer-mobile'
    KeystorePath = 'CUSTOMER_ANDROID_KEYSTORE_PATH'
    StorePassword = 'CUSTOMER_ANDROID_STORE_PASSWORD'
    KeyAlias = 'CUSTOMER_ANDROID_KEY_ALIAS'
    KeyPassword = 'CUSTOMER_ANDROID_KEY_PASSWORD'
  },
  [pscustomobject]@{
    Name = 'courier'
    FileName = 'parchxa-courier.apk'
    Directory = 'apps\courier-mobile'
    KeystorePath = 'COURIER_ANDROID_KEYSTORE_PATH'
    StorePassword = 'COURIER_ANDROID_STORE_PASSWORD'
    KeyAlias = 'COURIER_ANDROID_KEY_ALIAS'
    KeyPassword = 'COURIER_ANDROID_KEY_PASSWORD'
  }
)

$apkFileNameByPlatform = @{
  'android-arm64' = 'app-arm64-v8a-release.apk'
  'android-arm32' = 'app-armeabi-v7a-release.apk'
  'android-x64' = 'app-x86_64-release.apk'
  'android-x86' = 'app-x86-release.apk'
  'all' = 'app-release.apk'
}

New-Item -ItemType Directory -Force -Path $artifactRoot | Out-Null
foreach ($app in $apps) {
  foreach ($variableName in @($app.KeystorePath, $app.StorePassword, $app.KeyAlias, $app.KeyPassword)) {
    if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($variableName))) {
      throw "Missing required local signing input: $variableName"
    }
  }
  if (-not (Test-Path -LiteralPath ([Environment]::GetEnvironmentVariable($app.KeystorePath)) -PathType Leaf)) {
    throw "Keystore file for $($app.Name) was not found."
  }
  $output = Join-Path $artifactRoot $app.FileName
  if ((Test-Path -LiteralPath $output) -and -not $Overwrite) {
    throw "Refusing to overwrite the existing APK: $($app.FileName). Pass -Overwrite to replace it."
  }
}

foreach ($app in $apps) {
  $appRoot = Join-Path $repoRoot $app.Directory
  $symbolPath = Join-Path $artifactRoot "parchxa-$($app.Name)-$BuildName-$BuildNumber-symbols"
  $outputPath = Join-Path $artifactRoot $app.FileName
  New-Item -ItemType Directory -Force -Path $symbolPath | Out-Null

  Push-Location $appRoot
  try {
    $previousErrorActionPreference = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      $flutterArgs = @(
        'build', 'apk',
        '--release',
        '--obfuscate',
        '--tree-shake-icons',
        "--split-debug-info=$symbolPath",
        "--build-name=$BuildName",
        "--build-number=$BuildNumber",
        "--dart-define=API_BASE_URL=$ApiBaseUrl"
      )
      if ($TargetPlatform -ne 'all') {
        $flutterArgs += '--split-per-abi'
        $flutterArgs += "--target-platform=$TargetPlatform"
      }
      $buildOutput = & flutter @flutterArgs 2>&1 | Tee-Object -Variable buildOutput
      $buildExitCode = $LASTEXITCODE
    } finally {
      $ErrorActionPreference = $previousErrorActionPreference
    }
    if ($buildExitCode -ne 0) {
      throw "Flutter release APK build failed for $($app.Name)."
    }

    $builtApk = Join-Path $appRoot (Join-Path 'build\app\outputs\flutter-apk' $apkFileNameByPlatform[$TargetPlatform])
    if (-not (Test-Path -LiteralPath $builtApk -PathType Leaf)) {
      throw "Flutter did not produce the expected $TargetPlatform APK for $($app.Name)."
    }
    Copy-Item -LiteralPath $builtApk -Destination $outputPath

    $mappingPath = Join-Path $appRoot 'build\app\outputs\mapping\release\mapping.txt'
    if (Test-Path -LiteralPath $mappingPath -PathType Leaf) {
      Copy-Item -LiteralPath $mappingPath -Destination (Join-Path $symbolPath 'r8-mapping.txt')
    }
  } finally {
    Pop-Location
  }
}

foreach ($app in $apps) {
  $outputPath = Join-Path $artifactRoot $app.FileName
  $file = Get-Item -LiteralPath $outputPath
  $hash = (Get-FileHash -LiteralPath $outputPath -Algorithm SHA256).Hash
  Write-Output "$($app.Name): $outputPath ($([math]::Round($file.Length / 1MB, 1)) MiB; SHA-256 $hash)"
}

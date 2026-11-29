param([ValidateSet("preview", "final")][string]$Quality = "final")
# Backt alle Lichtkarten nacheinander (jede in einem eigenen Blender-Lauf) und exportiert danach
# Lichtkarten, GLB und Szenendaten fuer die Website. Nur ASCII in dieser Datei (PowerShell 5.1).
# Aufruf im Projektordner:  powershell -ExecutionPolicy Bypass -File 3d/scripts/bake_all.ps1 -Quality preview
$blender = "C:\Program Files\Blender Foundation\Blender 5.3\blender.exe"
$script = "3d/scripts/bake_web.py"
$blend = "3d/blend/backen.blend"
$jobs = @(
  @("gang", "a"), @("nischen", "a"), @("huelle", "a"), @("steg", "a"), @("boden", "a"),
  @("gang", "b"), @("nischen", "b"), @("huelle", "b"), @("steg", "b")
)
$start = Get-Date

function Invoke-Blender([string[]]$BlenderArgs, [string]$What) {
  & $blender @BlenderArgs | Select-String -Pattern "BAKE|webp|GLB|JSON|Gespeichert|FEHLT|Error|Traceback"
  if ($LASTEXITCODE -ne 0) { throw "$What fehlgeschlagen" }
}

Invoke-Blender @("--background", "--factory-startup", "--python-exit-code", "1", "--python", $script, "--", "--step", "prepare") "prepare"
foreach ($j in $jobs) {
  $extra = @()
  if ($Quality -eq "preview") { $extra = @("--samples", "16", "--size", "1024") }
  Invoke-Blender (@("--background", "--factory-startup", "--python-exit-code", "1", $blend, "--python", $script, "--",
    "--step", "bake", "--target", $j[0], "--layer", $j[1]) + $extra) "bake $($j[0])-$($j[1])"
}
Invoke-Blender @("--background", "--factory-startup", "--python-exit-code", "1", $blend, "--python", $script, "--", "--step", "export") "export"
"FERTIG ($Quality) nach {0:N1} min" -f ((Get-Date) - $start).TotalMinutes

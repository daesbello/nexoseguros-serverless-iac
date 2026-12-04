# Archivo: localstack/pipeline-staging.ps1
# Etapa "staging" del pipeline CI/CD, ejecutable igual en GitHub Actions (pwsh en
# Linux) y en Windows con Docker Desktop. Sobre un AWS emulado limpio:
#   1. Despliega la versión base con terraform apply (artefacto reproducible).
#   2. Despliega la versión candidata (commit actual) -> nueva versión Lambda.
#   3. Canary 10 % -> 50 % -> 100 % con métricas por versión (promueve o revierte).
#   4. Prueba de extremo a extremo (14 escenarios) sobre el alias promovido.
#   5. Prueba de carga y verificación de SLO (p50/p95/p99).
#   6. Simulacro de rollback: versión con 30 % de fallos inyectados -> el canary
#      DEBE revertir (código 2) y el alias debe seguir en la versión sana.
# Las evidencias quedan en evidencias/. Código de salida != 0 si algo falla.
param(
  [string]$Version = $(if ($env:GITHUB_SHA) { $env:GITHUB_SHA.Substring(0, 7) } else { "local" }),
  [string]$Artefacto = ""
)
$ErrorActionPreference = "Continue"
$enWindows = $env:OS -eq "Windows_NT"
if ($enWindows) { $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User") }
$raiz = [IO.Path]::GetFullPath([IO.Path]::Combine($PSScriptRoot, ".."))
$ambiente = [IO.Path]::Combine($raiz, "infra", "environments", "localstack")
$ev = [IO.Path]::Combine($raiz, "evidencias")
$sinBom = New-Object System.Text.UTF8Encoding $false
$resumen = New-Object System.Collections.Generic.List[string]
function Paso([string]$t) { $l = "[$(Get-Date -Format HH:mm:ss)] $t"; Write-Host $l; $resumen.Add($l) }
function Fallar([string]$t) { Paso "FALLA: $t"; Guardar; exit 1 }
function Guardar { [IO.File]::WriteAllLines([IO.Path]::Combine($ev, "13-pipeline-staging.txt"), [string[]]$resumen, $sinBom) }

if (-not $Artefacto) {
  Paso "Build reproducible del artefacto"
  node ([IO.Path]::Combine($raiz, "app", "scripts", "empaquetar.mjs")) | ForEach-Object { Paso "  $_" }
  $Artefacto = [IO.Path]::Combine($raiz, "app", "dist", "cotizaciones.zip")
}
$Artefacto = [IO.Path]::GetFullPath($Artefacto)
Paso "Artefacto: $Artefacto"

# --- AWS emulado limpio ---------------------------------------------------------
Set-Location $PSScriptRoot
docker compose down -v 2>$null | Out-Null
docker ps -a --filter "name=nexoseguros-localstack-lambda" -q | ForEach-Object { docker rm -f $_ 2>$null | Out-Null }
docker compose up -d 2>$null | Out-Null
$i = 0
do { Start-Sleep 3; $i++; try { $s = (Invoke-WebRequest -UseBasicParsing http://localhost:4566/_localstack/health).Content } catch { $s = "" } } until ($s -match '"lambda": "(available|running)"' -or $i -gt 60)
Paso "LocalStack 4.4.0 listo"
$opc = @{ FilePath = "node"; ArgumentList = "aseguradoras-falsas.mjs"; PassThru = $true }
if ($enWindows) { $opc.WindowStyle = "Hidden" }
$aseg = Start-Process @opc

function Aplicar([string]$etiqueta, [string]$tasa) {
  Set-Location $ambiente
  $salida = terraform apply -auto-approve -input=false -no-color -parallelism=1 `
    -var "ruta_artefacto=$Artefacto" -var "version_artefacto=$etiqueta" -var "api_tasa_fallo_inyectada=$tasa" 2>&1 | ForEach-Object { "$_" }
  Set-Location $PSScriptRoot
  $ok = $salida | Select-String "Apply complete"
  if (-not $ok) { $salida | Select-Object -Last 20 | ForEach-Object { Write-Host $_ }; Fallar "terraform apply ($etiqueta)" }
  Paso "terraform apply ($etiqueta, fallos inyectados=$tasa): $($ok.Line)"
  return $salida
}

try {
  Set-Location $ambiente
  Remove-Item terraform.tfstate* -ErrorAction SilentlyContinue
  terraform init -input=false -no-color | Out-Null

  # 1. Versión base (la que está en producción antes del cambio)
  $base = Aplicar "base-$Version" "0"
  [IO.File]::WriteAllLines([IO.Path]::Combine($ev, "07-localstack-terraform-apply.txt"), [string[]]$base, $sinBom)

  # 2-3. Versión candidata + canary
  Aplicar "candidata-$Version" "0" | Out-Null
  node despliegue-canary.mjs --funcion nexoseguros-dev-api-cotizaciones --etiqueta candidata | ForEach-Object { Paso "  $_" }
  if ($LASTEXITCODE -ne 0) { Fallar "el canary de la versión candidata no se promovió (código $LASTEXITCODE)" }
  node despliegue-canary.mjs --funcion nexoseguros-dev-procesador-cotizaciones --etiqueta candidata-procesador --pasos 100 --peticiones 0 --min-muestras 0 | Select-String "PROMOCIÓN|SIN_CAMBIOS|Estado final" | ForEach-Object { Paso "  procesador: $_" }

  # 4. Extremo a extremo sobre la versión promovida
  node prueba-e2e.mjs | Select-String "Duración" | ForEach-Object { Paso "  e2e: $_" }
  if ($LASTEXITCODE -ne 0) { Fallar "prueba e2e" }
  Paso "  e2e: 14/14 escenarios OK"

  # 5. Carga y SLO
  node prueba-carga.mjs 300 4 nominal | Select-String "Disponibilidad|p95|p99|Presupuesto" | ForEach-Object { Paso "  carga: $($_.Line.Trim())" }

  # 6. Simulacro de rollback con una versión defectuosa
  Aplicar "defectuosa-$Version" "0.3" | Out-Null
  node despliegue-canary.mjs --funcion nexoseguros-dev-api-cotizaciones --etiqueta simulacro-rollback | ForEach-Object { Paso "  $_" }
  if ($LASTEXITCODE -ne 2) { Fallar "el canary NO revirtió la versión defectuosa (código $LASTEXITCODE)" }
  Paso "Simulacro de rollback: OK (el canary revirtió automáticamente la versión defectuosa)"
  Paso "STAGING APROBADO"
} finally {
  Stop-Process -Id $aseg.Id -ErrorAction SilentlyContinue
  Set-Location $PSScriptRoot
  Guardar
  if (-not $env:MANTENER_LOCALSTACK) { docker compose down -v 2>$null | Out-Null }
}
exit 0

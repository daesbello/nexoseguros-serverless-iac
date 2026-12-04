# Archivo: localstack/ejecutar-localstack.ps1
# Ciclo completo y reproducible de la prueba de integración en "AWS local":
#   1) LocalStack limpio  2) terraform apply del módulo serverless real
#   3) aseguradoras falsas  4) prueba e2e  5) evidencias  6) apagado
# Uso: .\localstack\ejecutar-localstack.ps1   (con $env:MANTENER_LOCALSTACK=1 no apaga al final)
# Funciona en Windows PowerShell 5.1 (Docker Desktop) y en PowerShell 7 en Linux
# (por ejemplo, el job "localstack" de GitHub Actions).
$ErrorActionPreference = "Continue" # docker escribe su progreso en stderr
$enWindows = $env:OS -eq "Windows_NT"
if ($enWindows) {
  # Refresca el PATH por si Terraform/Docker se instalaron en esta sesión
  $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
}
$raiz = [IO.Path]::GetFullPath([IO.Path]::Combine($PSScriptRoot, ".."))
$ev = [IO.Path]::Combine($raiz, "evidencias")
$ambiente = [IO.Path]::Combine($raiz, "infra", "environments", "localstack")
Set-Location $PSScriptRoot

docker compose down -v 2>$null | Out-Null
# Contenedores Lambda que hayan quedado de corridas anteriores
docker ps -a --filter "name=nexoseguros-localstack-lambda" -q | ForEach-Object { docker rm -f $_ 2>$null | Out-Null }
docker compose up -d 2>$null | Out-Null
$intentos = 0
do {
  Start-Sleep 3
  $intentos++
  try { $s = (Invoke-WebRequest -UseBasicParsing http://localhost:4566/_localstack/health).Content } catch { $s = "" }
} until ($s -match '"lambda": "(available|running)"' -or $intentos -gt 60)
Write-Host "LocalStack listo"

$opciones = @{ FilePath = "node"; ArgumentList = "aseguradoras-falsas.mjs"; PassThru = $true }
if ($enWindows) { $opciones.WindowStyle = "Hidden" }
$aseg = Start-Process @opciones
$codigo = 1
try {
  Set-Location $ambiente
  Remove-Item terraform.tfstate* -ErrorAction SilentlyContinue
  terraform init -input=false -no-color | Out-Null
  # -parallelism=1: en serie, porque LocalStack 4.4 puede bloquearse si crea SNS y SQS a la vez
  $salida = terraform apply -auto-approve -input=false -no-color -parallelism=1 2>&1 | ForEach-Object { "$_" }
  [IO.File]::WriteAllLines([IO.Path]::Combine($ev, "07-localstack-terraform-apply.txt"), [string[]]$salida, (New-Object System.Text.UTF8Encoding $false))
  $salida | Select-String "Apply complete"
  Set-Location $PSScriptRoot
  node prueba-e2e.mjs
  $codigo = $LASTEXITCODE
} finally {
  Stop-Process -Id $aseg.Id -ErrorAction SilentlyContinue
  Set-Location $PSScriptRoot
  if (-not $env:MANTENER_LOCALSTACK) { docker compose down -v 2>$null | Out-Null }
}
exit $codigo

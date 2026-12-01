# Archivo: scripts/plan-offline.ps1
# Genera un "terraform plan" SIN conectarse a AWS, para evidenciar qué crearía
# la Entrega 2 sin credenciales reales ni recursos creados.
#  - Usa un backend local temporal en lugar del bucket S3 remoto.
#  - Configura el proveedor con valores de marcador NO válidos y desactiva las
#    validaciones contra STS/IMDS. Ninguna llamada llega a AWS porque el estado
#    está vacío y los data sources usados (aws_iam_policy_document, archive_file)
#    se calculan localmente.
# Deja el plan en JSON en infra/.offline/plan.json (lo usan las pruebas de
# políticas de infra/tests). Los archivos *_override.tf se borran al terminar.
# Funciona en Windows PowerShell 5.1 y en PowerShell 7 (Linux, GitHub Actions).
param([string]$Ambiente = "dev")
$ErrorActionPreference = "Stop"
$raiz = [IO.Path]::GetFullPath([IO.Path]::Combine($PSScriptRoot, ".."))
$dir = [IO.Path]::Combine($raiz, "environments", $Ambiente)
$offline = [IO.Path]::Combine($raiz, ".offline")
$override = [IO.Path]::Combine($dir, "zz_offline_override.tf")
$sinBom = New-Object System.Text.UTF8Encoding $false

$contenido = @'
terraform {
  backend "local" {
    path = "../../.offline/terraform.tfstate"
  }
}

provider "aws" {
  access_key                  = "MARCADOR-PLAN-OFFLINE-NO-VALIDO"
  secret_key                  = "MARCADOR-PLAN-OFFLINE-NO-VALIDO"
  skip_credentials_validation = true
  skip_requesting_account_id  = true
  skip_metadata_api_check     = true
  skip_region_validation      = true
}
'@
[IO.File]::WriteAllText($override, $contenido, $sinBom)
New-Item -ItemType Directory -Force $offline | Out-Null
try {
  Push-Location $dir
  terraform init -reconfigure -input=false -no-color | Out-Host
  if ($LASTEXITCODE -ne 0) { throw "terraform init falló" }
  terraform plan -input=false -no-color -out=tfplan | Out-Host
  if ($LASTEXITCODE -ne 0) { throw "terraform plan falló" }
  $json = (terraform show -no-color -json tfplan) -join "`n"
  [IO.File]::WriteAllText([IO.Path]::Combine($offline, "plan.json"), $json, $sinBom)
  Remove-Item tfplan -Force
} finally {
  Pop-Location
  Remove-Item $override -Force
}

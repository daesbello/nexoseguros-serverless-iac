# Archivo: environments/localstack/main.tf
# Reutiliza los módulos security y serverless sin cambios de lógica; solo
# activa "emulador_local" (sin Cognito/API Gateway v2/VPC, que LocalStack
# Community no soporta) y acorta el timeout para que la prueba dure minutos.

module "security" {
  source       = "../../modules/security"
  project_name = "nexoseguros"
  environment  = "dev"
}

module "serverless" {
  source       = "../../modules/serverless"
  project_name = "nexoseguros"
  environment  = "dev"
  region       = "us-east-1"

  emulador_local     = true
  timeout_procesador = 5 # visibility timeout = 30 s
  kms_key_arn        = module.security.kms_data_key_arn

  ruta_codigo                    = "${path.root}/../../../app/src"
  version_artefacto              = var.version_artefacto
  ruta_artefacto                 = var.ruta_artefacto
  api_tasa_fallo_inyectada       = var.api_tasa_fallo_inyectada
  origen_portal                  = "http://localhost:4200"
  callback_urls                  = ["http://localhost:4200/auth/callback"]
  api_concurrencia_reservada     = 5
  procesador_concurrencia_maxima = 2
}

# Solo en el emulador: valor de prueba del secreto. Apunta a las aseguradoras
# falsas que corren en este equipo (localstack/aseguradoras-falsas.mjs).
resource "aws_secretsmanager_secret_version" "aseguradoras_prueba" {
  secret_id = module.serverless.secreto_aseguradoras_arn
  secret_string = jsonencode({
    aseguradoras = [
      for c in ["ANDINA", "PACIFICO", "CARIBE"] : {
        codigo = c
        url    = "http://host.docker.internal:4010/${lower(c)}"
        apiKey = "clave-local-de-prueba"
      }
    ]
  })
}

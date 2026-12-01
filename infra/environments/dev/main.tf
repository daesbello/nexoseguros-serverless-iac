# Archivo: environments/dev/main.tf
# Composición del ambiente. En el repositorio completo este archivo también
# instancia los módulos compute (ECS Fargate), database (RDS) y edge
# (CloudFront + WAF) de la Entrega 1; aquí se valida el subconjunto que la
# Entrega 2 modifica o reutiliza: network + security + serverless.

locals {
  common_tags = {
    Proyecto      = "NexoSeguros"
    Ambiente      = var.environment
    GestionadoPor = "Terraform"
    Componente    = "cotizacion-serverless"
    CentroCosto   = "TI-Plataforma"
  }
}

module "network" {
  source             = "../../modules/network"
  project_name       = "nexoseguros"
  environment        = var.environment
  region             = var.region
  vpc_cidr           = var.vpc_cidr
  availability_zones = var.availability_zones
  nat_por_zona       = var.environment == "prod" # dev: un solo NAT para ahorrar
  common_tags        = local.common_tags
}

module "security" {
  source       = "../../modules/security"
  project_name = "nexoseguros"
  environment  = var.environment
  common_tags  = local.common_tags
}

# Entrega 2: flujo serverless conectado a la red y a la llave KMS existentes
module "serverless" {
  source       = "../../modules/serverless"
  project_name = "nexoseguros"
  environment  = var.environment
  region       = var.region
  common_tags  = local.common_tags

  vpc_id                 = module.network.vpc_id
  private_app_subnet_ids = module.network.private_app_subnet_ids
  kms_key_arn            = module.security.kms_data_key_arn

  ruta_codigo   = "${path.root}/../../../app/src"
  origen_portal = var.origen_portal
  callback_urls = var.callback_urls

  api_concurrencia_reservada     = var.environment == "prod" ? 100 : 20
  procesador_concurrencia_maxima = var.environment == "prod" ? 15 : 5
  retencion_logs_dias            = var.environment == "prod" ? 90 : 30
  correo_alertas                 = var.correo_alertas
  ecs_task_role_name             = var.ecs_task_role_name
}

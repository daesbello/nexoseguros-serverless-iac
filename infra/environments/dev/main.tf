# Archivo: environments/dev/main.tf
# Composición consolidada del ambiente (Entregas 1, 2 y 3): red, seguridad,
# cómputo ECS (API v1), base de datos RDS y flujo serverless (API v2).
# El módulo edge (CloudFront + WAF + S3 del portal) se mantiene como en la
# Entrega 1 y no se incluye en esta validación.

locals {
  common_tags = {
    Proyecto      = "NexoSeguros"
    Ambiente      = var.environment
    GestionadoPor = "Terraform"
    Componente    = "plataforma-cotizacion"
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

# Entrega 1: backend en ECS Fargate (rolling update + autoescalado)
module "compute" {
  source                 = "../../modules/compute"
  project_name           = "nexoseguros"
  environment            = var.environment
  region                 = var.region
  common_tags            = local.common_tags
  vpc_id                 = module.network.vpc_id
  public_subnet_ids      = module.network.public_subnet_ids
  private_app_subnet_ids = module.network.private_app_subnet_ids
  imagen                 = var.imagen_backend
  secreto_db_arn         = module.database.secreto_arn
  kms_key_arn            = module.security.kms_data_key_arn
  tareas_min             = 1
  tareas_max             = 3
}

# Entrega 1: PostgreSQL (single-AZ en dev para ahorrar)
module "database" {
  source         = "../../modules/database"
  project_name   = "nexoseguros"
  environment    = var.environment
  common_tags    = local.common_tags
  vpc_id         = module.network.vpc_id
  db_subnet_ids  = module.network.private_db_subnet_ids
  sg_origen_id   = module.compute.ecs_security_group_id
  kms_key_arn    = module.security.kms_data_key_arn
  multi_az       = false
  instance_class = "db.t4g.micro"
}

# Entrega 2 y 3: flujo serverless con canary
module "serverless" {
  source       = "../../modules/serverless"
  project_name = "nexoseguros"
  environment  = var.environment
  region       = var.region
  common_tags  = local.common_tags

  vpc_id                 = module.network.vpc_id
  private_app_subnet_ids = module.network.private_app_subnet_ids
  kms_key_arn            = module.security.kms_data_key_arn

  ruta_codigo       = "${path.root}/../../../app/src"
  version_artefacto = var.version_artefacto
  ruta_artefacto    = var.ruta_artefacto
  origen_portal     = var.origen_portal
  callback_urls     = var.callback_urls

  api_concurrencia_reservada     = 20
  procesador_concurrencia_maxima = 5
  retencion_logs_dias            = 30
  correo_alertas                 = var.correo_alertas
  ecs_task_role_name             = module.compute.ecs_task_role_name
}

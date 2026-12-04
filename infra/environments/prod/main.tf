# Archivo: environments/prod/main.tf
# Producción: mismos módulos que dev con parámetros de alta disponibilidad.
#  - 2 NAT Gateway (uno por AZ), RDS Multi-AZ, ECS con mínimo 2 tareas (una por AZ)
#  - Lambda API con concurrencia aprovisionada autoescalable (2-20) y canary CodeDeploy
#  - Réplicas en la región DR: DynamoDB Global Table y respaldos de RDS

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
  nat_por_zona       = true
  common_tags        = local.common_tags
}

module "security" {
  source       = "../../modules/security"
  project_name = "nexoseguros"
  environment  = var.environment
  common_tags  = local.common_tags
}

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
  certificado_arn        = var.certificado_arn
  cpu                    = 1024
  memoria                = 2048
  tareas_min             = 2 # una por zona de disponibilidad
  tareas_max             = 10
  retencion_logs_dias    = 90
}

module "database" {
  source                   = "../../modules/database"
  project_name             = "nexoseguros"
  environment              = var.environment
  common_tags              = local.common_tags
  vpc_id                   = module.network.vpc_id
  db_subnet_ids            = module.network.private_db_subnet_ids
  sg_origen_id             = module.compute.ecs_security_group_id
  kms_key_arn              = module.security.kms_data_key_arn
  multi_az                 = true
  instance_class           = "db.t4g.medium"
  retencion_respaldos_dias = 14
}

# --- Región DR ---------------------------------------------------------------
resource "aws_kms_key" "dr" {
  provider                = aws.dr
  description             = "nexoseguros-prod datos en región DR"
  deletion_window_in_days = 30
  enable_key_rotation     = true
}

# Respaldos automáticos de RDS replicados a la región DR (RPO <= 24 h aun si cae
# la región principal; restauración PITR en DR)
resource "aws_db_instance_automated_backups_replication" "dr" {
  provider               = aws.dr
  source_db_instance_arn = module.database.db_instance_arn
  kms_key_id             = aws_kms_key.dr.arn
  retention_period       = 7
}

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

  api_concurrencia_reservada     = 100
  procesador_concurrencia_maxima = 15
  concurrencia_aprovisionada_min = 2
  concurrencia_aprovisionada_max = 20
  retencion_logs_dias            = 90
  correo_alertas                 = var.correo_alertas
  ecs_task_role_name             = module.compute.ecs_task_role_name

  # DynamoDB Global Table: réplica activa en la región DR
  region_dr      = var.region_dr
  kms_key_arn_dr = aws_kms_key.dr.arn
}

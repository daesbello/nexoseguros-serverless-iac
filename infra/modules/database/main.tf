# Archivo: modules/database/main.tf
# RDS PostgreSQL de la Entrega 1: sistema de registro de radicados y pólizas.
# Alta disponibilidad: Multi-AZ (réplica síncrona + failover automático en
# ~60-120 s). Recuperación: respaldos diarios + PITR; en prod los respaldos se
# replican a la región DR (environments/prod).

locals {
  nombre = "${var.project_name}-${var.environment}"
}

resource "aws_db_subnet_group" "main" {
  name       = "${local.nombre}-db"
  subnet_ids = var.db_subnet_ids
  tags       = var.common_tags
}

resource "aws_security_group" "rds" {
  name        = "${local.nombre}-sg-rds"
  description = "RDS: PostgreSQL solo desde las tareas ECS"
  vpc_id      = var.vpc_id

  ingress {
    description     = "PostgreSQL desde sg-ecs"
    from_port       = 5432
    to_port         = 5432
    protocol        = "tcp"
    security_groups = [var.sg_origen_id]
  }
  tags = merge(var.common_tags, { Name = "sg-rds" })
}

# Solo conexiones cifradas (TLS) a la base de datos
resource "aws_db_parameter_group" "postgres" {
  name   = "${local.nombre}-postgres16"
  family = "postgres16"

  parameter {
    name  = "rds.force_ssl"
    value = "1"
  }
  parameter {
    name  = "log_min_duration_statement"
    value = "500" # registra consultas lentas (> 500 ms)
  }
  tags = var.common_tags
}

resource "aws_db_instance" "main" {
  identifier     = "${local.nombre}-postgres"
  engine         = "postgres"
  engine_version = "16"
  instance_class = var.instance_class

  allocated_storage     = 20
  max_allocated_storage = 100 # autoescalado de almacenamiento
  storage_type          = "gp3"
  storage_encrypted     = true
  kms_key_id            = var.kms_key_arn

  db_name  = "nexoseguros"
  username = "nexo_admin"
  # La contraseña la genera, guarda y ROTA RDS en Secrets Manager: nunca pasa
  # por Terraform, Git ni el estado.
  manage_master_user_password         = true
  master_user_secret_kms_key_id       = var.kms_key_arn
  iam_database_authentication_enabled = true

  db_subnet_group_name   = aws_db_subnet_group.main.name
  vpc_security_group_ids = [aws_security_group.rds.id]
  parameter_group_name   = aws_db_parameter_group.postgres.name
  publicly_accessible    = false

  multi_az                  = var.multi_az
  backup_retention_period   = var.retencion_respaldos_dias
  backup_window             = "08:00-09:00" # 3-4 a. m. hora Colombia
  maintenance_window        = "sun:09:00-sun:10:00"
  copy_tags_to_snapshot     = true
  deletion_protection       = var.environment == "prod"
  skip_final_snapshot       = var.environment != "prod"
  final_snapshot_identifier = var.environment == "prod" ? "${local.nombre}-postgres-final" : null

  performance_insights_enabled    = true
  performance_insights_kms_key_id = var.kms_key_arn
  enabled_cloudwatch_logs_exports = ["postgresql", "upgrade"]
  auto_minor_version_upgrade      = true

  tags = var.common_tags
}

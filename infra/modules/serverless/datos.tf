# Archivo: modules/serverless/datos.tf
# Almacenamiento y mensajería del flujo orientado a eventos:
# DynamoDB (estado + idempotencia), SQS (cola de trabajo + DLQ),
# EventBridge (eventos de dominio) y Secrets Manager (llaves de aliados).

locals {
  nombre             = "${var.project_name}-${var.environment}"
  timeout_procesador = var.timeout_procesador # segundos (20 en AWS)
  api_publica        = !var.emulador_local    # Cognito + API Gateway v2
  en_vpc             = length(var.private_app_subnet_ids) > 0
  max_receive_count  = 3 # recepciones antes de mover el mensaje a la DLQ
}

# --- Tabla de estado e idempotencia (on-demand: paga por solicitud) ---------
resource "aws_dynamodb_table" "cotizaciones" {
  name         = "${local.nombre}-cotizaciones"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "pk" # SOL#<radicado> | IDEM#<sub>#<Idempotency-Key>

  attribute {
    name = "pk"
    type = "S"
  }

  # Las claves de idempotencia expiran solas a las 24 h (TTL sin costo)
  ttl {
    attribute_name = "expira_en"
    enabled        = true
  }

  point_in_time_recovery {
    enabled = true # restauración a cualquier segundo de los últimos 35 días
  }

  server_side_encryption {
    enabled     = true
    kms_key_arn = var.kms_key_arn # misma llave de datos de la Entrega 1
  }

  # Réplica multi-región (DynamoDB Global Tables, activo-activo) para DR en prod.
  # Requiere el stream de cambios; la réplica tiene su propia llave KMS regional.
  stream_enabled   = var.region_dr != ""
  stream_view_type = var.region_dr != "" ? "NEW_AND_OLD_IMAGES" : null

  dynamic "replica" {
    for_each = var.region_dr == "" ? [] : [var.region_dr]
    content {
      region_name            = replica.value
      kms_key_arn            = var.kms_key_arn_dr
      point_in_time_recovery = true
    }
  }

  deletion_protection_enabled = var.environment == "prod"
  tags                        = var.common_tags
}

# --- Cola de trabajo con DLQ ------------------------------------------------
resource "aws_sqs_queue" "cotizaciones_dlq" {
  name                      = "${local.nombre}-cotizaciones-dlq"
  message_retention_seconds = 1209600 # 14 días para analizar y reprocesar
  sqs_managed_sse_enabled   = true
  tags                      = var.common_tags
}

resource "aws_sqs_queue" "cotizaciones" {
  name = "${local.nombre}-cotizaciones"
  # Regla de AWS: visibility timeout >= 6 x timeout de la función consumidora
  visibility_timeout_seconds = 6 * local.timeout_procesador
  message_retention_seconds  = 345600 # 4 días
  receive_wait_time_seconds  = 20     # long polling: menos llamadas vacías
  sqs_managed_sse_enabled    = true

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.cotizaciones_dlq.arn
    maxReceiveCount     = local.max_receive_count
  })
  tags = var.common_tags
}

# Solo la cola principal puede usar esta DLQ (y reprocesar desde ella)
resource "aws_sqs_queue_redrive_allow_policy" "cotizaciones_dlq" {
  queue_url = aws_sqs_queue.cotizaciones_dlq.id
  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns   = [aws_sqs_queue.cotizaciones.arn]
  })
}

# --- Bus de eventos de dominio ---------------------------------------------
resource "aws_cloudwatch_event_bus" "cotizaciones" {
  name = "${local.nombre}-cotizaciones"
  tags = var.common_tags
}

# Archivo de eventos: permite "replay" si un consumidor estuvo caído
resource "aws_cloudwatch_event_archive" "cotizaciones" {
  count            = var.emulador_local ? 0 : 1
  name             = "${local.nombre}-cotizaciones-archivo"
  event_source_arn = aws_cloudwatch_event_bus.cotizaciones.arn
  retention_days   = 7
}

resource "aws_cloudwatch_event_rule" "cotizacion_completada" {
  name           = "${local.nombre}-cotizacion-completada"
  description    = "Enruta CotizacionCompletada hacia el backend ECS (sincroniza RDS)"
  event_bus_name = aws_cloudwatch_event_bus.cotizaciones.name
  event_pattern = jsonencode({
    source        = ["nexoseguros.cotizaciones"]
    "detail-type" = ["CotizacionCompletada"]
  })
  tags = var.common_tags
}

# Integración con la Entrega 1: el backend en ECS Fargate consume esta cola y
# registra el resultado en RDS PostgreSQL (sistema de registro del radicado).
resource "aws_sqs_queue" "sincronizacion_core_dlq" {
  name                      = "${local.nombre}-sincronizacion-core-dlq"
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
  tags                      = var.common_tags
}

resource "aws_sqs_queue" "sincronizacion_core" {
  name                       = "${local.nombre}-sincronizacion-core"
  visibility_timeout_seconds = 60
  receive_wait_time_seconds  = 20
  sqs_managed_sse_enabled    = true
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.sincronizacion_core_dlq.arn
    maxReceiveCount     = 5
  })
  tags = var.common_tags
}

resource "aws_cloudwatch_event_target" "sincronizacion_core" {
  rule           = aws_cloudwatch_event_rule.cotizacion_completada.name
  event_bus_name = aws_cloudwatch_event_bus.cotizaciones.name
  target_id      = "sincronizacion-core-ecs"
  arn            = aws_sqs_queue.sincronizacion_core.arn

  retry_policy {
    maximum_event_age_in_seconds = 3600 # reintenta hasta 1 h
    maximum_retry_attempts       = 8
  }
  dead_letter_config {
    arn = aws_sqs_queue.sincronizacion_core_dlq.arn # eventos no entregados
  }
}

# Política de recurso: solo ESTA regla de EventBridge puede escribir en las colas
data "aws_iam_policy_document" "sincronizacion_core" {
  for_each = {
    principal = aws_sqs_queue.sincronizacion_core.arn
    dlq       = aws_sqs_queue.sincronizacion_core_dlq.arn
  }
  statement {
    sid       = "PermitirReglaEventBridge"
    actions   = ["sqs:SendMessage"]
    resources = [each.value]
    principals {
      type        = "Service"
      identifiers = ["events.amazonaws.com"]
    }
    condition {
      test     = "ArnEquals"
      variable = "aws:SourceArn"
      values   = [aws_cloudwatch_event_rule.cotizacion_completada.arn]
    }
  }
}

resource "aws_sqs_queue_policy" "sincronizacion_core" {
  queue_url = aws_sqs_queue.sincronizacion_core.id
  policy    = data.aws_iam_policy_document.sincronizacion_core["principal"].json
}

resource "aws_sqs_queue_policy" "sincronizacion_core_dlq" {
  queue_url = aws_sqs_queue.sincronizacion_core_dlq.id
  policy    = data.aws_iam_policy_document.sincronizacion_core["dlq"].json
}

# --- Secreto de aseguradoras: Terraform crea el contenedor, NO el valor -----
# El valor (URL + API key por aliado) se carga fuera de Git por el equipo
# DevOps con la CLI; así nunca queda en .tf, .tfvars ni en el estado.
resource "aws_secretsmanager_secret" "aseguradoras" {
  name                    = "${var.project_name}/${var.environment}/aseguradoras-api"
  description             = "URL y llaves API de aseguradoras aliadas (valor cargado fuera de Terraform)"
  kms_key_id              = var.kms_key_arn
  recovery_window_in_days = 7
  tags                    = var.common_tags
}

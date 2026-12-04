# Archivo: modules/serverless/funciones.tf
# Funciones Lambda (Node.js 22, arm64/Graviton) y su disparador SQS.

# Artefacto a desplegar. En el pipeline se usa el zip REPRODUCIBLE construido una
# sola vez (app/scripts/empaquetar.mjs) y promovido sin cambios de staging a prod
# ("build once, deploy many"). En local, si no se pasa, Terraform empaqueta app/src.
data "archive_file" "codigo" {
  count       = var.ruta_artefacto == "" ? 1 : 0
  type        = "zip"
  source_dir  = var.ruta_codigo
  output_path = "${path.root}/.build/cotizaciones.zip"
}

locals {
  artefacto      = var.ruta_artefacto != "" ? var.ruta_artefacto : data.archive_file.codigo[0].output_path
  artefacto_hash = var.ruta_artefacto != "" ? filebase64sha256(var.ruta_artefacto) : data.archive_file.codigo[0].output_base64sha256
}

resource "aws_cloudwatch_log_group" "api" {
  name              = "/aws/lambda/${local.nombre}-api-cotizaciones"
  retention_in_days = var.retencion_logs_dias
  tags              = var.common_tags
}

resource "aws_cloudwatch_log_group" "procesador" {
  name              = "/aws/lambda/${local.nombre}-procesador-cotizaciones"
  retention_in_days = var.retencion_logs_dias
  tags              = var.common_tags
}

# --- Lambda API: fuera de la VPC (solo usa DynamoDB y SQS por endpoints públicos
# con IAM y TLS), así evita ENI y arranca más rápido. ------------------------
resource "aws_lambda_function" "api" {
  function_name    = "${local.nombre}-api-cotizaciones"
  description      = "POST/GET /v2/cotizaciones: valida, registra idempotente y encola"
  role             = aws_iam_role.api.arn
  runtime          = "nodejs22.x"
  architectures    = ["arm64"] # Graviton: ~20 % menos costo por GB-s
  handler          = "api-cotizaciones.handler"
  filename         = local.artefacto
  source_code_hash = local.artefacto_hash
  memory_size      = 256
  timeout          = 10
  publish          = true # cada cambio crea una versión inmutable (base del canary)

  # Tope duro: aunque lleguen ataques que pasen WAF y throttling, la función
  # nunca usará más de N ejecuciones simultáneas (protege costo y cuota de cuenta).
  reserved_concurrent_executions = var.api_concurrencia_reservada
  kms_key_arn                    = var.kms_key_arn # variables de entorno cifradas con la CMK

  environment {
    variables = {
      AMBIENTE              = var.environment
      TABLA                 = aws_dynamodb_table.cotizaciones.name
      COLA_URL              = aws_sqs_queue.cotizaciones.url
      VERSION_ARTEFACTO     = var.version_artefacto                  # commit SHA del build
      INYECCION_FALLOS_TASA = tostring(var.api_tasa_fallo_inyectada) # 0 fuera de pruebas
    }
  }

  logging_config {
    log_format = "Text" # la app ya escribe JSON puro por línea (incluye EMF)
    log_group  = aws_cloudwatch_log_group.api.name
  }

  tracing_config {
    mode = "Active" # AWS X-Ray: traza API Gateway -> Lambda -> DynamoDB/SQS
  }

  tags       = var.common_tags
  depends_on = [aws_iam_role_policy.api]
}

# --- Lambda procesador: dentro de la VPC de la Entrega 1 ---------------------
resource "aws_security_group" "procesador" {
  count       = local.en_vpc ? 1 : 0
  name        = "${local.nombre}-sg-lambda-procesador"
  description = "Lambda procesador: sin ingreso; solo salida HTTPS"
  vpc_id      = var.vpc_id

  # Sin reglas de ingreso: nadie puede iniciar conexiones hacia la función.
  egress {
    description = "HTTPS hacia API de aseguradoras (via NAT con IP fija) y servicios AWS"
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
  tags = merge(var.common_tags, { Name = "sg-lambda-procesador" })
}

resource "aws_lambda_function" "procesador" {
  function_name    = "${local.nombre}-procesador-cotizaciones"
  description      = "Consume SQS, consulta aseguradoras y publica CotizacionCompletada"
  role             = aws_iam_role.procesador.arn
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  handler          = "procesador-cotizaciones.handler"
  filename         = local.artefacto
  source_code_hash = local.artefacto_hash
  memory_size      = 512
  timeout          = local.timeout_procesador
  publish          = true
  kms_key_arn      = var.kms_key_arn
  # Tope a nivel de función (además del maximum_concurrency del disparador SQS)
  reserved_concurrent_executions = var.procesador_concurrencia_maxima + 2

  # Subredes privadas de aplicación (10.0.11.0/24, 10.0.12.0/24): la salida a
  # Internet usa el NAT Gateway cuyas IP fijas conocen las aseguradoras.
  dynamic "vpc_config" {
    for_each = local.en_vpc ? [1] : []
    content {
      subnet_ids         = var.private_app_subnet_ids
      security_group_ids = [aws_security_group.procesador[0].id]
    }
  }

  environment {
    variables = {
      AMBIENTE          = var.environment
      TABLA             = aws_dynamodb_table.cotizaciones.name
      BUS_NOMBRE        = aws_cloudwatch_event_bus.cotizaciones.name
      SECRETO_ARN       = aws_secretsmanager_secret.aseguradoras.arn # solo el ARN, nunca el valor
      VERSION_ARTEFACTO = var.version_artefacto
    }
  }

  logging_config {
    log_format = "Text"
    log_group  = aws_cloudwatch_log_group.procesador.name
  }

  tracing_config {
    mode = "Active"
  }

  tags       = var.common_tags
  depends_on = [aws_iam_role_policy.procesador]
}

# --- Disparador: SQS -> Lambda (modelo "poll-based" administrado por AWS) ---
resource "aws_lambda_event_source_mapping" "procesador" {
  event_source_arn                   = aws_sqs_queue.cotizaciones.arn
  function_name                      = aws_lambda_alias.procesador_live.arn # SQS invoca el alias
  batch_size                         = 5
  maximum_batching_window_in_seconds = 2

  # Respuesta parcial: solo los mensajes fallidos vuelven a la cola
  function_response_types = ["ReportBatchItemFailures"]

  # Limita la presión sobre las API de las aseguradoras (rate limit contractual)
  scaling_config {
    maximum_concurrency = var.procesador_concurrencia_maxima
  }
}

# Archivo: modules/serverless/observabilidad.tf
# Alarmas mínimas, tablero y canal de notificación. Las métricas de negocio
# (CotizacionesRecibidas, CotizacionesFallidas, LatenciaAseguradora...) llegan
# por EMF desde los logs JSON de las funciones (namespace NexoSeguros/Cotizaciones).

resource "aws_sns_topic" "alarmas" {
  name              = "${local.nombre}-alarmas-serverless"
  kms_master_key_id = "alias/aws/sns"
  tags              = var.common_tags
}

resource "aws_sns_topic_subscription" "correo" {
  count     = var.correo_alertas == "" ? 0 : 1
  topic_arn = aws_sns_topic.alarmas.arn
  protocol  = "email"
  endpoint  = var.correo_alertas
}

locals {
  api_id = local.api_publica ? aws_apigatewayv2_api.cotizaciones[0].id : "sin-api-en-emulador"
  alarmas = {
    # Cualquier mensaje en la DLQ es un trámite que no se pudo cotizar
    dlq-con-mensajes = {
      namespace   = "AWS/SQS", metrica = "ApproximateNumberOfMessagesVisible", estadistica = "Maximum"
      dims        = { QueueName = aws_sqs_queue.cotizaciones_dlq.name }, umbral = 0, periodos = 1
      descripcion = "Hay solicitudes en la DLQ: revisar logs por correlation_id y reprocesar"
    }
    # Frescura de la cola: el trabajo se está acumulando (pico o procesador caído)
    cola-atrasada = {
      namespace   = "AWS/SQS", metrica = "ApproximateAgeOfOldestMessage", estadistica = "Maximum"
      dims        = { QueueName = aws_sqs_queue.cotizaciones.name }, umbral = 300, periodos = 3
      descripcion = "El mensaje más antiguo supera 5 min: revisar concurrencia y aseguradoras"
    }
    api-errores-5xx = {
      namespace   = "AWS/ApiGateway", metrica = "5xx", estadistica = "Sum"
      dims        = { ApiId = local.api_id, Stage = "$default" }, umbral = 5, periodos = 5
      descripcion = "Errores 5xx sostenidos en la API v2"
    }
    lambda-api-throttles = {
      namespace   = "AWS/Lambda", metrica = "Throttles", estadistica = "Sum"
      dims        = { FunctionName = aws_lambda_function.api.function_name }, umbral = 0, periodos = 3
      descripcion = "La Lambda API alcanzó su concurrencia reservada"
    }
    procesador-errores = {
      namespace   = "AWS/Lambda", metrica = "Errors", estadistica = "Sum"
      dims        = { FunctionName = aws_lambda_function.procesador.function_name }, umbral = 0, periodos = 3
      descripcion = "Errores no controlados en el procesador"
    }
    cotizaciones-fallidas = {
      namespace   = "NexoSeguros/Cotizaciones", metrica = "CotizacionesFallidas", estadistica = "Sum"
      dims        = { Ambiente = var.environment }, umbral = 0, periodos = 1
      descripcion = "Solicitudes marcadas FALLIDA tras agotar reintentos"
    }
  }
}

resource "aws_cloudwatch_metric_alarm" "serverless" {
  for_each            = { for k, v in local.alarmas : k => v if local.api_publica || v.namespace != "AWS/ApiGateway" }
  alarm_name          = "${local.nombre}-${each.key}"
  alarm_description   = each.value.descripcion
  namespace           = each.value.namespace
  metric_name         = each.value.metrica
  statistic           = each.value.estadistica
  dimensions          = each.value.dims
  period              = 60
  evaluation_periods  = each.value.periodos
  datapoints_to_alarm = each.value.periodos
  threshold           = each.value.umbral
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alarmas.arn]
  ok_actions          = [aws_sns_topic.alarmas.arn]
  tags                = var.common_tags
}

# SLI de latencia: p95 de la API por encima de 1 s durante 5 minutos
resource "aws_cloudwatch_metric_alarm" "api_latencia_p95" {
  count               = local.api_publica ? 1 : 0
  alarm_name          = "${local.nombre}-api-latencia-p95"
  alarm_description   = "SLI latencia: p95 de la API v2 > 1000 ms"
  namespace           = "AWS/ApiGateway"
  metric_name         = "Latency"
  extended_statistic  = "p95"
  dimensions          = { ApiId = local.api_id, Stage = "$default" }
  period              = 60
  evaluation_periods  = 5
  datapoints_to_alarm = 5
  threshold           = 1000
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alarmas.arn]
  tags                = var.common_tags
}

resource "aws_cloudwatch_dashboard" "serverless" {
  dashboard_name = "${local.nombre}-cotizaciones-serverless"
  dashboard_body = jsonencode({
    widgets = [
      {
        type = "metric", x = 0, y = 0, width = 12, height = 6
        properties = {
          title  = "API v2: peticiones, 4xx y 5xx"
          region = var.region
          stat   = "Sum"
          period = 60
          metrics = [
            ["AWS/ApiGateway", "Count", "ApiId", local.api_id, "Stage", "$default"],
            [".", "4xx", ".", ".", ".", "."],
            [".", "5xx", ".", ".", ".", "."],
          ]
        }
      },
      {
        type = "metric", x = 12, y = 0, width = 12, height = 6
        properties = {
          title  = "Cola: profundidad, antigüedad y DLQ"
          region = var.region
          stat   = "Maximum"
          period = 60
          metrics = [
            ["AWS/SQS", "ApproximateNumberOfMessagesVisible", "QueueName", aws_sqs_queue.cotizaciones.name],
            [".", "ApproximateAgeOfOldestMessage", ".", "."],
            [".", "ApproximateNumberOfMessagesVisible", ".", aws_sqs_queue.cotizaciones_dlq.name],
          ]
        }
      },
      {
        type = "metric", x = 0, y = 6, width = 12, height = 6
        properties = {
          title  = "Lambda: concurrencia y duración p95"
          region = var.region
          period = 60
          metrics = [
            ["AWS/Lambda", "ConcurrentExecutions", "FunctionName", aws_lambda_function.procesador.function_name, { stat = "Maximum" }],
            [".", "Duration", ".", ".", { stat = "p95" }],
            [".", "Duration", ".", aws_lambda_function.api.function_name, { stat = "p95" }],
          ]
        }
      },
      {
        type = "metric", x = 12, y = 6, width = 12, height = 6
        properties = {
          title  = "Negocio: recibidas vs. completadas vs. fallidas"
          region = var.region
          stat   = "Sum"
          period = 300
          metrics = [
            ["NexoSeguros/Cotizaciones", "CotizacionesCompletadas", "Ambiente", var.environment, "Estado", "COTIZADA"],
            [".", "CotizacionesFallidas", "Ambiente", var.environment],
            [".", "DuplicadosDescartados", "Ambiente", var.environment],
          ]
        }
      },
    ]
  })
}

# ============================================================================
# Entrega 3: observabilidad avanzada
# ============================================================================

# --- Percentil 99 (la cola larga es la que sienten los usuarios en campaña) ---
resource "aws_cloudwatch_metric_alarm" "api_latencia_p99" {
  count               = local.api_publica ? 1 : 0
  alarm_name          = "${local.nombre}-api-latencia-p99"
  alarm_description   = "SLO latencia: p99 de la API v2 > 2,5 s durante 5 min"
  namespace           = "AWS/ApiGateway"
  metric_name         = "Latency"
  extended_statistic  = "p99"
  dimensions          = { ApiId = local.api_id, Stage = "$default" }
  period              = 60
  evaluation_periods  = 5
  datapoints_to_alarm = 5
  threshold           = 2500
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alarmas.arn]
  tags                = var.common_tags
}

resource "aws_cloudwatch_metric_alarm" "procesador_duracion_p99" {
  alarm_name          = "${local.nombre}-procesador-duracion-p99"
  alarm_description   = "p99 del procesador > 75 % de su timeout: riesgo de timeouts y reintentos"
  namespace           = "AWS/Lambda"
  metric_name         = "Duration"
  extended_statistic  = "p99"
  dimensions          = { FunctionName = aws_lambda_function.procesador.function_name }
  period              = 300
  evaluation_periods  = 2
  threshold           = local.timeout_procesador * 1000 * 0.75
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alarmas.arn]
  tags                = var.common_tags
}

# --- Alertas por consumo del presupuesto de error (burn rate, multiventana) ---
# SLO 99,9 % => presupuesto de error 0,1 % al mes. Se alerta cuando el error se
# consume 14,4 veces más rápido de lo sostenible (se agotaría el 2 % del
# presupuesto en 1 h) en una ventana larga Y en una corta (evita falsos positivos
# y se apaga rápido al recuperarse). La ventana lenta (6 h / 30 min, x6) captura
# degradaciones graduales.
locals {
  presupuesto_error = 1 - var.slo_disponibilidad
  ventanas_burn = {
    rapida-larga = { periodo = 3600, factor = 14.4 }
    rapida-corta = { periodo = 300, factor = 14.4 }
    lenta-larga  = { periodo = 21600, factor = 6 }
    lenta-corta  = { periodo = 1800, factor = 6 }
  }
}

resource "aws_cloudwatch_metric_alarm" "burn_rate" {
  for_each            = local.api_publica ? local.ventanas_burn : {}
  alarm_name          = "${local.nombre}-burn-rate-${each.key}"
  alarm_description   = "Tasa de 5xx > ${each.value.factor}x el presupuesto de error (ventana ${each.value.periodo / 60} min)"
  evaluation_periods  = 1
  threshold           = each.value.factor * local.presupuesto_error
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"

  metric_query {
    id          = "tasa_error"
    expression  = "IF(peticiones > 0, errores / peticiones, 0)"
    label       = "Tasa de error 5xx"
    return_data = true
  }
  metric_query {
    id = "errores"
    metric {
      namespace   = "AWS/ApiGateway"
      metric_name = "5xx"
      dimensions  = { ApiId = local.api_id, Stage = "$default" }
      period      = each.value.periodo
      stat        = "Sum"
    }
  }
  metric_query {
    id = "peticiones"
    metric {
      namespace   = "AWS/ApiGateway"
      metric_name = "Count"
      dimensions  = { ApiId = local.api_id, Stage = "$default" }
      period      = each.value.periodo
      stat        = "Sum"
    }
  }
  tags = var.common_tags
}

resource "aws_cloudwatch_composite_alarm" "burn_rate" {
  for_each          = local.api_publica ? toset(["rapida", "lenta"]) : toset([])
  alarm_name        = "${local.nombre}-slo-disponibilidad-burn-${each.key}"
  alarm_description = "Consumo ${each.key} del presupuesto de error del SLO ${var.slo_disponibilidad * 100} %: page al equipo DevOps"
  alarm_rule        = "ALARM(\"${aws_cloudwatch_metric_alarm.burn_rate["${each.key}-larga"].alarm_name}\") AND ALARM(\"${aws_cloudwatch_metric_alarm.burn_rate["${each.key}-corta"].alarm_name}\")"
  alarm_actions     = [aws_sns_topic.alarmas.arn]
  ok_actions        = [aws_sns_topic.alarmas.arn]
  tags              = var.common_tags
}

# --- Consultas guardadas de CloudWatch Logs Insights (trazabilidad) ----------
resource "aws_cloudwatch_query_definition" "traza" {
  count           = var.emulador_local ? 0 : 1 # LocalStack no implementa PutQueryDefinition
  name            = "${local.nombre}/trazabilidad/por-trace-id"
  log_group_names = [aws_cloudwatch_log_group.api.name, aws_cloudwatch_log_group.procesador.name]
  query_string    = <<-EOQ
    fields @timestamp, funcion, version, evento, correlation_id, span_id, status, estado, aseguradora, duracion_ms
    | filter trace_id = "REEMPLAZAR_TRACE_ID"
    | sort @timestamp asc
  EOQ
}

resource "aws_cloudwatch_query_definition" "latencia_por_version" {
  count           = var.emulador_local ? 0 : 1 # LocalStack no implementa PutQueryDefinition
  name            = "${local.nombre}/canary/latencia-y-errores-por-version"
  log_group_names = [aws_cloudwatch_log_group.api.name]
  query_string    = <<-EOQ
    filter evento = "peticion_atendida" or evento = "error_no_controlado"
    | stats count(*) as peticiones,
            sum(evento = "error_no_controlado") as errores,
            pct(duracion_ms, 95) as p95_ms,
            pct(duracion_ms, 99) as p99_ms
      by version
  EOQ
}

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

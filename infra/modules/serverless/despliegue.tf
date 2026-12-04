# Archivo: modules/serverless/despliegue.tf
# Estrategia de despliegue CANARY para las Lambdas (Entrega 3).
#
# - Cada "terraform apply" con código nuevo publica una VERSIÓN inmutable
#   (publish = true en funciones.tf), pero el alias "live" que reciben API Gateway
#   y SQS NO cambia: Terraform ignora su versión (lifecycle.ignore_changes).
# - El cambio de tráfico lo hace el pipeline:
#     * En AWS: AWS CodeDeploy con LambdaCanary10Percent5Minutes (10 % del
#       tráfico a la versión nueva durante 5 min) y rollback automático si se
#       dispara cualquiera de las alarmas de canary.
#     * En LocalStack (sin CodeDeploy en la edición gratuita): el script
#       scripts/despliegue-canary.mjs hace lo mismo con pesos del alias
#       (10 % -> 50 % -> 100 %) y mide error y p95 por versión.

resource "aws_lambda_alias" "api_live" {
  name             = "live"
  description      = "Tráfico de producción; el pipeline mueve los pesos (canary)"
  function_name    = aws_lambda_function.api.function_name
  function_version = aws_lambda_function.api.version

  lifecycle {
    ignore_changes = [function_version, routing_config]
  }
}

resource "aws_lambda_alias" "procesador_live" {
  name             = "live"
  description      = "Versión que consume la cola; el pipeline la promueve"
  function_name    = aws_lambda_function.procesador.function_name
  function_version = aws_lambda_function.procesador.version

  lifecycle {
    ignore_changes = [function_version, routing_config]
  }
}

# --- Alarmas que deciden el rollback (se evalúan sobre el alias "live") -------
locals {
  alarmas_canary = {
    api-errores = {
      funcion     = aws_lambda_function.api.function_name, metrica = "Errors", estadistica = "Sum", umbral = 0
      descripcion = "Canary API: cualquier error no controlado en el alias live revierte el despliegue"
    }
    api-duracion-p99 = {
      funcion     = aws_lambda_function.api.function_name, metrica = "Duration", estadistica = null, umbral = 1500
      descripcion = "Canary API: p99 de duración > 1,5 s revierte el despliegue"
    }
    procesador-errores = {
      funcion     = aws_lambda_function.procesador.function_name, metrica = "Errors", estadistica = "Sum", umbral = 0
      descripcion = "Canary procesador: errores no controlados revierten el despliegue"
    }
  }
}

resource "aws_cloudwatch_metric_alarm" "canary" {
  for_each            = local.alarmas_canary
  alarm_name          = "${local.nombre}-canary-${each.key}"
  alarm_description   = each.value.descripcion
  namespace           = "AWS/Lambda"
  metric_name         = each.value.metrica
  statistic           = each.value.estadistica
  extended_statistic  = each.value.estadistica == null ? "p99" : null
  dimensions          = { FunctionName = each.value.funcion, Resource = "${each.value.funcion}:live" }
  period              = 60
  evaluation_periods  = 1
  threshold           = each.value.umbral
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alarmas.arn]
  tags                = var.common_tags
}

# --- AWS CodeDeploy (solo en AWS real) ---------------------------------------
data "aws_iam_policy_document" "confianza_codedeploy" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["codedeploy.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "codedeploy" {
  count              = local.api_publica ? 1 : 0
  name               = "${local.nombre}-rol-codedeploy-lambda"
  assume_role_policy = data.aws_iam_policy_document.confianza_codedeploy.json
  tags               = var.common_tags
}

# Política administrada mínima de AWS para CodeDeploy en Lambda: solo puede
# actualizar alias, leer versiones e invocar hooks de validación.
resource "aws_iam_role_policy_attachment" "codedeploy" {
  count      = local.api_publica ? 1 : 0
  role       = aws_iam_role.codedeploy[0].name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSCodeDeployRoleForLambdaLimited"
}

resource "aws_codedeploy_app" "lambdas" {
  count            = local.api_publica ? 1 : 0
  name             = "${local.nombre}-cotizaciones"
  compute_platform = "Lambda"
  tags             = var.common_tags
}

resource "aws_codedeploy_deployment_group" "lambdas" {
  for_each               = local.api_publica ? toset(["api", "procesador"]) : toset([])
  app_name               = aws_codedeploy_app.lambdas[0].name
  deployment_group_name  = "${local.nombre}-${each.key}"
  service_role_arn       = aws_iam_role.codedeploy[0].arn
  deployment_config_name = var.configuracion_canary

  deployment_style {
    deployment_type   = "BLUE_GREEN"
    deployment_option = "WITH_TRAFFIC_CONTROL"
  }

  # Rollback automático: si el despliegue falla o si suena una alarma de canary
  auto_rollback_configuration {
    enabled = true
    events  = ["DEPLOYMENT_FAILURE", "DEPLOYMENT_STOP_ON_ALARM"]
  }

  alarm_configuration {
    enabled = true
    alarms  = [for k, a in aws_cloudwatch_metric_alarm.canary : a.alarm_name if startswith(k, each.key)]
  }

  tags = var.common_tags
}

# --- Autoescalado de concurrencia aprovisionada (solo prod) -------------------
# Elimina el cold start de la API en horario comercial y escala con la demanda:
# mantiene el uso de la concurrencia aprovisionada cerca del 70 %.
resource "aws_appautoscaling_target" "api" {
  count              = local.api_publica && var.concurrencia_aprovisionada_max > 0 ? 1 : 0
  service_namespace  = "lambda"
  resource_id        = "function:${aws_lambda_function.api.function_name}:${aws_lambda_alias.api_live.name}"
  scalable_dimension = "lambda:function:ProvisionedConcurrency"
  min_capacity       = var.concurrencia_aprovisionada_min
  max_capacity       = var.concurrencia_aprovisionada_max
}

resource "aws_appautoscaling_policy" "api" {
  count              = length(aws_appautoscaling_target.api)
  name               = "${local.nombre}-api-uso-70"
  policy_type        = "TargetTrackingScaling"
  service_namespace  = aws_appautoscaling_target.api[0].service_namespace
  resource_id        = aws_appautoscaling_target.api[0].resource_id
  scalable_dimension = aws_appautoscaling_target.api[0].scalable_dimension

  target_tracking_scaling_policy_configuration {
    target_value       = 0.7
    scale_in_cooldown  = 300
    scale_out_cooldown = 30
    predefined_metric_specification {
      predefined_metric_type = "LambdaProvisionedConcurrencyUtilization"
    }
  }
}

# Campañas SOAT conocidas: sube el piso antes del pico (escalado programado)
resource "aws_appautoscaling_scheduled_action" "campania_soat" {
  count              = length(aws_appautoscaling_target.api)
  name               = "${local.nombre}-campania-soat"
  service_namespace  = aws_appautoscaling_target.api[0].service_namespace
  resource_id        = aws_appautoscaling_target.api[0].resource_id
  scalable_dimension = aws_appautoscaling_target.api[0].scalable_dimension
  schedule           = "cron(0 12 25 * ? *)" # día 25, 7 a. m. hora Colombia (UTC-5)
  timezone           = "UTC"

  scalable_target_action {
    min_capacity = var.concurrencia_aprovisionada_max
    max_capacity = var.concurrencia_aprovisionada_max
  }
}

# Al terminar la campaña (día 1) se devuelve el piso normal
resource "aws_appautoscaling_scheduled_action" "fin_campania_soat" {
  count              = length(aws_appautoscaling_target.api)
  name               = "${local.nombre}-fin-campania-soat"
  service_namespace  = aws_appautoscaling_target.api[0].service_namespace
  resource_id        = aws_appautoscaling_target.api[0].resource_id
  scalable_dimension = aws_appautoscaling_target.api[0].scalable_dimension
  schedule           = "cron(0 5 1 * ? *)"
  timezone           = "UTC"

  scalable_target_action {
    min_capacity = var.concurrencia_aprovisionada_min
    max_capacity = var.concurrencia_aprovisionada_max
  }

  depends_on = [aws_appautoscaling_scheduled_action.campania_soat]
}

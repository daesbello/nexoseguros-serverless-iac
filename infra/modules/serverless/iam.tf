# Archivo: modules/serverless/iam.tf
# Mínimo privilegio: un rol por función, acciones explícitas y recursos por
# ARN concreto (sin comodines), salvo donde AWS no admite restringir el recurso.

data "aws_iam_policy_document" "confianza_lambda" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

# --- Rol de la Lambda API ---------------------------------------------------
resource "aws_iam_role" "api" {
  name               = "${local.nombre}-rol-lambda-api"
  assume_role_policy = data.aws_iam_policy_document.confianza_lambda.json
  tags               = var.common_tags
}

data "aws_iam_policy_document" "api" {
  statement {
    sid       = "EscribirSusLogs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.api.arn}:*"]
  }
  statement {
    sid = "TablaCotizaciones" # sin Scan, sin DeleteItem
    actions = [
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "dynamodb:UpdateItem",
      "dynamodb:ConditionCheckItem",
    ]
    resources = [aws_dynamodb_table.cotizaciones.arn]
  }
  statement {
    sid       = "SoloEncolar" # la API no puede leer ni borrar mensajes
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.cotizaciones.arn]
  }
  statement {
    sid       = "LlaveSoloViaDynamoDB"
    actions   = ["kms:Decrypt", "kms:GenerateDataKey"]
    resources = [var.kms_key_arn]
    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["dynamodb.${var.region}.amazonaws.com", "lambda.${var.region}.amazonaws.com"]
    }
  }
  statement {
    sid       = "TrazasXRay" # X-Ray no admite restricción por recurso
    actions   = ["xray:PutTraceSegments", "xray:PutTelemetryRecords"]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "api" {
  name   = "minimo-privilegio"
  role   = aws_iam_role.api.id
  policy = data.aws_iam_policy_document.api.json
}

# --- Rol de la Lambda procesador --------------------------------------------
resource "aws_iam_role" "procesador" {
  name               = "${local.nombre}-rol-lambda-procesador"
  assume_role_policy = data.aws_iam_policy_document.confianza_lambda.json
  tags               = var.common_tags
}

data "aws_iam_policy_document" "procesador" {
  statement {
    sid       = "EscribirSusLogs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.procesador.arn}:*"]
  }
  statement {
    sid = "ConsumirCola" # permisos que exige el event source mapping
    actions = [
      "sqs:ReceiveMessage",
      "sqs:DeleteMessage",
      "sqs:ChangeMessageVisibility",
      "sqs:GetQueueAttributes",
    ]
    resources = [aws_sqs_queue.cotizaciones.arn]
  }
  statement {
    sid       = "ActualizarEstado" # no puede crear solicitudes nuevas
    actions   = ["dynamodb:GetItem", "dynamodb:UpdateItem"]
    resources = [aws_dynamodb_table.cotizaciones.arn]
  }
  statement {
    sid       = "LeerSoloSecretoAseguradoras"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [aws_secretsmanager_secret.aseguradoras.arn]
  }
  statement {
    sid       = "LlaveViaDynamoYSecrets"
    actions   = ["kms:Decrypt", "kms:GenerateDataKey"]
    resources = [var.kms_key_arn]
    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values = [
        "dynamodb.${var.region}.amazonaws.com",
        "secretsmanager.${var.region}.amazonaws.com",
        "lambda.${var.region}.amazonaws.com", # descifrar sus variables de entorno
      ]
    }
  }
  statement {
    sid       = "PublicarEnSuBus"
    actions   = ["events:PutEvents"]
    resources = [aws_cloudwatch_event_bus.cotizaciones.arn]
  }
  statement {
    # Requerido para crear las ENI de Lambda en la VPC; AWS no permite
    # restringir estas acciones a un ARN concreto.
    sid = "InterfacesDeRedVPC"
    actions = [
      "ec2:CreateNetworkInterface",
      "ec2:DescribeNetworkInterfaces",
      "ec2:DeleteNetworkInterface",
      "ec2:AssignPrivateIpAddresses",
      "ec2:UnassignPrivateIpAddresses",
    ]
    resources = ["*"]
  }
  statement {
    sid       = "TrazasXRay"
    actions   = ["xray:PutTraceSegments", "xray:PutTelemetryRecords"]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "procesador" {
  name   = "minimo-privilegio"
  role   = aws_iam_role.procesador.id
  policy = data.aws_iam_policy_document.procesador.json
}

# --- Integración con la Entrega 1: el ECS Task Role existente solo recibe
# permiso para consumir la cola de sincronización (no toca DynamoDB ni el bus).
data "aws_iam_policy_document" "ecs_sincronizacion" {
  statement {
    sid = "ConsumirSincronizacionCore"
    actions = [
      "sqs:ReceiveMessage",
      "sqs:DeleteMessage",
      "sqs:ChangeMessageVisibility",
      "sqs:GetQueueAttributes",
    ]
    resources = [aws_sqs_queue.sincronizacion_core.arn]
  }
}

resource "aws_iam_role_policy" "ecs_sincronizacion" {
  count  = var.ecs_task_role_name == "" ? 0 : 1
  name   = "consumir-sincronizacion-core"
  role   = var.ecs_task_role_name
  policy = data.aws_iam_policy_document.ecs_sincronizacion.json
}

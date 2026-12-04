# Archivo: modules/serverless/tests/serverless.tftest.hcl
# Pruebas de infraestructura con el framework nativo "terraform test".
# mock_provider simula el proveedor AWS: no hay llamadas a AWS ni credenciales,
# pero Terraform evalúa toda la configuración real del módulo (apply simulado).

mock_provider "aws" {
  # Los documentos de política son data sources: el mock devuelve una política
  # JSON válida. El contenido real de las políticas se verifica sobre el plan
  # (infra/tests/politicas.test.mjs).
  mock_data "aws_iam_policy_document" {
    defaults = {
      json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}"
    }
  }
  # Identificadores con formato válido (el proveedor valida que sean ARN)
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::111111111111:role/rol-prueba" }
  }
  mock_resource "aws_sqs_queue" {
    defaults = { arn = "arn:aws:sqs:us-east-1:111111111111:cola-prueba" }
  }
  mock_resource "aws_cloudwatch_event_bus" {
    defaults = { arn = "arn:aws:events:us-east-1:111111111111:event-bus/bus-prueba" }
  }
  mock_resource "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:us-east-1:111111111111:alarmas-prueba" }
  }
  mock_resource "aws_cognito_user_pool" {
    defaults = {
      id       = "us-east-1_Prueba123"
      endpoint = "cognito-idp.us-east-1.amazonaws.com/us-east-1_Prueba123"
    }
  }
  mock_resource "aws_cloudwatch_log_group" {
    defaults = { arn = "arn:aws:logs:us-east-1:111111111111:log-group:prueba" }
  }
  mock_resource "aws_lambda_function" {
    defaults = {
      arn        = "arn:aws:lambda:us-east-1:111111111111:function:prueba"
      invoke_arn = "arn:aws:apigateway:us-east-1:lambda:path/2015-03-31/functions/arn:aws:lambda:us-east-1:111111111111:function:prueba/invocations"
    }
  }
  mock_resource "aws_lambda_alias" {
    defaults = {
      arn        = "arn:aws:lambda:us-east-1:111111111111:function:prueba:live"
      invoke_arn = "arn:aws:apigateway:us-east-1:lambda:path/2015-03-31/functions/arn:aws:lambda:us-east-1:111111111111:function:prueba:live/invocations"
    }
  }
  mock_resource "aws_apigatewayv2_api" {
    defaults = { execution_arn = "arn:aws:execute-api:us-east-1:111111111111:abc123" }
  }
}

variables {
  project_name           = "nexoseguros"
  environment            = "dev"
  region                 = "us-east-1"
  kms_key_arn            = "arn:aws:kms:us-east-1:111111111111:key/prueba"
  vpc_id                 = "vpc-prueba"
  private_app_subnet_ids = ["subnet-app-a", "subnet-app-b"]
  ruta_codigo            = "../../../app/src"
  origen_portal          = "https://dev.portal.nexoseguros.co"
  callback_urls          = ["https://dev.portal.nexoseguros.co/auth/callback"]
}

run "cola_con_dlq_y_visibility_timeout_correcto" {
  command = apply
  assert {
    condition     = aws_sqs_queue.cotizaciones.visibility_timeout_seconds == 6 * aws_lambda_function.procesador.timeout
    error_message = "El visibility timeout debe ser 6 veces el timeout del procesador."
  }
  assert {
    condition     = jsondecode(aws_sqs_queue.cotizaciones.redrive_policy).maxReceiveCount == 3
    error_message = "La cola debe mover el mensaje a la DLQ en la 3.a recepción."
  }
  assert {
    condition     = jsondecode(aws_sqs_queue.cotizaciones.redrive_policy).deadLetterTargetArn == aws_sqs_queue.cotizaciones_dlq.arn
    error_message = "La redrive policy debe apuntar a la DLQ del módulo."
  }
  assert {
    condition     = aws_sqs_queue.cotizaciones_dlq.message_retention_seconds == 1209600
    error_message = "La DLQ debe retener mensajes 14 días."
  }
  assert {
    condition     = aws_sqs_queue.cotizaciones.sqs_managed_sse_enabled && aws_sqs_queue.cotizaciones_dlq.sqs_managed_sse_enabled
    error_message = "Las colas deben estar cifradas."
  }
}

run "disparador_sqs_con_respuesta_parcial_y_tope" {
  command = apply
  assert {
    condition     = contains(aws_lambda_event_source_mapping.procesador.function_response_types, "ReportBatchItemFailures")
    error_message = "El ESM debe usar ReportBatchItemFailures."
  }
  assert {
    condition     = aws_lambda_event_source_mapping.procesador.batch_size == 5
    error_message = "El lote debe ser de 5 mensajes."
  }
  assert {
    condition     = aws_lambda_event_source_mapping.procesador.scaling_config[0].maximum_concurrency == 15
    error_message = "La concurrencia máxima por defecto debe ser 15."
  }
}

run "procesador_dentro_de_la_vpc_de_la_entrega_1" {
  command = apply
  assert {
    condition     = toset(aws_lambda_function.procesador.vpc_config[0].subnet_ids) == toset(["subnet-app-a", "subnet-app-b"])
    error_message = "El procesador debe usar las subredes privadas de aplicación."
  }
  assert {
    condition     = length(aws_security_group.procesador[0].ingress) == 0
    error_message = "El SG del procesador no debe tener reglas de ingreso."
  }
  assert {
    condition     = alltrue([for e in aws_security_group.procesador[0].egress : e.from_port == 443 && e.to_port == 443])
    error_message = "El SG del procesador solo debe permitir egreso 443."
  }
}

run "lambdas_arm64_con_trazas_y_sin_secretos_en_variables" {
  command = apply
  assert {
    condition     = alltrue([for f in [aws_lambda_function.api, aws_lambda_function.procesador] : f.architectures[0] == "arm64" && f.runtime == "nodejs22.x"])
    error_message = "Las funciones deben usar nodejs22.x en arm64."
  }
  assert {
    condition     = aws_lambda_function.api.tracing_config[0].mode == "Active" && aws_lambda_function.procesador.tracing_config[0].mode == "Active"
    error_message = "X-Ray debe estar activo."
  }
  assert {
    condition     = aws_lambda_function.api.reserved_concurrent_executions == 50
    error_message = "La Lambda API debe tener concurrencia reservada."
  }
  assert {
    condition     = alltrue([for k in keys(aws_lambda_function.procesador.environment[0].variables) : !can(regex("(?i)(key|password|token)", k))])
    error_message = "No debe haber secretos en variables de entorno (solo el ARN)."
  }
}

run "api_protegida_con_jwt_scopes_y_throttling" {
  command = apply
  assert {
    condition     = aws_apigatewayv2_route.crear[0].authorization_type == "JWT" && aws_apigatewayv2_route.consultar[0].authorization_type == "JWT"
    error_message = "Todas las rutas deben exigir JWT."
  }
  assert {
    condition     = contains(aws_apigatewayv2_route.crear[0].authorization_scopes, "https://api.nexoseguros.co/cotizaciones.escribir")
    error_message = "POST debe exigir el scope de escritura."
  }
  assert {
    condition     = aws_apigatewayv2_stage.principal[0].default_route_settings[0].throttling_rate_limit == 50 && aws_apigatewayv2_stage.principal[0].default_route_settings[0].throttling_burst_limit == 100
    error_message = "El stage debe limitar a 50 rps con ráfaga 100."
  }
  assert {
    condition     = one([for r in aws_apigatewayv2_stage.principal[0].route_settings : r.throttling_rate_limit if r.route_key == "POST /v2/cotizaciones"]) == 20
    error_message = "POST debe tener un límite más estricto (20 rps)."
  }
  assert {
    condition     = aws_apigatewayv2_api.cotizaciones[0].cors_configuration[0].allow_origins == toset(["https://dev.portal.nexoseguros.co"])
    error_message = "CORS solo debe permitir el portal."
  }
}

run "datos_cifrados_y_recuperables" {
  command = apply
  assert {
    condition     = aws_dynamodb_table.cotizaciones.server_side_encryption[0].kms_key_arn == var.kms_key_arn
    error_message = "DynamoDB debe usar la llave KMS de la Entrega 1."
  }
  assert {
    condition     = aws_dynamodb_table.cotizaciones.point_in_time_recovery[0].enabled
    error_message = "DynamoDB debe tener PITR."
  }
  assert {
    condition     = aws_dynamodb_table.cotizaciones.ttl[0].attribute_name == "expira_en"
    error_message = "Las claves de idempotencia deben expirar por TTL."
  }
  assert {
    condition     = aws_dynamodb_table.cotizaciones.deletion_protection_enabled == false
    error_message = "En dev la tabla no lleva protección de borrado."
  }
}

run "produccion_activa_protecciones" {
  command = apply
  variables {
    environment = "prod"
  }
  assert {
    condition     = aws_dynamodb_table.cotizaciones.deletion_protection_enabled
    error_message = "En prod la tabla debe estar protegida contra borrado."
  }
  assert {
    condition     = aws_cognito_user_pool.usuarios[0].deletion_protection == "ACTIVE"
    error_message = "En prod el User Pool debe estar protegido."
  }
}

run "observabilidad_minima" {
  command = apply
  assert {
    condition     = length(aws_cloudwatch_metric_alarm.serverless) == 6
    error_message = "Deben existir las 6 alarmas base (más la de latencia p95)."
  }
  assert {
    condition     = aws_cloudwatch_metric_alarm.serverless["dlq-con-mensajes"].threshold == 0
    error_message = "Cualquier mensaje en la DLQ debe alarmar."
  }
  assert {
    condition     = aws_cloudwatch_metric_alarm.api_latencia_p95[0].extended_statistic == "p95"
    error_message = "La alarma de latencia debe usar p95."
  }
  assert {
    condition     = length(aws_sns_topic_subscription.correo) == 0
    error_message = "Sin correo configurado no se crea suscripción."
  }
}

run "integracion_con_rol_ecs_existente" {
  command = apply
  variables {
    ecs_task_role_name = "nexoseguros-dev-ecs-task-role"
  }
  assert {
    condition     = aws_iam_role_policy.ecs_sincronizacion[0].role == "nexoseguros-dev-ecs-task-role"
    error_message = "La política debe adjuntarse al ECS Task Role de la Entrega 1."
  }
}

run "rechaza_ambiente_invalido" {
  command = plan
  variables {
    environment = "qa"
  }
  expect_failures = [var.environment]
}

run "rechaza_concurrencia_invalida" {
  command = plan
  variables {
    procesador_concurrencia_maxima = 1
  }
  expect_failures = [var.procesador_concurrencia_maxima]
}

run "modo_emulador_localstack" {
  command = apply
  variables {
    emulador_local         = true
    vpc_id                 = ""
    private_app_subnet_ids = []
    timeout_procesador     = 5
  }
  assert {
    condition     = length(aws_apigatewayv2_api.cotizaciones) == 0 && length(aws_cognito_user_pool.usuarios) == 0
    error_message = "En el emulador no se crean API Gateway v2 ni Cognito (no los soporta LocalStack gratuito)."
  }
  assert {
    condition     = length(aws_lambda_function.procesador.vpc_config) == 0
    error_message = "En el emulador el procesador corre fuera de VPC."
  }
  assert {
    condition     = aws_sqs_queue.cotizaciones.visibility_timeout_seconds == 30
    error_message = "La regla 6 x timeout debe mantenerse también en el emulador."
  }
  assert {
    condition     = !contains(keys(aws_cloudwatch_metric_alarm.serverless), "api-errores-5xx")
    error_message = "Sin API pública no debe existir la alarma de 5xx."
  }
}

run "canary_con_codedeploy_y_rollback_automatico" {
  command = apply
  assert {
    condition     = aws_lambda_function.api.publish && aws_lambda_function.procesador.publish
    error_message = "Las Lambdas deben publicar versiones inmutables."
  }
  assert {
    condition     = aws_lambda_alias.api_live.name == "live" && aws_lambda_alias.procesador_live.name == "live"
    error_message = "Debe existir el alias live en ambas funciones."
  }
  assert {
    condition     = alltrue([for g in aws_codedeploy_deployment_group.lambdas : g.deployment_config_name == "CodeDeployDefault.LambdaCanary10Percent5Minutes"])
    error_message = "El despliegue debe ser canary 10 % durante 5 minutos."
  }
  assert {
    condition     = alltrue([for g in aws_codedeploy_deployment_group.lambdas : g.auto_rollback_configuration[0].enabled && contains(g.auto_rollback_configuration[0].events, "DEPLOYMENT_STOP_ON_ALARM")])
    error_message = "El rollback automático por alarma debe estar activo."
  }
  assert {
    condition     = length(aws_codedeploy_deployment_group.lambdas["api"].alarm_configuration[0].alarms) == 2
    error_message = "El canary de la API debe vigilar errores y p99."
  }
}

run "rechaza_fallos_inyectados_en_prod" {
  command = plan
  variables {
    environment              = "prod"
    api_tasa_fallo_inyectada = 0.3
  }
  expect_failures = [var.api_tasa_fallo_inyectada]
}

run "replica_multirregion_en_dr" {
  command = apply
  variables {
    region_dr      = "us-west-2"
    kms_key_arn_dr = "arn:aws:kms:us-west-2:111111111111:key/dr"
  }
  assert {
    condition     = one(aws_dynamodb_table.cotizaciones.replica).region_name == "us-west-2"
    error_message = "Con region_dr la tabla debe tener réplica en esa región."
  }
  assert {
    condition     = aws_dynamodb_table.cotizaciones.stream_enabled
    error_message = "Global Tables requiere stream habilitado."
  }
}

run "concurrencia_aprovisionada_autoescalable" {
  command = apply
  variables {
    concurrencia_aprovisionada_min = 2
    concurrencia_aprovisionada_max = 20
  }
  assert {
    condition     = aws_appautoscaling_target.api[0].min_capacity == 2 && aws_appautoscaling_target.api[0].max_capacity == 20
    error_message = "La concurrencia aprovisionada debe escalar entre 2 y 20."
  }
  assert {
    condition     = aws_appautoscaling_policy.api[0].target_tracking_scaling_policy_configuration[0].target_value == 0.7
    error_message = "El objetivo de uso debe ser 70 %."
  }
}

# Archivo: modules/serverless/outputs.tf
output "api_endpoint" {
  description = "Origen que se agrega a CloudFront para el comportamiento /api/v2/*"
  value       = one(aws_apigatewayv2_api.cotizaciones[*].api_endpoint)
}

output "cola_cotizaciones_url" {
  value = aws_sqs_queue.cotizaciones.url
}

output "dlq_cotizaciones_url" {
  value = aws_sqs_queue.cotizaciones_dlq.url
}

output "cola_sincronizacion_core_url" {
  description = "Cola que consume el backend ECS de la Entrega 1"
  value       = aws_sqs_queue.sincronizacion_core.url
}

output "tabla_cotizaciones" {
  value = aws_dynamodb_table.cotizaciones.name
}

output "bus_eventos" {
  value = aws_cloudwatch_event_bus.cotizaciones.name
}

output "secreto_aseguradoras_arn" {
  value = aws_secretsmanager_secret.aseguradoras.arn
}

output "cognito_user_pool_id" {
  value = one(aws_cognito_user_pool.usuarios[*].id)
}

output "cognito_spa_client_id" {
  value = one(aws_cognito_user_pool_client.spa[*].id)
}

output "lambda_api_nombre" {
  value = aws_lambda_function.api.function_name
}

output "lambda_procesador_nombre" {
  value = aws_lambda_function.procesador.function_name
}

output "alias_api" {
  value = aws_lambda_alias.api_live.name
}

output "alias_procesador" {
  value = aws_lambda_alias.procesador_live.name
}

output "codedeploy_app" {
  value = one(aws_codedeploy_app.lambdas[*].name)
}

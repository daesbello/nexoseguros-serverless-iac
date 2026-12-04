# Archivo: environments/localstack/outputs.tf
output "lambda_api" {
  value = module.serverless.lambda_api_nombre
}

output "lambda_procesador" {
  value = module.serverless.lambda_procesador_nombre
}

output "tabla" {
  value = module.serverless.tabla_cotizaciones
}

output "cola_cotizaciones_url" {
  value = module.serverless.cola_cotizaciones_url
}

output "dlq_url" {
  value = module.serverless.dlq_cotizaciones_url
}

output "cola_sincronizacion_core_url" {
  value = module.serverless.cola_sincronizacion_core_url
}

output "alias" {
  value = module.serverless.alias_api
}

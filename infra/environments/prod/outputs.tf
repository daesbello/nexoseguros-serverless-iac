# Archivo: environments/prod/outputs.tf
output "api_endpoint" {
  value = module.serverless.api_endpoint
}

output "nat_public_ips" {
  value = module.network.nat_public_ips
}

output "cola_sincronizacion_core_url" {
  value = module.serverless.cola_sincronizacion_core_url
}

output "cognito_spa_client_id" {
  value = module.serverless.cognito_spa_client_id
}

output "alb_dns" {
  value = module.compute.alb_dns
}

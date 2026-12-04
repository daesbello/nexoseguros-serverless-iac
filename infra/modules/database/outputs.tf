# Archivo: modules/database/outputs.tf
output "db_instance_arn" {
  value = aws_db_instance.main.arn
}

output "endpoint" {
  value = aws_db_instance.main.address
}

output "secreto_arn" {
  description = "Secreto administrado por RDS (rotación automática)"
  value       = aws_db_instance.main.master_user_secret[0].secret_arn
}

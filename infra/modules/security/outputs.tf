# Archivo: modules/security/outputs.tf
output "kms_data_key_arn" {
  value = aws_kms_key.datos.arn
}

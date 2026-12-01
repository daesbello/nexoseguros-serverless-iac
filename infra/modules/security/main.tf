# Archivo: modules/security/main.tf
# Llave KMS administrada por el cliente para datos de negocio (RNF-03).
# En la Entrega 2 cifra la tabla DynamoDB y el secreto de aseguradoras.
resource "aws_kms_key" "datos" {
  description             = "${var.project_name}-${var.environment} datos de negocio"
  deletion_window_in_days = 30
  enable_key_rotation     = true # rotación anual automática
  tags                    = var.common_tags
}

resource "aws_kms_alias" "datos" {
  name          = "alias/${var.project_name}-${var.environment}-datos"
  target_key_id = aws_kms_key.datos.key_id
}

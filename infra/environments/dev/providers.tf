# Archivo: environments/dev/providers.tf
# Sin llaves en el código: en CI las credenciales llegan por OIDC (Entrega 1)
# y en local por un perfil de AWS IAM Identity Center.
provider "aws" {
  region = var.region

  default_tags {
    tags = local.common_tags
  }
}

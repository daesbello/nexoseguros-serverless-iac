# Archivo: environments/dev/versions.tf
# Mismo esquema de la Entrega 1: estado remoto en S3 cifrado y con bloqueo nativo.
terraform {
  required_version = ">= 1.10.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.80"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.7"
    }
  }

  backend "s3" {
    bucket       = "nexoseguros-terraform-state-dev"
    key          = "core-infra/dev/terraform.tfstate"
    region       = "us-east-1"
    encrypt      = true
    use_lockfile = true
  }
}

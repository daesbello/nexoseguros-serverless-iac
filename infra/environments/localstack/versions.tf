# Archivo: environments/localstack/versions.tf
# Ambiente de integración local: el MISMO módulo serverless desplegado en
# LocalStack. Estado local (no hay bucket S3 real).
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
}

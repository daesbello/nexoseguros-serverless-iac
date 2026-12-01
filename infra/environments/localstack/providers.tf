# Archivo: environments/localstack/providers.tf
# "test"/"test" son las credenciales ficticias estándar de LocalStack: no son
# llaves de AWS y no funcionan fuera del emulador.
provider "aws" {
  region                      = "us-east-1"
  access_key                  = "test"
  secret_key                  = "test"
  skip_credentials_validation = true
  skip_metadata_api_check     = true

  endpoints {
    lambda         = "http://localhost:4566"
    sqs            = "http://localhost:4566"
    dynamodb       = "http://localhost:4566"
    events         = "http://localhost:4566"
    secretsmanager = "http://localhost:4566"
    kms            = "http://localhost:4566"
    iam            = "http://localhost:4566"
    sts            = "http://localhost:4566"
    logs           = "http://localhost:4566"
    cloudwatch     = "http://localhost:4566"
    sns            = "http://localhost:4566"
  }

  default_tags {
    tags = {
      Proyecto      = "NexoSeguros"
      Ambiente      = "localstack"
      GestionadoPor = "Terraform"
    }
  }
}

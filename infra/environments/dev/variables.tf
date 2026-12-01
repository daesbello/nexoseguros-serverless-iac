# Archivo: environments/dev/variables.tf
variable "environment" {
  description = "Identificador del entorno de despliegue (dev o prod)"
  type        = string
  validation {
    condition     = contains(["dev", "prod"], var.environment)
    error_message = "El ambiente debe ser estrictamente 'dev' o 'prod'."
  }
}

variable "region" {
  type    = string
  default = "us-east-1"
}

variable "vpc_cidr" {
  type    = string
  default = "10.0.0.0/16"
}

variable "availability_zones" {
  type    = list(string)
  default = ["us-east-1a", "us-east-1b"]
}

variable "origen_portal" {
  type = string
}

variable "callback_urls" {
  type = list(string)
}

variable "correo_alertas" {
  type    = string
  default = ""
}

variable "ecs_task_role_name" {
  type    = string
  default = ""
}

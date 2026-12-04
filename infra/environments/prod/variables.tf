# Archivo: environments/prod/variables.tf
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


variable "imagen_backend" {
  description = "Imagen del backend en ECR fijada por digest (la define el pipeline)"
  type        = string
  default     = "public.ecr.aws/docker/library/nginx@sha256:0000000000000000000000000000000000000000000000000000000000000000"
}

variable "version_artefacto" {
  description = "Commit SHA del build (lo pasa el pipeline)"
  type        = string
  default     = "local"
}

variable "region_dr" {
  description = "Región de recuperación ante desastres"
  type        = string
  default     = "us-west-2"
}

variable "certificado_arn" {
  description = "Certificado ACM del ALB (lo crea el módulo edge de la Entrega 1)"
  type        = string
  default     = ""
}

variable "ruta_artefacto" {
  description = "Ruta del zip reproducible que construye el pipeline (vacío = empaquetar app/src)"
  type        = string
  default     = ""
}

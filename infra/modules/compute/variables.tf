# Archivo: modules/compute/variables.tf
variable "project_name" {
  type = string
}

variable "environment" {
  type = string
}

variable "region" {
  type = string
}

variable "common_tags" {
  type    = map(string)
  default = {}
}

variable "vpc_id" {
  type = string
}

variable "public_subnet_ids" {
  description = "Subredes públicas (ALB) en dos AZ"
  type        = list(string)
}

variable "private_app_subnet_ids" {
  description = "Subredes privadas de aplicación (tareas Fargate) en dos AZ"
  type        = list(string)
}

variable "imagen" {
  description = "Imagen del backend en ECR, fijada por digest (sha256) por el pipeline"
  type        = string
}

variable "cpu" {
  type    = number
  default = 512
}

variable "memoria" {
  type    = number
  default = 1024
}

variable "tareas_min" {
  description = "Mínimo de tareas (2 en prod: una por zona de disponibilidad)"
  type        = number
  default     = 1
}

variable "tareas_max" {
  type    = number
  default = 4
}

variable "certificado_arn" {
  description = "Certificado ACM para HTTPS en el ALB (vacío en dev: solo HTTP interno)"
  type        = string
  default     = ""
}

variable "prefijo_cloudfront_id" {
  description = "Prefix list administrada de CloudFront (origin-facing): el ALB solo acepta tráfico de CloudFront"
  type        = string
  default     = "pl-3b927c52" # com.amazonaws.global.cloudfront.origin-facing en us-east-1
}

variable "secreto_db_arn" {
  description = "ARN del secreto de RDS (administrado por RDS en Secrets Manager)"
  type        = string
}

variable "kms_key_arn" {
  type = string
}

variable "retencion_logs_dias" {
  type    = number
  default = 30
}

# Archivo: modules/database/variables.tf
variable "project_name" {
  type = string
}

variable "environment" {
  type = string
}

variable "common_tags" {
  type    = map(string)
  default = {}
}

variable "vpc_id" {
  type = string
}

variable "db_subnet_ids" {
  description = "Subredes privadas de datos (10.0.21.0/24 y 10.0.22.0/24)"
  type        = list(string)
}

variable "sg_origen_id" {
  description = "Grupo de seguridad de las tareas ECS: único origen permitido"
  type        = string
}

variable "kms_key_arn" {
  type = string
}

variable "multi_az" {
  description = "Réplica síncrona en una segunda AZ con failover automático"
  type        = bool
  default     = true
}

variable "instance_class" {
  type    = string
  default = "db.t4g.micro"
}

variable "retencion_respaldos_dias" {
  type    = number
  default = 7
}

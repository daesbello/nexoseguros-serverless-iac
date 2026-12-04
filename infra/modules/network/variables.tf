# Archivo: modules/network/variables.tf (base de la Entrega 1)
variable "project_name" {
  description = "Prefijo de nombres de recursos"
  type        = string
}

variable "environment" {
  description = "Ambiente (dev o prod)"
  type        = string
}

variable "region" {
  description = "Región AWS (para nombres de servicio de los VPC endpoints)"
  type        = string
}

variable "vpc_cidr" {
  description = "Bloque CIDR principal de la VPC"
  type        = string
  default     = "10.0.0.0/16"
}

variable "availability_zones" {
  description = "Zonas de disponibilidad (AZ-a y AZ-b)"
  type        = list(string)
}

variable "nat_por_zona" {
  description = "true = un NAT Gateway por AZ (prod); false = uno solo compartido (dev)"
  type        = bool
  default     = false
}

variable "common_tags" {
  description = "Etiquetas de gobierno comunes"
  type        = map(string)
  default     = {}
}

variable "retencion_flow_logs_dias" {
  type    = number
  default = 90
}

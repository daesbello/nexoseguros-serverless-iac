# Archivo: environments/localstack/variables.tf
# Las fija el pipeline en cada despliegue a staging (LocalStack).
variable "version_artefacto" {
  description = "Commit SHA del build: si cambia, se publica una versión nueva de las Lambdas"
  type        = string
  default     = "local"
}

variable "api_tasa_fallo_inyectada" {
  description = "Solo para la prueba de rollback del canary"
  type        = number
  default     = 0
}

variable "ruta_artefacto" {
  description = "Ruta del zip reproducible que construye el pipeline (vacío = empaquetar app/src)"
  type        = string
  default     = ""
}

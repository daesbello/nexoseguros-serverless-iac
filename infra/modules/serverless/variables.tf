# Archivo: modules/serverless/variables.tf
# Entradas del módulo serverless. Las que vienen de la Entrega 1 (VPC,
# subredes privadas, llave KMS) se reciben como salidas de los módulos
# network y security: así se integra con la infraestructura existente.

variable "project_name" {
  type = string
}

variable "environment" {
  type = string
  validation {
    condition     = contains(["dev", "prod"], var.environment)
    error_message = "El ambiente debe ser estrictamente 'dev' o 'prod'."
  }
}

variable "region" {
  type = string
}

variable "common_tags" {
  type    = map(string)
  default = {}
}

variable "kms_key_arn" {
  description = "Llave KMS de datos (módulo security, Entrega 1)"
  type        = string
}

variable "vpc_id" {
  description = "VPC 10.0.0.0/16 de la Entrega 1 (vacío en el emulador)"
  type        = string
  default     = ""
}

variable "private_app_subnet_ids" {
  description = "Subredes privadas de aplicación (10.0.11.0/24 y 10.0.12.0/24); vacío = fuera de VPC"
  type        = list(string)
  default     = []
}

variable "ruta_codigo" {
  description = "Carpeta con el código fuente de las funciones (app/src)"
  type        = string
}

variable "origen_portal" {
  description = "Origen permitido por CORS (dominio del portal en CloudFront)"
  type        = string
}

variable "callback_urls" {
  description = "URL de retorno OAuth del portal (Cognito Hosted UI)"
  type        = list(string)
}

variable "api_concurrencia_reservada" {
  description = "Concurrencia reservada de la Lambda API: tope de costo y de abuso"
  type        = number
  default     = 50
}

variable "procesador_concurrencia_maxima" {
  description = "Máximo de ejecuciones simultáneas que SQS puede disparar"
  type        = number
  default     = 15
  validation {
    condition     = var.procesador_concurrencia_maxima >= 2 && var.procesador_concurrencia_maxima <= 1000
    error_message = "maximum_concurrency de SQS debe estar entre 2 y 1000."
  }
}

variable "api_tasa_por_segundo" {
  description = "Throttling por defecto del stage (peticiones/s en estado estable)"
  type        = number
  default     = 50
}

variable "api_rafaga" {
  description = "Throttling por defecto del stage (ráfaga máxima)"
  type        = number
  default     = 100
}

variable "retencion_logs_dias" {
  type    = number
  default = 30
}

variable "correo_alertas" {
  description = "Correo del equipo DevOps para alarmas (vacío = sin suscripción)"
  type        = string
  default     = ""
}

variable "ecs_task_role_name" {
  description = "Nombre del ECS Task Role de la Entrega 1 que consumirá la cola de sincronización"
  type        = string
  default     = ""
}

variable "emulador_local" {
  description = "true = despliegue en LocalStack (sin Cognito, API Gateway v2, archivo de eventos ni VPC, que el emulador gratuito no soporta)"
  type        = bool
  default     = false
}

variable "timeout_procesador" {
  description = "Timeout del procesador en segundos (el visibility timeout de la cola es 6 veces este valor)"
  type        = number
  default     = 20
}

variable "version_artefacto" {
  description = "Identificador del build (commit SHA). Cambiarlo publica una versión nueva de las Lambdas"
  type        = string
  default     = "local"
}

variable "api_tasa_fallo_inyectada" {
  description = "Fracción de peticiones que fallan a propósito (solo pruebas de canary/rollback)"
  type        = number
  default     = 0
  validation {
    condition     = var.api_tasa_fallo_inyectada >= 0 && var.api_tasa_fallo_inyectada <= 1
    error_message = "La tasa de fallo inyectada debe estar entre 0 y 1."
  }
  validation {
    condition     = var.environment != "prod" || var.api_tasa_fallo_inyectada == 0
    error_message = "En producción no se permite inyectar fallos."
  }
}

variable "configuracion_canary" {
  description = "Configuración de CodeDeploy para Lambda (canary o lineal)"
  type        = string
  default     = "CodeDeployDefault.LambdaCanary10Percent5Minutes"
  validation {
    condition     = can(regex("^CodeDeployDefault[.]Lambda(Canary|Linear|AllAtOnce)", var.configuracion_canary))
    error_message = "Debe ser una configuración CodeDeployDefault.Lambda*."
  }
}

variable "concurrencia_aprovisionada_min" {
  description = "Piso de concurrencia aprovisionada de la API (0 = sin concurrencia aprovisionada)"
  type        = number
  default     = 0
}

variable "concurrencia_aprovisionada_max" {
  description = "Techo de concurrencia aprovisionada de la API (0 = desactivada)"
  type        = number
  default     = 0
}

variable "region_dr" {
  description = "Región de recuperación ante desastres para la réplica de DynamoDB (vacío = sin réplica)"
  type        = string
  default     = ""
}

variable "kms_key_arn_dr" {
  description = "Llave KMS en la región DR para cifrar la réplica"
  type        = string
  default     = null
}

variable "slo_disponibilidad" {
  description = "SLO de disponibilidad de la API (fracción). Define el presupuesto de error de las alarmas burn-rate"
  type        = number
  default     = 0.999
}

variable "ruta_artefacto" {
  description = "Zip reproducible construido por el pipeline (vacío = empaquetar app/src localmente)"
  type        = string
  default     = ""
}

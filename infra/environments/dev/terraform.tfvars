# Archivo: environments/dev/terraform.tfvars (sin secretos: solo parámetros)
environment        = "dev"
region             = "us-east-1"
origen_portal      = "https://dev.portal.nexoseguros.co"
callback_urls      = ["https://dev.portal.nexoseguros.co/auth/callback"]
ecs_task_role_name = "nexoseguros-dev-ecs-task-role" # rol creado por el módulo compute (Entrega 1)

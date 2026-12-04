# Archivo: modules/compute/main.tf
# Backend de la Entrega 1 (API v1, catálogo, bandeja del asesor y consumidor de
# la cola de sincronización) en ECS Fargate detrás de un ALB.
# Entrega 3: estrategia ROLLING UPDATE con circuit breaker + autoescalado.

locals {
  nombre     = "${var.project_name}-${var.environment}"
  contenedor = "backend"
  puerto     = 8080
}

# --- Grupos de seguridad encadenados (sg-alb -> sg-ecs) ----------------------
resource "aws_security_group" "alb" {
  name        = "${local.nombre}-sg-alb"
  description = "ALB: solo recibe HTTPS desde los nodos de CloudFront"
  vpc_id      = var.vpc_id

  ingress {
    description     = "HTTPS desde CloudFront (prefix list administrada)"
    from_port       = 443
    to_port         = 443
    protocol        = "tcp"
    prefix_list_ids = [var.prefijo_cloudfront_id]
  }
  ingress {
    description     = "HTTP desde CloudFront (redirigido a HTTPS o solo dev)"
    from_port       = 80
    to_port         = 80
    protocol        = "tcp"
    prefix_list_ids = [var.prefijo_cloudfront_id]
  }
  egress {
    description = "Hacia las tareas ECS dentro de la VPC"
    from_port   = local.puerto
    to_port     = local.puerto
    protocol    = "tcp"
    cidr_blocks = ["10.0.0.0/16"]
  }
  tags = merge(var.common_tags, { Name = "sg-alb" })
}

resource "aws_security_group" "ecs" {
  name        = "${local.nombre}-sg-ecs"
  description = "Tareas ECS: solo aceptan trafico del ALB"
  vpc_id      = var.vpc_id

  ingress {
    description     = "Puerto de la aplicacion desde el ALB"
    from_port       = local.puerto
    to_port         = local.puerto
    protocol        = "tcp"
    security_groups = [aws_security_group.alb.id]
  }
  egress {
    description = "HTTPS a servicios AWS, ECR y aseguradoras (via NAT)"
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
  egress {
    description = "PostgreSQL hacia las subredes de datos"
    from_port   = 5432
    to_port     = 5432
    protocol    = "tcp"
    cidr_blocks = ["10.0.21.0/24", "10.0.22.0/24"]
  }
  tags = merge(var.common_tags, { Name = "sg-ecs" })
}

# --- Balanceador multi-AZ ---------------------------------------------------
resource "aws_lb" "api" {
  name                       = "${local.nombre}-alb"
  load_balancer_type         = "application"
  subnets                    = var.public_subnet_ids
  security_groups            = [aws_security_group.alb.id]
  drop_invalid_header_fields = true
  enable_deletion_protection = var.environment == "prod"
  tags                       = var.common_tags
}

resource "aws_lb_target_group" "api" {
  name                 = "${local.nombre}-api-v1"
  port                 = local.puerto
  protocol             = "HTTP"
  target_type          = "ip"
  vpc_id               = var.vpc_id
  deregistration_delay = 30 # drenaje corto: las peticiones duran < 5 s

  health_check {
    path                = "/salud"
    matcher             = "200"
    interval            = 15
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }
  tags = var.common_tags
}

resource "aws_lb_listener" "https" {
  count             = var.certificado_arn == "" ? 0 : 1
  load_balancer_arn = aws_lb.api.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = var.certificado_arn

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.api.arn
  }
}

resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.api.arn
  port              = 80
  protocol          = "HTTP"

  # Con certificado: redirige a HTTPS. Sin certificado (dev): reenvía.
  default_action {
    type             = var.certificado_arn == "" ? "forward" : "redirect"
    target_group_arn = var.certificado_arn == "" ? aws_lb_target_group.api.arn : null

    dynamic "redirect" {
      for_each = var.certificado_arn == "" ? [] : [1]
      content {
        port        = "443"
        protocol    = "HTTPS"
        status_code = "HTTP_301"
      }
    }
  }
}

# --- ECS Fargate ------------------------------------------------------------
resource "aws_ecs_cluster" "main" {
  name = "${local.nombre}-cluster"
  setting {
    name  = "containerInsights"
    value = "enabled"
  }
  tags = var.common_tags
}

resource "aws_cloudwatch_log_group" "backend" {
  name              = "/ecs/${local.nombre}-backend"
  retention_in_days = var.retencion_logs_dias
  tags              = var.common_tags
}

data "aws_iam_policy_document" "confianza_ecs" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

# Rol de ejecución: solo descargar la imagen, escribir logs y leer SU secreto
resource "aws_iam_role" "ejecucion" {
  name               = "${local.nombre}-ecs-execution-role"
  assume_role_policy = data.aws_iam_policy_document.confianza_ecs.json
  tags               = var.common_tags
}

data "aws_iam_policy_document" "ejecucion" {
  statement {
    sid       = "TokenECR"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"] # GetAuthorizationToken no admite restricción por recurso
  }
  statement {
    sid       = "DescargarImagen"
    actions   = ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer", "ecr:BatchCheckLayerAvailability"]
    resources = ["arn:aws:ecr:${var.region}:*:repository/${var.project_name}-*"]
  }
  statement {
    sid       = "EscribirLogs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.backend.arn}:*"]
  }
  statement {
    sid       = "LeerSecretoBaseDatos"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [var.secreto_db_arn]
  }
  statement {
    sid       = "DescifrarSecreto"
    actions   = ["kms:Decrypt"]
    resources = [var.kms_key_arn]
    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["secretsmanager.${var.region}.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy" "ejecucion" {
  name   = "minimo-privilegio"
  role   = aws_iam_role.ejecucion.id
  policy = data.aws_iam_policy_document.ejecucion.json
}

# Rol de la tarea: sin permisos propios aquí; el módulo serverless le agrega
# solo el consumo de la cola de sincronización (ecs_task_role_name).
resource "aws_iam_role" "tarea" {
  name               = "${local.nombre}-ecs-task-role"
  assume_role_policy = data.aws_iam_policy_document.confianza_ecs.json
  tags               = var.common_tags
}

resource "aws_ecs_task_definition" "backend" {
  family                   = "${local.nombre}-backend"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.cpu
  memory                   = var.memoria
  execution_role_arn       = aws_iam_role.ejecucion.arn
  task_role_arn            = aws_iam_role.tarea.arn

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "ARM64"
  }

  container_definitions = jsonencode([{
    name                   = local.contenedor
    image                  = var.imagen
    essential              = true
    readonlyRootFilesystem = true
    portMappings           = [{ containerPort = local.puerto, protocol = "tcp" }]
    environment            = [{ name = "AMBIENTE", value = var.environment }]
    secrets                = [{ name = "DB_CREDENCIALES", valueFrom = var.secreto_db_arn }]
    healthCheck = {
      command  = ["CMD-SHELL", "wget -qO- http://localhost:${local.puerto}/salud || exit 1"]
      interval = 15
      retries  = 3
    }
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.backend.name
        awslogs-region        = var.region
        awslogs-stream-prefix = "backend"
      }
    }
  }])
  tags = var.common_tags
}

resource "aws_ecs_service" "backend" {
  name                              = "${local.nombre}-backend"
  cluster                           = aws_ecs_cluster.main.id
  task_definition                   = aws_ecs_task_definition.backend.arn
  desired_count                     = var.tareas_min
  launch_type                       = "FARGATE"
  health_check_grace_period_seconds = 60
  propagate_tags                    = "SERVICE"

  network_configuration {
    subnets          = var.private_app_subnet_ids # Fargate reparte las tareas entre AZ
    security_groups  = [aws_security_group.ecs.id]
    assign_public_ip = false
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.api.arn
    container_name   = local.contenedor
    container_port   = local.puerto
  }

  # ROLLING UPDATE sin pérdida de capacidad: arranca tareas nuevas (hasta 200 %)
  # y solo retira las viejas cuando las nuevas pasan el health check del ALB.
  deployment_controller {
    type = "ECS"
  }
  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 200

  # Si las tareas nuevas no se estabilizan, ECS revierte solo a la última revisión sana
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  lifecycle {
    ignore_changes = [desired_count] # lo gobierna el autoescalado
  }

  depends_on = [aws_lb_listener.http]
  tags       = var.common_tags
}

# --- Autoescalado horizontal (target tracking) ------------------------------
resource "aws_appautoscaling_target" "backend" {
  service_namespace  = "ecs"
  resource_id        = "service/${aws_ecs_cluster.main.name}/${aws_ecs_service.backend.name}"
  scalable_dimension = "ecs:service:DesiredCount"
  min_capacity       = var.tareas_min
  max_capacity       = var.tareas_max
}

resource "aws_appautoscaling_policy" "cpu" {
  name               = "${local.nombre}-backend-cpu-60"
  policy_type        = "TargetTrackingScaling"
  service_namespace  = aws_appautoscaling_target.backend.service_namespace
  resource_id        = aws_appautoscaling_target.backend.resource_id
  scalable_dimension = aws_appautoscaling_target.backend.scalable_dimension

  target_tracking_scaling_policy_configuration {
    target_value       = 60
    scale_in_cooldown  = 300
    scale_out_cooldown = 60
    predefined_metric_specification {
      predefined_metric_type = "ECSServiceAverageCPUUtilization"
    }
  }
}

resource "aws_appautoscaling_policy" "peticiones" {
  name               = "${local.nombre}-backend-peticiones"
  policy_type        = "TargetTrackingScaling"
  service_namespace  = aws_appautoscaling_target.backend.service_namespace
  resource_id        = aws_appautoscaling_target.backend.resource_id
  scalable_dimension = aws_appautoscaling_target.backend.scalable_dimension

  target_tracking_scaling_policy_configuration {
    target_value       = 500 # peticiones por tarea por minuto
    scale_in_cooldown  = 300
    scale_out_cooldown = 60
    predefined_metric_specification {
      predefined_metric_type = "ALBRequestCountPerTarget"
      resource_label         = "${aws_lb.api.arn_suffix}/${aws_lb_target_group.api.arn_suffix}"
    }
  }
}

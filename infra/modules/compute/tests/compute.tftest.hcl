# Archivo: modules/compute/tests/compute.tftest.hcl
# Rolling update, circuit breaker, autoescalado y aislamiento de red del backend ECS.

mock_provider "aws" {
  mock_data "aws_iam_policy_document" {
    defaults = {
      json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}"
    }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::111111111111:role/rol-prueba" }
  }
  mock_resource "aws_lb" {
    defaults = {
      arn        = "arn:aws:elasticloadbalancing:us-east-1:111111111111:loadbalancer/app/prueba/abc"
      arn_suffix = "app/prueba/abc"
    }
  }
  mock_resource "aws_lb_target_group" {
    defaults = {
      arn        = "arn:aws:elasticloadbalancing:us-east-1:111111111111:targetgroup/prueba/def"
      arn_suffix = "targetgroup/prueba/def"
    }
  }
  mock_resource "aws_ecs_task_definition" {
    defaults = { arn = "arn:aws:ecs:us-east-1:111111111111:task-definition/prueba:1" }
  }
  mock_resource "aws_cloudwatch_log_group" {
    defaults = { arn = "arn:aws:logs:us-east-1:111111111111:log-group:prueba" }
  }
}

variables {
  project_name           = "nexoseguros"
  environment            = "prod"
  region                 = "us-east-1"
  vpc_id                 = "vpc-prueba"
  public_subnet_ids      = ["subnet-pub-a", "subnet-pub-b"]
  private_app_subnet_ids = ["subnet-app-a", "subnet-app-b"]
  imagen                 = "111111111111.dkr.ecr.us-east-1.amazonaws.com/backend@sha256:abc"
  secreto_db_arn         = "arn:aws:secretsmanager:us-east-1:111111111111:secret:rds-prueba"
  kms_key_arn            = "arn:aws:kms:us-east-1:111111111111:key/prueba"
  tareas_min             = 2
  tareas_max             = 10
}

run "rolling_update_sin_perdida_de_capacidad" {
  command = apply
  assert {
    condition     = aws_ecs_service.backend.deployment_minimum_healthy_percent == 100 && aws_ecs_service.backend.deployment_maximum_percent == 200
    error_message = "El rolling update debe mantener el 100 % sano y subir hasta 200 %."
  }
  assert {
    condition     = aws_ecs_service.backend.deployment_circuit_breaker[0].enable && aws_ecs_service.backend.deployment_circuit_breaker[0].rollback
    error_message = "El circuit breaker debe revertir automáticamente."
  }
  assert {
    condition     = aws_ecs_service.backend.deployment_controller[0].type == "ECS"
    error_message = "El controlador debe ser ECS (rolling)."
  }
}

run "autoescalado_por_cpu_y_peticiones" {
  command = apply
  assert {
    condition     = aws_appautoscaling_target.backend.min_capacity == 2 && aws_appautoscaling_target.backend.max_capacity == 10
    error_message = "Prod: entre 2 (una por AZ) y 10 tareas."
  }
  assert {
    condition     = aws_appautoscaling_policy.cpu.target_tracking_scaling_policy_configuration[0].target_value == 60
    error_message = "Objetivo de CPU 60 %."
  }
  assert {
    condition     = aws_appautoscaling_policy.peticiones.target_tracking_scaling_policy_configuration[0].predefined_metric_specification[0].resource_label == "app/prueba/abc/targetgroup/prueba/def"
    error_message = "La política por peticiones debe apuntar al ALB y target group del servicio."
  }
}

run "aislamiento_de_red_y_tls" {
  command = apply
  variables {
    certificado_arn = "arn:aws:acm:us-east-1:111111111111:certificate/prueba"
  }
  assert {
    condition     = aws_ecs_service.backend.network_configuration[0].assign_public_ip == false
    error_message = "Las tareas no deben tener IP pública."
  }
  assert {
    condition     = aws_lb_listener.https[0].ssl_policy == "ELBSecurityPolicy-TLS13-1-2-2021-06"
    error_message = "El ALB debe usar TLS 1.2/1.3."
  }
  assert {
    condition     = aws_lb_listener.http.default_action[0].type == "redirect"
    error_message = "Con certificado, HTTP debe redirigir a HTTPS."
  }
  assert {
    condition     = aws_lb.api.drop_invalid_header_fields && aws_lb.api.enable_deletion_protection
    error_message = "El ALB debe descartar cabeceras inválidas y estar protegido en prod."
  }
}

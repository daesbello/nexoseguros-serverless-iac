# Archivo: modules/compute/outputs.tf
output "alb_dns" {
  value = aws_lb.api.dns_name
}

output "ecs_task_role_name" {
  value = aws_iam_role.tarea.name
}

output "ecs_security_group_id" {
  value = aws_security_group.ecs.id
}

output "cluster_name" {
  value = aws_ecs_cluster.main.name
}

output "service_name" {
  value = aws_ecs_service.backend.name
}

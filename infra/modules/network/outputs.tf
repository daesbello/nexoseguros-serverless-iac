# Archivo: modules/network/outputs.tf
output "vpc_id" {
  value = aws_vpc.main.id
}

output "vpc_cidr" {
  value = aws_vpc.main.cidr_block
}

output "private_app_subnet_ids" {
  value = aws_subnet.private_app[*].id
}

output "private_db_subnet_ids" {
  value = aws_subnet.private_db[*].id
}

output "nat_public_ips" {
  description = "IP públicas a registrar en la allowlist de las aseguradoras"
  value       = aws_eip.nat[*].public_ip
}

output "dynamodb_prefix_list_id" {
  value = aws_vpc_endpoint.gateway["dynamodb"].prefix_list_id
}

output "s3_prefix_list_id" {
  value = aws_vpc_endpoint.gateway["s3"].prefix_list_id
}

output "public_subnet_ids" {
  value = aws_subnet.public[*].id
}

# Archivo: modules/network/main.tf
# Red base de la Entrega 1: VPC 10.0.0.0/16 en dos AZ con subredes públicas
# (10.0.1-2.0/24), privadas de aplicación (10.0.11-12.0/24) y privadas de
# datos (10.0.21-22.0/24). Entrega 2 agrega VPC endpoints de tipo Gateway para
# DynamoDB y S3, de modo que el Lambda procesador no use el NAT para ellos.

locals {
  nombre = "${var.project_name}-${var.environment}"
  n_nat  = var.nat_por_zona ? length(var.availability_zones) : 1
}

resource "aws_vpc" "main" {
  cidr_block           = var.vpc_cidr
  enable_dns_hostnames = true
  enable_dns_support   = true
  tags                 = merge(var.common_tags, { Name = "${local.nombre}-vpc" })
}

resource "aws_internet_gateway" "main" {
  vpc_id = aws_vpc.main.id
  tags   = merge(var.common_tags, { Name = "${local.nombre}-igw" })
}

resource "aws_subnet" "public" {
  count                   = length(var.availability_zones)
  vpc_id                  = aws_vpc.main.id
  cidr_block              = cidrsubnet(var.vpc_cidr, 8, count.index + 1)
  availability_zone       = var.availability_zones[count.index]
  map_public_ip_on_launch = false
  tags = merge(var.common_tags, {
    Name = "${local.nombre}-public-${var.availability_zones[count.index]}"
    Tier = "Public"
  })
}

# Subredes privadas de aplicación: ECS Fargate (Entrega 1) y, desde la
# Entrega 2, las ENI del Lambda procesador de cotizaciones.
resource "aws_subnet" "private_app" {
  count                   = length(var.availability_zones)
  vpc_id                  = aws_vpc.main.id
  cidr_block              = cidrsubnet(var.vpc_cidr, 8, count.index + 11)
  availability_zone       = var.availability_zones[count.index]
  map_public_ip_on_launch = false
  tags = merge(var.common_tags, {
    Name = "${local.nombre}-private-app-${var.availability_zones[count.index]}"
    Tier = "Application"
  })
}

resource "aws_subnet" "private_db" {
  count                   = length(var.availability_zones)
  vpc_id                  = aws_vpc.main.id
  cidr_block              = cidrsubnet(var.vpc_cidr, 8, count.index + 21)
  availability_zone       = var.availability_zones[count.index]
  map_public_ip_on_launch = false
  tags = merge(var.common_tags, {
    Name = "${local.nombre}-private-db-${var.availability_zones[count.index]}"
    Tier = "Database"
  })
}

resource "aws_route_table" "public" {
  vpc_id = aws_vpc.main.id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.main.id
  }
  tags = merge(var.common_tags, { Name = "${local.nombre}-rt-public" })
}

resource "aws_route_table_association" "public" {
  count          = length(aws_subnet.public)
  subnet_id      = aws_subnet.public[count.index].id
  route_table_id = aws_route_table.public.id
}

# IP elásticas fijas del NAT: las aseguradoras aliadas las registran en su
# lista blanca (allowlist), por eso el procesador sale por aquí.
resource "aws_eip" "nat" {
  count  = local.n_nat
  domain = "vpc"
  tags   = merge(var.common_tags, { Name = "${local.nombre}-eip-nat-${count.index}" })
}

resource "aws_nat_gateway" "main" {
  count         = local.n_nat
  allocation_id = aws_eip.nat[count.index].id
  subnet_id     = aws_subnet.public[count.index].id
  tags          = merge(var.common_tags, { Name = "${local.nombre}-nat-${count.index}" })
  depends_on    = [aws_internet_gateway.main]
}

resource "aws_route_table" "private_app" {
  count  = length(var.availability_zones)
  vpc_id = aws_vpc.main.id
  route {
    cidr_block     = "0.0.0.0/0"
    nat_gateway_id = aws_nat_gateway.main[var.nat_por_zona ? count.index : 0].id
  }
  tags = merge(var.common_tags, { Name = "${local.nombre}-rt-private-app-${count.index}" })
}

resource "aws_route_table_association" "private_app" {
  count          = length(aws_subnet.private_app)
  subnet_id      = aws_subnet.private_app[count.index].id
  route_table_id = aws_route_table.private_app[count.index].id
}

# Subredes de datos: sin ruta a Internet (solo tráfico local de la VPC)
resource "aws_route_table" "private_db" {
  vpc_id = aws_vpc.main.id
  tags   = merge(var.common_tags, { Name = "${local.nombre}-rt-private-db" })
}

resource "aws_route_table_association" "private_db" {
  count          = length(aws_subnet.private_db)
  subnet_id      = aws_subnet.private_db[count.index].id
  route_table_id = aws_route_table.private_db.id
}

# Entrega 2: endpoints Gateway (sin costo por hora) para DynamoDB y S3
resource "aws_vpc_endpoint" "gateway" {
  for_each          = toset(["dynamodb", "s3"])
  vpc_id            = aws_vpc.main.id
  service_name      = "com.amazonaws.${var.region}.${each.key}"
  vpc_endpoint_type = "Gateway"
  route_table_ids   = aws_route_table.private_app[*].id
  tags              = merge(var.common_tags, { Name = "${local.nombre}-vpce-${each.key}" })
}

# El grupo de seguridad por defecto de la VPC queda sin reglas: ningún recurso
# puede quedar expuesto por olvidar asignarle un grupo propio.
resource "aws_default_security_group" "cerrado" {
  vpc_id = aws_vpc.main.id
  tags   = merge(var.common_tags, { Name = "${local.nombre}-sg-default-cerrado" })
}

# VPC Flow Logs: registro de conexiones aceptadas y rechazadas (auditoría e
# investigación de incidentes de red).
resource "aws_cloudwatch_log_group" "flow_logs" {
  name              = "/vpc/${local.nombre}/flow-logs"
  retention_in_days = var.retencion_flow_logs_dias
  tags              = var.common_tags
}

data "aws_iam_policy_document" "confianza_flow_logs" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["vpc-flow-logs.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "flow_logs" {
  name               = "${local.nombre}-rol-flow-logs"
  assume_role_policy = data.aws_iam_policy_document.confianza_flow_logs.json
  tags               = var.common_tags
}

data "aws_iam_policy_document" "flow_logs" {
  statement {
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents", "logs:DescribeLogStreams"]
    resources = ["${aws_cloudwatch_log_group.flow_logs.arn}:*"]
  }
}

resource "aws_iam_role_policy" "flow_logs" {
  name   = "escribir-flow-logs"
  role   = aws_iam_role.flow_logs.id
  policy = data.aws_iam_policy_document.flow_logs.json
}

resource "aws_flow_log" "vpc" {
  vpc_id          = aws_vpc.main.id
  traffic_type    = "ALL"
  log_destination = aws_cloudwatch_log_group.flow_logs.arn
  iam_role_arn    = aws_iam_role.flow_logs.arn
  tags            = var.common_tags
}

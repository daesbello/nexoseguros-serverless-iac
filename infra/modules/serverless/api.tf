# Archivo: modules/serverless/api.tf
# Identidad (Amazon Cognito) y API Gateway HTTP API con autorizador JWT,
# alcances (scopes) por ruta, CORS restringido y throttling.

# --- Identidad: concreta el "JWT en capa de API" previsto en RF-04 -----------
resource "aws_cognito_user_pool" "usuarios" {
  count                    = local.api_publica ? 1 : 0
  name                     = "${local.nombre}-usuarios"
  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]
  mfa_configuration        = "OPTIONAL"
  deletion_protection      = var.environment == "prod" ? "ACTIVE" : "INACTIVE"

  software_token_mfa_configuration {
    enabled = true
  }

  password_policy {
    minimum_length                   = 12
    require_lowercase                = true
    require_uppercase                = true
    require_numbers                  = true
    require_symbols                  = true
    temporary_password_validity_days = 3
  }
  tags = var.common_tags
}

# Grupo de asesores comerciales: puede consultar radicados de cualquier cliente
resource "aws_cognito_user_group" "asesores" {
  count        = local.api_publica ? 1 : 0
  name         = "asesores"
  user_pool_id = aws_cognito_user_pool.usuarios[0].id
  description  = "Asesores comerciales (bandeja de solicitudes)"
}

resource "aws_cognito_resource_server" "api" {
  count        = local.api_publica ? 1 : 0
  identifier   = "https://api.nexoseguros.co"
  name         = "api-cotizaciones"
  user_pool_id = aws_cognito_user_pool.usuarios[0].id

  scope {
    scope_name        = "cotizaciones.escribir"
    scope_description = "Radicar solicitudes de cotizacion"
  }
  scope {
    scope_name        = "cotizaciones.leer"
    scope_description = "Consultar el estado de las solicitudes propias"
  }
}

resource "aws_cognito_user_pool_domain" "auth" {
  count        = local.api_publica ? 1 : 0
  domain       = "${local.nombre}-auth"
  user_pool_id = aws_cognito_user_pool.usuarios[0].id
}

# Cliente público del SPA Angular: Authorization Code + PKCE, sin secreto
resource "aws_cognito_user_pool_client" "spa" {
  count                                = local.api_publica ? 1 : 0
  name                                 = "${local.nombre}-spa"
  user_pool_id                         = aws_cognito_user_pool.usuarios[0].id
  generate_secret                      = false
  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = concat(["openid", "email"], aws_cognito_resource_server.api[0].scope_identifiers)
  supported_identity_providers         = ["COGNITO"]
  callback_urls                        = var.callback_urls
  logout_urls                          = var.callback_urls
  explicit_auth_flows                  = ["ALLOW_USER_SRP_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"]
  prevent_user_existence_errors        = "ENABLED"
  enable_token_revocation              = true
  access_token_validity                = 60 # minutos: tokens de vida corta
  id_token_validity                    = 60
  refresh_token_validity               = 1 # día

  token_validity_units {
    access_token  = "minutes"
    id_token      = "minutes"
    refresh_token = "days"
  }
}

# --- API Gateway HTTP API ---------------------------------------------------
resource "aws_apigatewayv2_api" "cotizaciones" {
  count         = local.api_publica ? 1 : 0
  name          = "${local.nombre}-api-cotizaciones"
  protocol_type = "HTTP"
  description   = "API v2 de cotizacion asincrona (Entrega 2)"

  cors_configuration {
    allow_origins  = [var.origen_portal] # solo el portal en CloudFront
    allow_methods  = ["GET", "POST", "OPTIONS"]
    allow_headers  = ["authorization", "content-type", "idempotency-key"]
    expose_headers = ["idempotent-replayed"]
    max_age        = 3600
  }
  tags = var.common_tags
}

# El autorizador valida firma, emisor, expiración y audiencia del token
# ANTES de invocar la Lambda: una petición sin token válido no genera costo de cómputo.
resource "aws_apigatewayv2_authorizer" "jwt" {
  count            = local.api_publica ? 1 : 0
  api_id           = aws_apigatewayv2_api.cotizaciones[0].id
  name             = "cognito-jwt"
  authorizer_type  = "JWT"
  identity_sources = ["$request.header.Authorization"]

  jwt_configuration {
    issuer   = "https://${aws_cognito_user_pool.usuarios[0].endpoint}"
    audience = [aws_cognito_user_pool_client.spa[0].id]
  }
}

resource "aws_apigatewayv2_integration" "api" {
  count                  = local.api_publica ? 1 : 0
  api_id                 = aws_apigatewayv2_api.cotizaciones[0].id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_alias.api_live.invoke_arn # API Gateway invoca el alias "live"
  payload_format_version = "2.0"
  timeout_milliseconds   = 10000
}

resource "aws_apigatewayv2_route" "crear" {
  count                = local.api_publica ? 1 : 0
  api_id               = aws_apigatewayv2_api.cotizaciones[0].id
  route_key            = "POST /v2/cotizaciones"
  target               = "integrations/${aws_apigatewayv2_integration.api[0].id}"
  authorization_type   = "JWT"
  authorizer_id        = aws_apigatewayv2_authorizer.jwt[0].id
  authorization_scopes = ["https://api.nexoseguros.co/cotizaciones.escribir"]
}

resource "aws_apigatewayv2_route" "consultar" {
  count                = local.api_publica ? 1 : 0
  api_id               = aws_apigatewayv2_api.cotizaciones[0].id
  route_key            = "GET /v2/cotizaciones/{radicado}"
  target               = "integrations/${aws_apigatewayv2_integration.api[0].id}"
  authorization_type   = "JWT"
  authorizer_id        = aws_apigatewayv2_authorizer.jwt[0].id
  authorization_scopes = ["https://api.nexoseguros.co/cotizaciones.leer"]
}

resource "aws_cloudwatch_log_group" "api_acceso" {
  count             = local.api_publica ? 1 : 0
  name              = "/aws/apigateway/${local.nombre}-api-cotizaciones"
  retention_in_days = var.retencion_logs_dias
  tags              = var.common_tags
}

resource "aws_apigatewayv2_stage" "principal" {
  count       = local.api_publica ? 1 : 0
  api_id      = aws_apigatewayv2_api.cotizaciones[0].id
  name        = "$default"
  auto_deploy = true

  # Rate limiting (token bucket) para todas las rutas
  default_route_settings {
    throttling_rate_limit    = var.api_tasa_por_segundo
    throttling_burst_limit   = var.api_rafaga
    detailed_metrics_enabled = true
  }

  # Límite más estricto en la ruta que genera trabajo asíncrono (y costo)
  route_settings {
    route_key                = aws_apigatewayv2_route.crear[0].route_key
    throttling_rate_limit    = 20
    throttling_burst_limit   = 40
    detailed_metrics_enabled = true
  }

  # Log de acceso estructurado (JSON) por petición
  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.api_acceso[0].arn
    format = jsonencode({
      requestId      = "$context.requestId"
      ip             = "$context.identity.sourceIp"
      ruta           = "$context.routeKey"
      status         = "$context.status"
      latencia_ms    = "$context.responseLatency"
      integracion_ms = "$context.integrationLatency"
      usuario        = "$context.authorizer.claims.sub"
      error_auth     = "$context.authorizer.error"
      error          = "$context.error.message"
    })
  }
  tags = var.common_tags
}

resource "aws_lambda_permission" "apigw" {
  count         = local.api_publica ? 1 : 0
  statement_id  = "PermitirApiGatewayV2"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.api.function_name
  qualifier     = aws_lambda_alias.api_live.name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.cotizaciones[0].execution_arn}/*/*"
}

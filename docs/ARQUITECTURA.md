# Arquitectura: flujo serverless y orientado a eventos

Caso de estudio ficticio: **NexoSeguros Agencia de Seguros S. A. S.**, una agencia que intermedia pólizas de hogar, arrendamiento, autos y SOAT. Esta entrega continúa la Entrega 1, cuya infraestructura base es una VPC `10.0.0.0/16` en dos AZ con CloudFront + WAF, ECS Fargate y RDS PostgreSQL. Aquí el requisito **RF-02 (cotización orientativa)** deja de ser síncrono y pasa a procesarse de forma asíncrona.

![Arquitectura actualizada](diagramas/fig1-arquitectura.png)

## Flujo

1. El portal Angular envía `POST /v2/cotizaciones` con un token de **Amazon Cognito** y una cabecera `Idempotency-Key` (UUID).
2. **API Gateway (HTTP API)** valida el JWT (emisor, firma, expiración, audiencia y *scope*) y aplica el *throttling*.
3. La **Lambda `api-cotizaciones`** valida el cuerpo y guarda el radicado de forma idempotente en **DynamoDB**. Luego lo encola en **SQS** y responde `202 Accepted`.
4. La **Lambda `procesador-cotizaciones`** recibe lotes de SQS (*event source mapping*). Consulta en paralelo a las aseguradoras a través del **NAT Gateway** de la Entrega 1, que tiene IP fija, y actualiza el estado.
5. Publica `CotizacionCompletada` en **EventBridge**. Una regla lo entrega a la cola `sincronizacion-core`, que consume el backend **ECS** existente para registrar el resultado en **RDS**.
6. El portal consulta el estado con `GET /v2/cotizaciones/{radicado}`.

## Componentes

| Componente | Servicio | Configuración clave | Archivo |
|---|---|---|---|
| API | API Gateway HTTP API | Autorizador JWT, *scopes* por ruta, CORS restringido, 50 rps / ráfaga 100 (POST 20/40) | `infra/modules/serverless/api.tf` |
| Identidad | Cognito User Pool | Authorization Code + PKCE, tokens de 60 min, grupo `asesores`, MFA opcional | `api.tf` |
| Función 1 | Lambda Node.js 22 arm64, 256 MB | Concurrencia reservada 20 (dev) / 100 (prod), fuera de la VPC | `funciones.tf`, `app/src/api-cotizaciones.mjs` |
| Cola | SQS estándar + DLQ | *visibility timeout* = 6 × timeout, `maxReceiveCount = 3`, DLQ con 14 días | `datos.tf` |
| Función 2 | Lambda Node.js 22 arm64, 512 MB | Dentro de las subredes privadas de la Entrega 1, lotes de 5, `maximum_concurrency = 15`, `ReportBatchItemFailures` | `funciones.tf`, `app/src/procesador-cotizaciones.mjs` |
| Estado | DynamoDB on-demand | Claves `SOL#radicado` e `IDEM#usuario#clave`, TTL de 24 h, PITR, cifrado con la KMS de la Entrega 1 | `datos.tf` |
| Eventos | EventBridge | Bus propio, regla `CotizacionCompletada`, 8 reintentos en 1 h, DLQ del *target*, archivo de 7 días | `datos.tf` |
| Secretos | Secrets Manager | Terraform crea solo el contenedor; el valor se carga fuera de Git | `datos.tf`, `app/src/lib/aws.mjs` |
| Observabilidad | CloudWatch, SNS, X-Ray | Logs JSON, métricas EMF, 7 alarmas, dashboard | `observabilidad.tf`, `app/src/lib/logger.mjs` |

## Integración con la Entrega 1

- El módulo `serverless` recibe como entradas las salidas de `network` (VPC y subredes privadas de aplicación) y de `security` (la llave KMS). Lo hace en `infra/environments/dev/main.tf`.
- El procesador reutiliza el **NAT Gateway**, cuyas IP fijas ya están en la lista blanca de las aseguradoras. Se agregan **VPC endpoints Gateway** para DynamoDB y S3, de modo que ese tráfico no pase por el NAT.
- El **ECS Task Role** existente recibe un único permiso nuevo: consumir la cola `sincronizacion-core`.
- La ruta `/api/v1/*` (ALB → ECS) no cambia. CloudFront agrega el comportamiento `/api/v2/*` hacia API Gateway.

## Resiliencia (resumen)

![Estados y reintentos](diagramas/fig2-eventos.png)

- **Idempotencia en la API:** se usa `TransactWriteItems` con `attribute_not_exists`. Si la clave ya existe con el mismo cuerpo, la respuesta devuelve el mismo radicado; con otro cuerpo, responde `422`. Si un intento anterior no alcanzó a encolar, el reintento vuelve a encolar.
- **Idempotencia en el procesador:** `UpdateItem` condicional con un *lease* de 60 s. Un mensaje duplicado se descarta y, si el evento no se había publicado, se publica.
- **Cuatro capas de reintento:**
  1. El cliente reintenta con *backoff* y la misma clave.
  2. Cada llamada a una aseguradora tiene 2 reintentos (200 y 600 ms con *jitter*) y un *timeout* de 5 s.
  3. SQS hace hasta 3 recepciones y luego envía el mensaje a la DLQ, con alarma.
  4. EventBridge hace hasta 8 reintentos y luego usa su DLQ.

## Seguridad (resumen)

- Cada función tiene su propio rol IAM, con acciones explícitas y recursos por ARN. KMS solo se usa a través de `kms:ViaService`. Esto se verifica con `infra/tests/politicas.test.mjs`.
- Las funciones no tienen secretos en las variables de entorno, solo el ARN del secreto. Los valores se guardan en caché por 5 minutos.
- La protección contra abuso tiene cuatro capas:
  1. Regla *rate-based* de WAF (conceptual, en el módulo *edge* de la Entrega 1).
  2. *Throttling* de API Gateway.
  3. Concurrencia reservada.
  4. `maximum_concurrency` de SQS y límite de 10 KB por solicitud.

## Costos estimados (us-east-1, sin capa gratuita)

| Escenario | Cotizaciones/mes | USD/mes |
|---|---|---|
| Mes normal | 60.000 | ~9,21 |
| Campaña SOAT | 300.000 | ~15,43 |
| Alternativa tradicional: 2 tareas Fargate 24×7 | — | ~36,04 (sin cubrir picos) |

Se calcula con `npm run costos` (`app/simulacion/estimar-costos.mjs`). Son precios de lista de referencia; hay que confirmarlos en AWS Pricing Calculator.

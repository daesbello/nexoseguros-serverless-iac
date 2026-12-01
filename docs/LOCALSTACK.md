# Integración en AWS local con LocalStack

[LocalStack](https://www.localstack.cloud/) emula las API de AWS dentro de Docker. Aquí se usa **LocalStack 4.4.0**, la última versión Community que no exige cuenta ni token. Desde marzo de 2026 la imagen `latest` sí los exige. En este entorno se despliega **el mismo módulo** `infra/modules/serverless` con `terraform apply`, y se ejecuta el código real de las Lambdas en contenedores con la imagen oficial `public.ecr.aws/lambda/nodejs:22`.

## Requisitos

- Docker Desktop (Windows o macOS) o Docker Engine (Linux).
- Terraform ≥ 1.10 y Node.js ≥ 22.
- PowerShell (Windows PowerShell 5.1 o PowerShell 7).
- Unos 3 GB de disco para las imágenes y 2 GB de RAM libres.

## Ejecución

```powershell
cd localstack
npm install
.\ejecutar-localstack.ps1
```

El script hace lo siguiente:

1. Levanta LocalStack limpio con `docker-compose.yml`.
2. Inicia las aseguradoras falsas (`aseguradoras-falsas.mjs`, puerto 4010).
3. Ejecuta `terraform apply` en `infra/environments/localstack`, que crea 31 recursos.
4. Ejecuta `prueba-e2e.mjs`.
5. Guarda las evidencias en `evidencias/06-*` y `07-*`.
6. Apaga todo. Con `$env:MANTENER_LOCALSTACK = "1"` deja el emulador encendido.

## Qué se despliega y qué no

`environments/localstack/main.tf` activa `emulador_local = true` en el módulo. Esa variable solo desactiva lo que LocalStack Community no ofrece:

| Se despliega y se prueba | Se omite en el emulador |
|---|---|
| Lambda API y procesador (código real + AWS SDK v3) | API Gateway v2 (HTTP API) |
| SQS (cola, DLQ, *redrive*, *event source mapping*) | Cognito (autorizador JWT) |
| DynamoDB (escrituras condicionales, transacciones) | VPC, subredes, NAT |
| EventBridge (bus, regla, *target* SQS) | Archivo de eventos |
| Secrets Manager (secreto leído por la Lambda) | Aplicación efectiva de IAM |
| CloudWatch Logs, alarmas, dashboard, SNS, KMS, IAM | |

El evento que recibe la Lambda API se construye con el formato de API Gateway (payload 2.0, con *claims* JWT). Las credenciales `test/test` son las ficticias estándar de LocalStack.

## Escenarios de `prueba-e2e.mjs`

| # | Escenario | Esperado |
|---|---|---|
| 1 | POST SOAT | 202 |
| 2 | Reintento con la misma `Idempotency-Key` | Mismo radicado |
| 3 | Misma clave con otro cuerpo | 422 |
| 4 | Sin autorización de datos (Ley 1581) | 400 |
| 5 | Procesamiento real vía SQS con 2 respuestas 503 de PACIFICO | COTIZADA |
| 6 | Ofertas guardadas en DynamoDB | 3 |
| 7 | Arrendamiento con 422 de CARIBE | COTIZADA_PARCIAL |
| 8 | EventBridge entrega a la cola `sincronizacion-core` | 2 eventos |
| 9 | Mensaje duplicado reinyectado en SQS | descartado, sin volver a cotizar |
| 10 | Caída total de las aseguradoras | FALLIDA |
| 11 | Mensaje en la DLQ real tras 3 recepciones | 1 |
| 12 | GET de un radicado propio | 200 |
| 13 | GET de un radicado ajeno | 404 |
| 14 | Logs JSON del radicado en CloudWatch Logs con los 2 reintentos | sí |

## Problemas encontrados y cómo se resolvieron

- **Bloqueo interno de LocalStack 4.4** al crear SNS y SQS en paralelo (`deadlock detected by _ModuleLock('moto.sqs.models')`). Se resolvió ejecutando `terraform apply -parallelism=1`.
- **El `filterPattern` de CloudWatch Logs no es exacto en el emulador:** devolvía líneas de otros radicados. La prueba descarga todos los eventos y filtra por `correlation_id` en el cliente.
- **Mensajes de corridas anteriores** en la DLQ y en la cola de sincronización. La prueba purga esas colas al empezar y cuenta solo los radicados de la corrida actual.
- **La DLQ se llena un ciclo después:** SQS mueve el mensaje a la DLQ en el intento de recepción que superaría `maxReceiveCount`, es decir, cuando vence el último *visibility timeout*. La prueba espera hasta 2 minutos.
- **Arquitectura:** las funciones declaran arm64 y el equipo es x86. Se usa `LAMBDA_IGNORE_ARCHITECTURE=1`.
- **Linux/CI:** `host.docker.internal` no existe dentro de los contenedores Lambda. Se agrega con `LAMBDA_DOCKER_FLAGS=--add-host=host.docker.internal:host-gateway`.

# Pruebas y evidencia funcional

No se crearon recursos en una cuenta real de AWS. La evidencia tiene **seis niveles**: va de lo estático a un despliegue real del módulo en un AWS emulado. Cada nivel se ejecuta con un comando y sus salidas quedan en [`evidencias/`](../evidencias). En GitHub, el workflow [`CI`](../.github/workflows/ci.yml) ejecuta los seis niveles en cada *push*.

| Nivel | Comando | Qué demuestra | Resultado | Evidencia |
|---|---|---|---|---|
| 1. Validación estática | `terraform fmt -check -recursive` y `terraform validate`; `./infra/scripts/plan-offline.ps1` | Sintaxis, tipos y dependencias entre los módulos `network`, `security` y `serverless` | Válido; plan de **70 recursos** | `01-terraform-validate.txt`, `02-terraform-plan-offline-completo.txt` |
| 2. Infraestructura | `terraform test` (en `infra/modules/serverless`) y `node --test "infra/tests/*.test.mjs"` | Reglas de la configuración y *policy as code* sobre el plan JSON | **12/12** y **13/13** | `09-terraform-test.txt`, `10-politicas-plan.txt` |
| 3. Pruebas unitarias | `cd app; npm test` | Lógica de las Lambdas | **34/34** | `03-pruebas-node.txt` |
| 4. Simulación en memoria | `cd app; npm run simular` | Flujo completo con 3 aseguradoras simuladas | **12/12** | `04-simulacion-flujo.txt`, `logs-simulacion.jsonl` |
| 5. AWS local | `./localstack/ejecutar-localstack.ps1` | Lambdas reales sobre SQS, DynamoDB, EventBridge, Secrets Manager y CloudWatch Logs | **31 recursos, 14/14** | `06-localstack-e2e.txt`, `07-localstack-terraform-apply.txt` |
| 6. Pico SOAT | `cd app; npm run pico` | Absorción del pico sin superar el límite de las aseguradoras | **5/5** | `08-pico-soat.txt` |

## Nivel 2: pruebas de infraestructura

**`terraform test` con `mock_provider`** (`infra/modules/serverless/tests/serverless.tftest.hcl`). Terraform evalúa toda la configuración y simula un `apply` sin llamar a AWS. Los casos verifican lo siguiente:

- *visibility timeout* = 6 × timeout, DLQ en la 3.ª recepción y colas cifradas.
- `ReportBatchItemFailures`, lote de 5 y `maximum_concurrency`.
- El procesador está en las subredes de la Entrega 1 y su grupo de seguridad no tiene ingreso; solo permite egreso 443.
- Las funciones usan arm64, X-Ray y concurrencia reservada, y no tienen secretos en las variables de entorno.
- Las rutas exigen JWT y *scopes*, hay *throttling* en el *stage* y en `POST`, y CORS está restringido.
- DynamoDB tiene KMS, PITR y TTL, y en producción tiene protección contra borrado.
- Existen las alarmas mínimas.
- Se rechazan un ambiente inválido y una concurrencia inválida (`expect_failures`).
- Modo emulador: sin API Gateway v2 ni Cognito, y sin VPC.

**Reglas sobre el plan** (`infra/tests/politicas.test.mjs`) leen `infra/.offline/plan.json` y comprueban esto:

- Ninguna acción usa comodines; el recurso `*` solo aparece en X-Ray y en las ENI de la VPC.
- La API solo puede encolar y el procesador no puede crear solicitudes.
- KMS solo se usa a través de `kms:ViaService`.
- La cola de sincronización solo acepta mensajes de su regla de EventBridge.
- No hay `secret_version` ni credenciales en las variables de entorno.
- Las colas y la tabla están cifradas, y no hay IP públicas en las subredes privadas.
- Todos los recursos tienen las etiquetas de gobierno.
- El plan crea 70 recursos y no destruye ninguno.

## Nivel 3: pruebas unitarias (`app/test/`)

- **`flujo.test.mjs`** (15 casos): validación (Ley 1581), 401/400/202, idempotencia de la API (mismo radicado, 422, reencolado tras un fallo de SQS), flujo completo, entrega duplicada, reintentos, DLQ, resultado parcial, lote parcial, 404 por radicado ajeno y logs JSON con `correlation_id`.
- **`resiliencia.test.mjs`** (19 casos):
  - API: 413, base64, mayúsculas en la cabecera, claves por usuario, 400/404, `no-store` y errores sin detalles internos.
  - Concurrencia: dos ejecuciones simultáneas producen una sola cotización.
  - *Lease*: un *lease* vencido se retoma y uno vigente se reintenta.
  - EventBridge: si `PutEvents` falla, se republica sin volver a cotizar.
  - Reintentos: esperas exactas del *backoff* (200 y 600 ms), *timeout* con `AbortController`, ningún reintento ante un 4xx, y un lote con un solo fallo.
  - Utilidades: huella canónica, solo UUID como clave, formato EMF y logs sin el documento del tomador.

Las funciones reciben sus dependencias por inyección. Por eso las pruebas usan los adaptadores de `app/src/lib/memoria.mjs`, que reproducen las escrituras condicionales de DynamoDB, la entrega *al menos una vez* de SQS, el *visibility timeout* y la DLQ.

## Nivel 5: AWS local

Ver [LOCALSTACK.md](LOCALSTACK.md).

## Nivel 6: prueba de pico

Simulación en tiempo discreto de 0,1 s: 10 minutos a 8 cotizaciones por segundo, luego **10 minutos a 60 por segundo** y otros 10 minutos a 8 por segundo.

| Indicador | Tope 15 (elegido) | Tope 5 |
|---|---|---|
| Máximo en cola | 11.000 | 27.675 |
| Espera máxima | 4,4 min | 15,4 min (incumple el SLO de 10 min) |
| Por aseguradora: sostenido / ráfaga | 42,5 rps / 45 | 15 / 25 |
| Cola vacía después del pico | minuto 26 | no se vacía |

## Qué no cubren estas pruebas

- El autorizador JWT real de API Gateway con Cognito.
- La aplicación efectiva de IAM (LocalStack Community no la hace cumplir).
- La red VPC con NAT.
- Las latencias y los *cold starts* reales.
- La facturación.

Para cubrirlos hay que ejecutar `terraform apply` en `infra/environments/dev`, con una cuenta real y credenciales OIDC.

---

## Entrega final: evidencia adicional

| Prueba | Comando | Resultado |
|---|---|---|
| Plan sin conexión consolidado | `./infra/scripts/plan-offline.ps1 -Ambiente dev` y `-Ambiente prod` | dev 114 recursos, prod 122 |
| `terraform test` | `terraform test` en `modules/serverless` y `modules/compute` | 16/16 y 3/3 |
| Reglas sobre los planes | `node --test "infra/tests/*.test.mjs"` | 24/24 (IAM, HA, réplica, canary, burn-rate) |
| Checkov | `checkov --config-file infra/.checkov.yaml -d infra` | 267 aprobados, 0 fallidos |
| Gitleaks y Trivy | ver `.github/workflows/ci.yml` | sin secretos; sin CVE altas o críticas |
| Pruebas unitarias | `cd app; npm test` | 39/39 (se agrega trazabilidad W3C e inyección de fallos) |
| Build reproducible | `node app/scripts/empaquetar.mjs` dos veces | SHA-256 idéntico |
| Staging completo | `./localstack/pipeline-staging.ps1` | canary promovido, e2e 14/14, carga sin errores, simulacro de rollback OK |
| Carga en sobrecarga | `node localstack/prueba-carga.mjs 200 12 sobrecarga` | 5 % de peticiones rechazadas con 429, 0 errores 5xx |

Evidencias: `evidencias/canary-*.txt`, `12-prueba-carga-*.txt`, `13-pipeline-staging.txt` y `14-devsecops.txt`, además de los artefactos de cada ejecución de GitHub Actions.

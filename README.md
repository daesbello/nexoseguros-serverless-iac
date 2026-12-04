# NexoSeguros: plataforma cloud con Terraform, serverless y despliegue continuo

[![CI](https://github.com/daesbello/nexoseguros-serverless-iac/actions/workflows/ci.yml/badge.svg)](https://github.com/daesbello/nexoseguros-serverless-iac/actions/workflows/ci.yml)
![Terraform](https://img.shields.io/badge/Terraform-1.17-7B42BC?logo=terraform)
![AWS](https://img.shields.io/badge/AWS-Lambda%20%7C%20SQS%20%7C%20DynamoDB%20%7C%20EventBridge-FF9900?logo=amazonaws)
![Node.js](https://img.shields.io/badge/Node.js-22-339933?logo=nodedotjs)

Proyecto integrador académico del curso **Infraestructura Cloud como Código** (Politécnico Grancolombiano):

- **Entrega 1:** infraestructura base. Red multi-AZ, ECS Fargate y RDS.
- **Entrega 2:** flujo *serverless* orientado a eventos. Se conserva con la etiqueta [`entrega-2`](https://github.com/daesbello/nexoseguros-serverless-iac/tree/entrega-2).
- **Entrega final:** automatización CI/CD, *canary* con rollback automático, alta disponibilidad multi-AZ y multirregión, SLO con p95/p99 y DevSecOps.

Continúa la infraestructura de la Entrega 1 de la agencia **ficticia** NexoSeguros Agencia de Seguros S. A. S.: VPC multi-AZ, CloudFront + WAF, ECS Fargate y RDS PostgreSQL. En esta entrega la cotización de seguros (RF-02) pasa a un flujo asíncrono: **API Gateway → Lambda → SQS (+DLQ) → Lambda → DynamoDB → EventBridge → ECS/RDS**, todo declarado en Terraform.

![Arquitectura](docs/diagramas/fig1-arquitectura.png)

## Contenido del repositorio

```
app/                          Funciones Lambda (Node.js 22, sin dependencias)
  src/api-cotizaciones.mjs      POST/GET /v2/cotizaciones: validación, idempotencia y 202
  src/procesador-cotizaciones.mjs  Consumidor SQS: reintentos, lotes parciales, eventos
  src/lib/                      aws.mjs (AWS SDK v3), memoria.mjs (dobles de prueba), logger EMF
  test/                         34 pruebas unitarias (node --test)
  simulacion/                   Simulación e2e, prueba de pico y estimación de costos
infra/
  modules/network|security      Base de la Entrega 1 (+ VPC endpoints Gateway)
  modules/serverless            Módulo nuevo: API GW, Cognito, Lambda, SQS, DynamoDB, EventBridge, IAM, alarmas
  modules/serverless/tests      12 pruebas de terraform test (mock_provider)
  environments/dev              Ambiente para AWS real (backend S3 con bloqueo)
  environments/localstack       El mismo módulo desplegado en LocalStack
  scripts/plan-offline.ps1      terraform plan sin conexión a AWS
  tests/                        13 reglas de seguridad sobre el plan (policy as code)
localstack/                   Docker Compose, aseguradoras falsas y prueba de integración e2e
evidencias/                   Salidas reales de cada nivel de prueba
docs/                         Arquitectura, pruebas, LocalStack, decisiones (ADR) y diagramas
.github/workflows/ci.yml      CI: ejecuta todos los niveles de prueba en cada push
```

## Documentación

| Documento | Contenido |
|---|---|
| [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md) | Flujo, componentes, integración con la Entrega 1, resiliencia, seguridad y costos |
| [docs/PRUEBAS.md](docs/PRUEBAS.md) | Los 6 niveles de evidencia funcional, resultados y alcance |
| [docs/LOCALSTACK.md](docs/LOCALSTACK.md) | Cómo correr la integración en AWS local y los problemas encontrados |
| [docs/CICD.md](docs/CICD.md) | Pipeline CI/CD, estrategia canary/rolling, DevSecOps |
| [docs/DECISIONES.md](docs/DECISIONES.md) | Registro de decisiones de arquitectura (ADR-01 a ADR-14) |

## Resultados (entrega final)

| Nivel | Resultado |
|---|---|
| Pipeline CI/CD (6 etapas, GitHub Actions) | Seguridad → pruebas → build reproducible → staging → producción |
| Terraform: `validate` en 3 ambientes y plan sin conexión | dev **114** recursos, prod **122** |
| `terraform test` (serverless + compute) | **19/19** |
| Reglas de seguridad, HA y canary sobre los planes | **24/24** |
| Checkov (excepciones justificadas en `.checkov.yaml`) | **267 aprobados, 0 fallidos** |
| Gitleaks / Trivy (HIGH/CRITICAL) | Sin secretos / sin vulnerabilidades |
| Pruebas unitarias de las Lambdas | **39/39** |
| Staging en LocalStack: canary 10→50→100 %, e2e, carga y SLO | Promovida; **14/14**; 0 errores |
| Simulacro: versión con 30 % de fallos | **Rollback automático** en el paso del 10 % |
| Build reproducible | SHA-256 idéntico entre builds |

### Resultados de la Entrega 2

| Nivel | Resultado |
|---|---|
| `terraform fmt` + `validate` + plan sin conexión | Válido; **70 recursos** |
| `terraform test` (mock_provider) | **12/12** |
| Reglas de seguridad sobre el plan | **13/13** |
| Pruebas unitarias de las Lambdas | **34/34** |
| Simulación e2e en memoria | **12/12** escenarios |
| LocalStack: `terraform apply` + e2e con las Lambdas reales | **31 recursos, 14/14** escenarios |
| Prueba de pico SOAT (60 cotizaciones/s durante 10 min) | **5/5** comprobaciones |

## Inicio rápido

Requisitos: Node.js ≥ 22, Terraform ≥ 1.10, PowerShell y, para el nivel 5, Docker.

```powershell
cd app; npm test; npm run simular; npm run pico; npm run costos
```

```powershell
cd infra; terraform fmt -check -recursive; cd environments/dev; terraform init -backend=false; terraform validate
```

```powershell
cd infra/modules/serverless; terraform init; terraform test
```

```powershell
cd infra; ./scripts/plan-offline.ps1; node --test "tests/*.test.mjs"
```

```powershell
cd localstack; npm ci; ./ejecutar-localstack.ps1
```

## Despliegue en AWS real (no realizado)

1. Crear el bucket de estado `nexoseguros-terraform-state-dev` y configurar el acceso por OIDC (GitHub Actions) o por IAM Identity Center.
2. `cd infra/environments/dev; terraform init; terraform apply`.
3. Cargar el valor del secreto `nexoseguros/dev/aseguradoras-api` por la CLI, fuera de Git.
4. Agregar el origen `api_endpoint` a CloudFront para el comportamiento `/api/v2/*` (módulo *edge* de la Entrega 1).

## Aviso

- NexoSeguros es una empresa **ficticia**. Las aseguradoras ANDINA, PACIFICO y CARIBE son servidores simulados.
- El repositorio **no contiene credenciales**. `test/test` son las credenciales ficticias estándar de LocalStack, y el plan sin conexión usa valores de marcador que no funcionan contra AWS.
- Los costos son estimaciones con precios de lista de referencia.

Autor: David Esteban Bello Bonza. Proyecto de uso académico.

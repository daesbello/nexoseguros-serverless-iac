# Pipeline CI/CD, estrategia de despliegue y DevSecOps (Entrega 3)

El pipeline está definido como código en [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) y se ejecuta en cada *push* y *pull request*.

```
1. Seguridad ─┐
2. Lambdas  ──┼─> 4. Build reproducible ─> 5. Staging (LocalStack) ─> 6. Producción (AWS)
3. Terraform ─┘      + atestación SLSA        canary + e2e + SLO          OIDC + CodeDeploy
                                              + simulacro de rollback      (aprobación humana)
```

| Etapa | Qué hace | Falla si… |
|---|---|---|
| 1. Seguridad | Gitleaks (secretos en todo el historial), Trivy (CVE HIGH/CRITICAL en dependencias), SBOM CycloneDX, Checkov con [`infra/.checkov.yaml`](../infra/.checkov.yaml) | Aparece un secreto, una CVE alta o crítica, o un hallazgo de Checkov que no tiene excepción documentada |
| 2. Lambdas | 39 pruebas unitarias, simulación e2e en memoria, prueba de pico | Falla cualquier prueba |
| 3. Terraform | `fmt`, `validate` en 3 ambientes, `terraform test` (19 casos), plan sin conexión de dev y prod, 24 reglas sobre los planes | Hay errores de formato, tipos o reglas, o falla una aserción |
| 4. Build | Construye el zip dos veces y compara el SHA-256. En `main`, firma una atestación de procedencia SLSA | Los dos builds no son idénticos |
| 5. Staging | LocalStack limpio, `apply` de la versión base y de la candidata, canary 10→50→100 %, e2e de 14 escenarios, carga con SLO y **simulacro de rollback** | El canary no promueve la versión sana, el e2e falla o el simulacro **no** revierte la versión defectuosa |
| 6. Producción | Solo en `main`, con aprobación del *environment* `produccion` y si existe `AWS_ROLE_ARN`: OIDC, `terraform apply` y CodeDeploy canary | CodeDeploy revierte por alarma |

## Build reproducible (*build once, deploy many*)

`app/scripts/empaquetar.mjs` genera `cotizaciones.zip` con orden fijo de archivos, fecha fija (1980-01-01), fin de línea LF, método STORE y sin dependencias de terceros. El mismo commit produce **el mismo SHA-256** en Windows y en Linux. Terraform despliega ese mismo archivo (`ruta_artefacto`) en staging y en producción.

## Estrategia de despliegue

| Componente | Estrategia | Mecanismo | Rollback |
|---|---|---|---|
| Lambdas (API v2 y procesador) | **Canary** 10 % → 100 % | Versiones inmutables + alias `live` con pesos. En AWS, CodeDeploy `LambdaCanary10Percent5Minutes`; en staging, `localstack/despliegue-canary.mjs` con 10 → 50 → 100 % | Automático: alarmas de errores y p99 del alias (CodeDeploy) o criterios del script |
| Backend ECS (API v1) | **Rolling update** | `minimum_healthy_percent = 100`, `maximum_percent = 200`, health check del ALB | Automático: `deployment_circuit_breaker { rollback = true }` |

**Criterios de rollback del canary:**
- La tasa de error de la versión nueva supera el 2 %.
- El p95 de la versión nueva supera max(1,5 × p95 estable, p95 estable + 150 ms).
- No se juntan al menos 5 muestras de la versión nueva.

La comparación se hace con la versión estable **en la misma ventana de tiempo**.

**Evidencia** (`evidencias/canary-*.txt`): la versión sana se promueve al 100 %. La versión con 30 % de fallos inyectados se revierte en el paso del 10 %, y solo 5 de 100 peticiones fallan (radio de impacto acotado).

## DevSecOps

| Práctica | Implementación | Evidencia |
|---|---|---|
| Escaneo de dependencias | Trivy (CVE), SBOM CycloneDX y Dependabot (npm, Terraform y GitHub Actions) | Etapa 1; [`.github/dependabot.yml`](../.github/dependabot.yml) |
| Políticas como código | Checkov (267 controles aprobados, 17 excepciones justificadas), 24 reglas en Node sobre los planes y 19 casos de `terraform test` | `infra/.checkov.yaml`, `infra/tests/`, `infra/modules/*/tests/` |
| Gestión de secretos | Secrets Manager. RDS genera y rota su contraseña (`manage_master_user_password`). Las Lambdas solo reciben ARN. OIDC en el pipeline, sin llaves. Gitleaks en el historial | Reglas "Secretos" y "Datos: RDS…" |
| Mínimo privilegio validado | Un rol por componente, recursos por ARN y `kms:ViaService`. Las pruebas fallan si aparece un comodín | `politicas.test.mjs`, `entrega3.test.mjs` |
| Integridad del artefacto | Build reproducible + atestación SLSA (Sigstore) | Etapa 4 |

## Despliegue a producción (cuando exista la cuenta)

1. Crear en AWS el proveedor OIDC de GitHub y un rol con confianza solo para `repo:daesbello/nexoseguros-serverless-iac:environment:produccion`.
2. En GitHub, crear el *environment* `produccion` con revisores obligatorios y la variable `AWS_ROLE_ARN`.
3. Desde ese momento, cada *merge* a `main` con staging en verde pide aprobación y despliega con CodeDeploy canary.

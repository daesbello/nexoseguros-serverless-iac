#!/usr/bin/env bash
# Archivo: infra/scripts/desplegar-codedeploy.sh
# Etapa de PRODUCCIÓN: mueve el alias "live" de cada Lambda a la versión que
# publicó "terraform apply" usando AWS CodeDeploy (canary 10 % durante 5 min,
# rollback automático si suena una alarma). Espera el resultado y falla si
# CodeDeploy revirtió. Requiere credenciales temporales por OIDC (sin llaves).
# Uso: desplegar-codedeploy.sh <app-codedeploy> <prefijo-funciones>
set -euo pipefail
APP="$1"
PREFIJO="$2"

for COMP in api procesador; do
  FUNCION="${PREFIJO}-${COMP}-cotizaciones"
  ACTUAL=$(aws lambda get-alias --function-name "$FUNCION" --name live --query FunctionVersion --output text)
  NUEVA=$(aws lambda list-versions-by-function --function-name "$FUNCION" \
    --query "max_by(Versions[?Version!='\$LATEST'], &to_number(Version)).Version" --output text)
  if [ "$ACTUAL" = "$NUEVA" ]; then
    echo "$FUNCION: sin versión nueva (live = v$ACTUAL)"; continue
  fi
  APPSPEC=$(cat <<EOF
{"version":0.0,"Resources":[{"funcion":{"Type":"AWS::Lambda::Function","Properties":{
  "Name":"$FUNCION","Alias":"live","CurrentVersion":"$ACTUAL","TargetVersion":"$NUEVA"}}}]}
EOF
)
  ID=$(aws deploy create-deployment --application-name "$APP" \
    --deployment-group-name "${PREFIJO}-${COMP}" \
    --revision "{\"revisionType\":\"AppSpecContent\",\"appSpecContent\":{\"content\":$(jq -Rs . <<<"$APPSPEC")}}" \
    --description "Canary v$ACTUAL -> v$NUEVA (commit ${GITHUB_SHA:-local})" \
    --query deploymentId --output text)
  echo "$FUNCION: despliegue $ID (v$ACTUAL -> v$NUEVA), esperando canary..."
  if ! aws deploy wait deployment-successful --deployment-id "$ID"; then
    aws deploy get-deployment --deployment-id "$ID" --query "deploymentInfo.[status,errorInformation]" --output text
    echo "::error::CodeDeploy revirtió $FUNCION a v$ACTUAL"; exit 2
  fi
  echo "$FUNCION: promovida a v$NUEVA"
done

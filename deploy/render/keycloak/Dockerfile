# Keycloak pour CORE-MESH sur Render (render.coremesh.yaml, service coremesh-keycloak).
# Version identique au banc WSL (Keycloak 26.0.7).
FROM quay.io/keycloak/keycloak:26.0.7 AS construction

# Options figées au build (image « optimisée », démarrage plus court) :
# base PostgreSQL, sondes de santé, aucune fonction en aperçu.
ENV KC_DB=postgres \
    KC_HEALTH_ENABLED=true
RUN /opt/keycloak/bin/kc.sh build

FROM quay.io/keycloak/keycloak:26.0.7
COPY --from=construction /opt/keycloak/ /opt/keycloak/

# Render termine le TLS en bordure et transmet X-Forwarded-* : HTTP interne
# sur le port 10000, en-têtes de proxy pris en compte, adresse publique
# imposée par KC_HOSTNAME (variable saisie dans le tableau de bord).
ENV KC_HTTP_ENABLED=true \
    KC_HTTP_PORT=10000 \
    KC_PROXY_HEADERS=xforwarded \
    JAVA_OPTS_KC_HEAP="-XX:MaxRAMPercentage=70 -XX:InitialRAMPercentage=30"

CMD ["start", "--optimized"]

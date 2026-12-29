FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 snmp ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --chown=node:node agent.mjs disk-policy.mjs critical-alerts.mjs alert-transports.mjs standalone-auth.mjs standalone-store.mjs cloud-sync.mjs forensics.mjs archive-offload.mjs read-only-telemetry.py oracle-api-ssl-probe.py oracle-inspector-snmp.py standalone-license.mjs control-panel.mjs panel.html panel.js panel.css /app/
RUN mkdir -p /data && chown node:node /data
USER node
ENV LOG_DATA_DIR=/data LOG_PRESERVE_UNVERIFIED=1
CMD ["node","/app/agent.mjs"]

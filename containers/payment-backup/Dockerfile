# ARM64 image built with buildx; no credentials are included at build time.
FROM cloudflare/cloudflared:2026.12.2 AS tunnel
FROM python:3.12-alpine
COPY --from=tunnel /usr/local/bin/cloudflared /usr/local/bin/cloudflared
COPY agent.py /opt/jupiter/agent.py
ENV PYTHONUNBUFFERED=1
ENTRYPOINT ["python3", "/opt/jupiter/agent.py"]

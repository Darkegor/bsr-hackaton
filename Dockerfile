FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
WORKDIR /app
COPY --chown=node:node backend ./backend
COPY --chown=node:node frontend ./frontend
COPY --chown=node:node datasets ./datasets
RUN install -d -o node -g node /app/data
USER node
ENV GUARDIAN_BIND=0.0.0.0 GUARDIAN_PORT=8787 GUARDIAN_DATA=/app/data
EXPOSE 8787
HEALTHCHECK --interval=10s --timeout=4s --retries=5 CMD node -e "fetch('http://127.0.0.1:8787/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "backend/server.mjs"]

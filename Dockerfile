FROM node:24-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production NAVAL_PORT=8766

COPY index.html style.css server.mjs main.mjs rooms.mjs rules.mjs sound.mjs ./
COPY vendor/ ./vendor/

USER node
EXPOSE 8766
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.NAVAL_PORT + '/').then(r => { if (!r.ok) process.exitCode = 1 }).catch(() => { process.exitCode = 1 })"]
CMD ["node", "server.mjs"]

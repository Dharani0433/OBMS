# OBMS Backend Production Container
# Compatible with Cloud Run (Blaze), Render Docker, Railway, Fly.io, or local container runtime.
FROM node:20-alpine

WORKDIR /app

ENV NODE_ENV=production \
    PORT=5000

# Install production dependencies only
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Copy backend source and operational scripts
COPY src ./src
COPY scripts ./scripts

# Run as unprivileged user
RUN chown -R node:node /app
USER node

EXPOSE 5000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 5000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/app.js"]

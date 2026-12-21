FROM node:24-bookworm-slim
WORKDIR /app
COPY --chown=node:node server.js package.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node public ./public
RUN mkdir /app/data && chown node:node /app/data
USER node
CMD ["node","server.js"]

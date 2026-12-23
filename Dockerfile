FROM node:24-bookworm-slim
WORKDIR /app
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --chown=node:node src ./src
USER node
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
CMD ["npm", "start"]

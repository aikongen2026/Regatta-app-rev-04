FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.mjs courseimage.mjs ./
COPY public ./public
COPY test ./test
RUN npm test
ENV PORT=8787
EXPOSE 8787
CMD ["node", "server.mjs"]

FROM node:24-slim
WORKDIR /app
COPY server/package*.json server/
COPY web/package*.json web/
RUN npm --prefix server ci && npm --prefix web ci
COPY . .
RUN npm --prefix web run build
ENV PORT=4000
EXPOSE 4000
CMD ["npm", "--prefix", "server", "start"]

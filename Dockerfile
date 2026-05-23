# 1. Usamos una imagen oficial de Node.js ligera pero con herramientas de compilación
FROM node:20-slim AS builder

# 2. Instalar herramientas necesarias para compilar better-sqlite3 (C++)
RUN apt-get update && apt-get install -y \
    python3 \
    make \
    g++ \
    && rm -rf /var/lib/apt/lists/*

# 3. Definir el directorio de trabajo dentro del contenedor
WORKDIR /usr/src/app

# 4. Copiar solo los archivos de configuración de dependencias
COPY package*.json ./

# 5. Instalar las dependencias de producción (compilará better-sqlite3 para Linux)
RUN npm ci --only=production

# 6. Etapa final de ejecución para reducir el tamaño de la imagen al máximo
FROM node:20-slim

WORKDIR /usr/src/app

# 7. Copiar las dependencias ya compiladas y el código fuente desde la etapa anterior
COPY --from=builder /usr/src/app/node_modules ./node_modules
COPY --from=builder /usr/src/app/package*.json ./
COPY app.js ./

# 8. Exponer el puerto en el que escucha tu API de Express
EXPOSE 3000

# 9. Comando para ejecutar la aplicación en el contenedor
CMD ["node", "app.js"]
FROM node:20-alpine
WORKDIR /app

# 设置国内镜像源加速
RUN npm config set registry https://registry.npmmirror.com

# 拷贝依赖并安装
COPY package.json ./
RUN npm install

# 拷贝剩余源码
COPY . .

EXPOSE 3000
CMD ["node", "server.js"]
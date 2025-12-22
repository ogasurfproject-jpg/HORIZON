FROM node:18

WORKDIR /app

COPY package*.json ./
RUN npm install

COPY . .

EXPOSE 5601

CMD ["npm", "run", "dev", "--", "--port", "5601", "--host"]

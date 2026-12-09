FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
ENV PYTHONUNBUFFERED=1
EXPOSE 5050
# config.yaml and .env are mounted at run time (see docker-compose.yml)
ENV PROMPTME_HOST=0.0.0.0
CMD ["python", "app.py"]

# XRules model service (scikit-learn, HTTP :4600): trains and scores models. It keeps nothing; models live in the database.
# It has no sign-in of its own, so only the backend may reach it. Build it from the root of the repository:
#   docker build -f deploy/docker/ml.Dockerfile -t xrules/ml .
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
RUN apt-get update && apt-get install -y --no-install-recommends tini tzdata && rm -rf /var/lib/apt/lists/* \
 && groupadd -r -g 10001 app && useradd -r -u 10001 -g app app
WORKDIR /app
COPY apps/xrules-ml/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY --chown=10001:10001 apps/xrules-ml/*.py ./
USER 10001:10001

HEALTHCHECK --interval=30s --timeout=6s --start-period=30s --retries=3 \
  CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:4600/health', timeout=5)"]

EXPOSE 4600
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "4600", "--workers", "2"]

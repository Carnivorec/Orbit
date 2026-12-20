# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS web
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM python:3.13-slim-trixie AS build
COPY --from=ghcr.io/astral-sh/uv:0.9.18 /uv /uvx /bin/
ENV UV_PYTHON_DOWNLOADS=never \
    UV_LINK_MODE=copy \
    UV_COMPILE_BYTECODE=1
WORKDIR /app
COPY pyproject.toml uv.lock README.md ./
RUN uv sync --locked --no-dev --no-install-project
COPY src/ ./src/
RUN uv build --wheel --out-dir /tmp/dist

FROM python:3.13-slim-trixie
COPY --from=ghcr.io/astral-sh/uv:0.9.18 /uv /bin/
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       ca-certificates tzdata chromium xvfb fonts-noto-cjk \
       libgtk-3-0 libdbus-glib-1-2 libxt6 libx11-xcb1 libasound2t64 libnss3 libxss1 libgbm1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=build /app/.venv /app/.venv

ENV PATH=/app/.venv/bin:$PATH \
    TZ=Asia/Shanghai \
    ORBIT_CHROMIUM_PATH=/usr/bin/chromium \
    ORBIT_CONFIG=/config/config.yaml \
    ORBIT_WEB_DIR=/app/web \
    PYTHONUNBUFFERED=1

# 预拉取 Camoufox 浏览器内核进镜像（置于应用代码层之前，后续代码/UI 更新不触发重拉）
RUN python -m camoufox fetch

COPY --from=build /tmp/dist/*.whl /tmp/dist/
RUN uv pip install --python /app/.venv/bin/python --no-deps --no-index /tmp/dist/*.whl \
    && rm -rf /tmp/dist
COPY --from=web /app/web/dist /app/web
COPY tasks/ /app/builtin-tasks/

EXPOSE 18780
ENTRYPOINT ["orbit"]
CMD ["serve"]

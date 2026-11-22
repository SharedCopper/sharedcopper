# Headless browsers for the Web Worker test (core-harness/test/browser). Built and tagged by
# scripts/lib/common.sh. Playwright 1.64.1 (2026-10-14); the npm package matches the image.
FROM mcr.microsoft.com/playwright:v1.64.1-noble@sha256:2f05f8a734509a7b3f26a912639488ee08f58a7b292d14d62271bcff9038768f
RUN mkdir -p /opt/pw && cd /opt/pw && npm init -y >/dev/null && npm install --no-fund --no-audit playwright@1.64.1

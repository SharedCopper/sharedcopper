# The autorouting tests (scripts/autoroute-test.sh): the Playwright image (docker/playwright.Dockerfile)
# with the JRE Freerouting runs on, so the server, its Freerouting, headless browsers and the CLI run
# in one container. The JRE is freerouting.lock's TEMURIN_IMAGE (scripts/autoroute-test.sh checks).
FROM eclipse-temurin:25-jre@sha256:4ed132f6832e9804b123e89a849a7b4502756ae64a4ee08ebab939d9d5d0a9fa AS jre
FROM mcr.microsoft.com/playwright:v1.64.1-noble@sha256:2f05f8a734509a7b3f26a912639488ee08f58a7b292d14d62271bcff9038768f
RUN mkdir -p /opt/pw && cd /opt/pw && npm init -y >/dev/null && npm install --no-fund --no-audit playwright@1.64.1
COPY --from=jre /opt/java/openjdk /opt/java/openjdk
ENV JAVA=/opt/java/openjdk/bin/java

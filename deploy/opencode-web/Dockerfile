# Runs the official `opencode web` binary inside a container. The host's nginx
# proxies to it and strips the restrictive Content-Security-Policy header so
# the UI is allowed to connect to remote sandbox servers.
FROM debian:bookworm-slim

ARG OPENCODE_VERSION=1.14.33

RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*

# anomalyco/opencode is where the v1.14.x releases now live (the sst/opencode
# release feed redirects there).
RUN curl -fsSL -o /tmp/opencode.tar.gz \
        "https://github.com/anomalyco/opencode/releases/download/v${OPENCODE_VERSION}/opencode-linux-x64.tar.gz" \
    && tar -xzf /tmp/opencode.tar.gz -C /usr/local/bin \
    && chmod +x /usr/local/bin/opencode \
    && rm /tmp/opencode.tar.gz

RUN useradd -m -s /bin/bash opencode
USER opencode
WORKDIR /home/opencode

EXPOSE 4096
# 0.0.0.0 inside the container so the host's nginx can reach it.
ENTRYPOINT ["opencode", "web", "--hostname", "0.0.0.0", "--port", "4096"]

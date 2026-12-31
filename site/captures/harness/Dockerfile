# Capture box: real Claude Code in Linux so sample paths read /work/checkout and /home/dev, run with
# --network none so nothing leaves it. Built once with the network; captures run without one.
FROM node:26.15.1-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends tmux curl ca-certificates && rm -rf /var/lib/apt/lists/*
RUN npm install -g @anthropic-ai/claude-code@2.1.354 && claude --version
RUN useradd -m -d /home/dev -s /bin/bash dev && mkdir -p /work && chown dev /work
USER dev
WORKDIR /home/dev
ENV LANG=C.UTF-8 TZ=UTC

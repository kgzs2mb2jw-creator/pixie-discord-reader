FROM node:22-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee
ARG CODEX_VERSION=0.169.0
RUN apt-get update && apt-get install -y --no-install-recommends python3 ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && npm install --global @openai/codex@${CODEX_VERSION} \
    && npm cache clean --force
COPY bridge.py proxy.py verify.py archive.py compare_csv_latest.py ticket_stats.py input_set.py corpus_scan.py x_archive.py community_stats.py community_audit.py contributor_inventory.py retention_profiles.py profile_source_check.py topic_trends.py question_trends.py x_context.py integrated_check.py community_research.py /opt/pixie/
COPY AGENTS.md /work/AGENTS.md
RUN mkdir -p /home/node/.codex /input /reports /broker && chown node:node /home/node/.codex /broker
ENV HOME=/home/node CODEX_HOME=/home/node/.codex PYTHONDONTWRITEBYTECODE=1
WORKDIR /work
USER node
ENTRYPOINT ["python3", "/opt/pixie/bridge.py"]
CMD ["codex", "--version"]

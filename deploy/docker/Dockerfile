FROM debian:bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --chmod=0755 output/botkeep-linux-amd64/tako-hub /app/tako-hub
EXPOSE 8088
ENTRYPOINT ["/app/tako-hub", "--listen", "0.0.0.0:8088", "--db", "/data/hub.sqlite"]

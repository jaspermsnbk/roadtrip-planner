# Photon from komoot's release jar; komoot's README offers no container image.
FROM eclipse-temurin:21-jre
RUN apt-get update \
  && apt-get install -y --no-install-recommends bzip2 ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*
ADD --checksum=sha256:a89707c0045e4807b2a1180e132e68e108d998709f48b6c94b98a6e281f571a5 \
  https://github.com/komoot/photon/releases/download/1.3.0/photon-1.3.0.jar /photon/photon.jar
COPY --chmod=755 deploy/photon-entrypoint.sh /photon/entrypoint.sh
ENTRYPOINT ["/photon/entrypoint.sh"]

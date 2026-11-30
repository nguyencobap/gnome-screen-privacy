ARG BASE_IMAGE=ubuntu:26.04@sha256:d66b366dac61b575bee2aef07e9c26e8070096fbe84a3d4d3eb0da069b5d76db
FROM ${BASE_IMAGE}

ARG UBUNTU_ARCHIVED=false
RUN if [ "$UBUNTU_ARCHIVED" = true ]; then \
    sed -i 's|http://archive.ubuntu.com/ubuntu|http://old-releases.ubuntu.com/ubuntu|g; s|http://security.ubuntu.com/ubuntu|http://old-releases.ubuntu.com/ubuntu|g' /etc/apt/sources.list.d/ubuntu.sources; \
    fi

RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    ca-certificates dbus-x11 gjs gnome-shell libegl-mesa0 libgl1-mesa-dri \
    make python3-gi curl jq xdg-desktop-portal \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 1001 tester

# This container has no logind; do not advertise an empty systemd seats directory.
RUN if [ -d /run/systemd/seats ]; then rmdir /run/systemd/seats; fi

COPY --chown=tester:tester . /workspace
WORKDIR /workspace
ENV LIBGL_ALWAYS_SOFTWARE=1
CMD ["sh", "-c", "mkdir -p /run/dbus && dbus-daemon --system --fork --nopidfile && exec runuser -u tester -- make ci"]

# Command Center — On-Demand Isolated Desktop Base Image
# Debian Bookworm base avoids Ubuntu snap Chromium issues while keeping image size modest.
FROM debian:bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    DISPLAY=:1 \
    VNC_PORT=6901 \
    CDP_PORT=9222 \
    SCREEN_WIDTH=1280 \
    SCREEN_HEIGHT=800 \
    HOME=/home/agent

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      wget \
      jq \
      git \
      procps \
      dbus-x11 \
      openbox \
      tint2 \
      x11-utils \
      xdotool \
      scrot \
      xclip \
      wmctrl \
      socat \
      xdg-utils \
      chromium \
      xfce4-terminal \
      pcmanfm \
      mousepad \
      evince \
      ristretto \
      feh \
      libreoffice-writer \
      libreoffice-calc \
      libreoffice-impress \
      poppler-utils \
      qpdf \
      iputils-ping \
      dnsutils \
      netcat-openbsd \
      zip \
      unzip \
      file \
      less \
      nano \
      vim \
      nodejs \
      npm \
      ffmpeg \
      python3 \
      python3-pip \
      python3-venv \
      python3-xdg \
      fonts-dejavu-core \
      fonts-liberation \
      fonts-noto-color-emoji \
      fonts-wqy-zenhei \
      tigervnc-standalone-server \
      tigervnc-common \
      websockify \
      novnc \
    && rm -rf /var/lib/apt/lists/*

# Install KasmVNC (web-native high-FPS display server) for Bookworm; fall back cleanly to TigerVNC+websockify if unavailable.
ARG KASMVNC_VERSION=1.3.3
RUN ARCH="$(dpkg --print-architecture)" \
    && URL="https://github.com/kasmtech/KasmVNC/releases/download/v${KASMVNC_VERSION}/kasmvncserver_bookworm_${KASMVNC_VERSION}_${ARCH}.deb" \
    && if curl -fsSL -o /tmp/kasmvnc.deb "${URL}"; then \
         apt-get update && apt-get install -y --no-install-recommends /tmp/kasmvnc.deb || true; \
         rm -f /tmp/kasmvnc.deb; \
         rm -rf /var/lib/apt/lists/*; \
       else \
         echo "KasmVNC download unavailable for ${ARCH}; using TigerVNC + websockify fallback."; \
       fi

# Create non-root agent user (uid=1000, gid=1000) and pre-create X11/Openbox/tint2 dirs
RUN groupadd -g 1000 agent \
    && useradd -m -u 1000 -g 1000 -s /bin/bash -d /home/agent agent \
    && mkdir -p /home/agent/Desktop /home/agent/Documents /home/agent/Downloads /home/agent/.config/openbox /home/agent/.config/tint2 /home/agent/.config/chromium-profile /home/agent/.vnc /etc/xdg/tint2 \
    && chown -R agent:agent /home/agent \
    && mkdir -p /tmp/.X11-unix && chmod 1777 /tmp/.X11-unix \
    && mkdir -p /var/lib/openbox && ([ -f /var/lib/openbox/debian-menu.xml ] || printf '<openbox_menu/>\n' > /var/lib/openbox/debian-menu.xml)

COPY tint2rc /etc/xdg/tint2/tint2rc
COPY mimeapps.list /etc/xdg/mimeapps.list
COPY openbox-autostart /etc/xdg/openbox/autostart
COPY entrypoint.sh /usr/local/bin/cc-desktop-entrypoint.sh
RUN cp /etc/xdg/tint2/tint2rc /home/agent/.config/tint2/tint2rc \
    && cp /etc/xdg/mimeapps.list /home/agent/.config/mimeapps.list \
    && chown agent:agent /home/agent/.config/tint2/tint2rc /home/agent/.config/mimeapps.list \
    && printf '#!/bin/sh\nexec /usr/bin/libreoffice --norestore --nologo "$@"\n' > /usr/local/bin/libreoffice \
    && chmod +x /usr/local/bin/libreoffice \
    && for f in /usr/share/applications/libreoffice-*.desktop; do \
         [ -f "$f" ] && sed -i 's|^Exec=libreoffice |Exec=libreoffice --norestore --nologo |g' "$f" || true; \
       done \
    && chmod +x /etc/xdg/openbox/autostart /usr/local/bin/cc-desktop-entrypoint.sh

USER agent
WORKDIR /home/agent

EXPOSE 6901 9222

ENTRYPOINT ["/usr/local/bin/cc-desktop-entrypoint.sh"]

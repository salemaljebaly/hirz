# Machines of an office, for the tests of accounts: a domain like those of
# Windows, made by Samba; a server with SSH; and a desktop that FreeRDP shows over RDP.
FROM ubuntu:24.04
RUN --mount=type=secret,id=ca,target=/ca.pem,mode=0444 \
  if [ -f /ca.pem ]; then \
    echo 'Acquire::https::CaInfo "/ca.pem";' > /etc/apt/apt.conf.d/99-ca && \
    sed -i 's|http://security|http://archive|; s|http://|https://|' /etc/apt/sources.list.d/ubuntu.sources; \
  fi && \
  apt-get update && \
  apt-get install -y --no-install-recommends \
    samba samba-ad-dc samba-ad-provision samba-dsdb-modules samba-vfs-modules winbind \
    ldb-tools openssh-server sudo \
    freerdp3-shadow-x11 winpr3-utils xvfb xterm x11-utils x11-xserver-utils xdotool fonts-dejavu-core && \
  rm -rf /var/lib/apt/lists/* /etc/samba/smb.conf && mkdir -p /run/sshd
COPY domain.sh server.sh desktop.sh /

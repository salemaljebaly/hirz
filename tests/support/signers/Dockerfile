# What others sign software with, as a Linux system brings it. Wine loads the module for Windows.
FROM ubuntu:26.04
RUN --mount=type=secret,id=ca,target=/ca.pem,mode=0444 \
  if [ -f /ca.pem ]; then \
    echo 'Acquire::https::CaInfo "/ca.pem";' > /etc/apt/apt.conf.d/99-ca && \
    sed -i 's|http://security|http://archive|; s|http://|https://|' /etc/apt/sources.list.d/ubuntu.sources; \
  fi && \
  apt-get update && \
  DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    default-jdk-headless git gnupg gnutls-bin libengine-pkcs11-openssl opensc openssl osslsigncode \
    pkcs11-provider rpm wine64 zip && \
  rm -rf /var/lib/apt/lists/*

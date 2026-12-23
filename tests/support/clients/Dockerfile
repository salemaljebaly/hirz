# Programs from Ubuntu that fetch certificates, for the tests of our doors.
FROM ubuntu:24.04
RUN --mount=type=secret,id=ca,target=/ca.pem,mode=0444 \
  if [ -f /ca.pem ]; then \
    echo 'Acquire::https::CaInfo "/ca.pem";' > /etc/apt/apt.conf.d/99-ca && \
    sed -i 's|http://security|http://archive|; s|http://|https://|' /etc/apt/sources.list.d/ubuntu.sources; \
  fi && \
  apt-get update && \
  apt-get install -y --no-install-recommends \
    certmonger dbus libstrongswan-extra-plugins libstrongswan-standard-plugins openssl python3-cepces strongswan-pki && \
  rm -rf /var/lib/apt/lists/*
# Without this line cepces 0.3.7 stops before it asks anybody. Its authors forgot it, and later versions have it.
RUN sed -i 's/^class AnonymousAuthentication(Authentication):/&\n    clientcertificate = None\n/' \
  /usr/lib/python3/dist-packages/cepces/soap/auth.py

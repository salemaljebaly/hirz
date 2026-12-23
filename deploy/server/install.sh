#!/bin/sh
# Puts Hirz on a Linux server of yours, with a certificate and a backup every night:
#
#   curl -fsSL https://github.com/salemaljebaly/hirz/releases/latest/download/install.sh | sudo sh
#
# What it does: it installs Docker when there is none, puts its files into
# /opt/hirz and one command into /usr/local/bin/hirz-server, and starts. Run
# again, it brings the server to this version and keeps every setting.
#
#   --domain NAME        a domain that points at this server. Without one the address itself gets a certificate
#   --address IP         the public address, when the server cannot see it itself
#   --backups-to URL     copy each backup there: s3://bucket, gs://bucket or https://account.blob.core.windows.net/container
#   --root-key-at URL    keep the root key there, and take it from there: aws:/name, gcp:projects/p/secrets/name
#                        or https://my-vault.vault.azure.net/secrets/name
#   --region NAME        the region of both, on AWS
#   --restore            start with the newest backup that is there, if there is one
#   --set NAME=VALUE     any setting, such as SMTP_URL
set -eu
umask 022

# Both are written here when a version is released.
version=@VERSION@
files_sha256=@SHA256@
releases=${HIRZ_RELEASES:-https://github.com/salemaljebaly/hirz/releases/download/v$version}
images=${HIRZ_IMAGES:-ghcr.io/salemaljebaly/hirz}
home=/opt/hirz

say() { printf '%s\n' "$*"; }
stop() { printf '%s\n' "$*" >&2; exit 1; }

domain='' address='' backups_to='' root_key_at='' region='' restore='' settings=''
while [ $# -gt 0 ]; do
  case $1 in
    --domain) domain=$2; shift ;;
    --address) address=$2; shift ;;
    --backups-to) backups_to=$2; shift ;;
    --root-key-at) root_key_at=$2; shift ;;
    --region) region=$2; shift ;;
    --restore) restore=1 ;;
    --set)
      settings="$settings$2
"
      shift
      ;;
    *) stop "$1 is not an option. See the first lines of this file." ;;
  esac
  shift
done

[ "$(id -u)" = 0 ] || stop "Run this as root, with sudo."
[ "$(uname -s)" = Linux ] || stop "This needs a Linux server. On your own machine, use Docker Compose."
case $(uname -m) in x86_64 | aarch64) ;; *) stop "There are images for x86_64 and arm64 only. This is $(uname -m)." ;; esac
command -v systemctl >/dev/null || stop "This needs a system with systemd."
command -v curl >/dev/null || stop "This needs curl."
memory=$(awk '/^MemTotal/ { print int($2 / 1024) }' /proc/meminfo)
[ "$memory" -ge 900 ] || stop "Hirz needs 1 GB of memory, better 2. This server has $memory MB."

# A first start that was cut off begins again. After that, what is there is kept.
fresh=1
[ ! -f $home/started ] || fresh=''

# The address people reach this server at. It is not asked from anybody outside.
is_public() {
  case $1 in
    '' | *[!0-9.]* | 10.* | 127.* | 169.254.* | 192.168.* | 172.1[6-9].* | 172.2[0-9].* | 172.3[01].*) return 1 ;;
    100.6[4-9].* | 100.[7-9][0-9].* | 100.1[01][0-9].* | 100.12[0-7].*) return 1 ;;
  esac
}
ask() { curl -fs --noproxy '*' --connect-timeout 1 --max-time 2 "$@" 2>/dev/null || true; }
find_address() {
  found=$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p')
  is_public "$found" && return
  # At a cloud the machine has a private address, and the cloud tells the public one.
  token=$(ask -X PUT -H 'x-aws-ec2-metadata-token-ttl-seconds: 60' http://169.254.169.254/latest/api/token)
  found=$(ask -H "x-aws-ec2-metadata-token: $token" http://169.254.169.254/latest/meta-data/public-ipv4)
  is_public "$found" && return
  found=$(ask -H 'metadata-flavor: Google' \
    http://169.254.169.254/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip)
  is_public "$found" && return
  found=''
}
if [ "$fresh" ] && [ -z "$domain" ]; then
  if [ -z "$address" ]; then
    find_address
    address=$found
  fi
  [ "$address" ] || stop "This server does not know its public address. Give --domain or --address."
fi
if [ ! -f $home/.env ] && command -v ss >/dev/null; then
  taken=$(ss -Hltn '( sport = :80 or sport = :443 )' | awk '{ print $4 }' | sed 's/.*://' | sort -u | tr '\n' ' ')
  [ -z "$taken" ] || stop "Something listens on port ${taken}already. Hirz needs 80 and 443."
fi

# Docker, from the packages of the system, which keeps them up to date.
newer() { [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | head -n 1)" = "$1" ]; }
if ! docker compose version >/dev/null 2>&1; then
  if apt-cache show docker-compose-v2 >/dev/null 2>&1 || { command -v apt-get >/dev/null && apt-get update -qq &&
    apt-cache show docker-compose-v2 >/dev/null 2>&1; }; then
    say "Installing Docker…"
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker.io docker-compose-v2 >/dev/null
  else
    stop "Install Docker with its Compose plugin first: https://docs.docker.com/engine/install"
  fi
fi
systemctl enable --now docker >/dev/null 2>&1 || stop "Docker does not start: journalctl -u docker"
newer 2.24 "$(docker compose version --short | sed 's/^v//')" || stop "Docker Compose has to be 2.24 or newer."

say "Getting Hirz $version…"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
curl -fsSL "$releases/hirz-server.tar.gz" -o "$work/files.tar.gz" || stop "$releases cannot be reached."
echo "$files_sha256  $work/files.tar.gz" | sha256sum -c --status || stop "The files are not the ones of version $version."
mkdir -p "$work/files" $home
chmod 700 $home
tar -xzf "$work/files.tar.gz" -C "$work/files" --no-same-owner

if [ "$fresh" ]; then
  code=${HIRZ_SETUP_CODE:-$(head -c 16 /dev/urandom | od -An -v -tx1 | tr -d ' \n')}
  (
    umask 077
    cat >$home/.env.new <<END
# The settings of this server. After a change: hirz-server start
HIRZ_IMAGES=$images
HIRZ_VERSION=$version
HIRZ_DOMAIN=${domain:-$address}
HIRZ_URL=https://${domain:-$address}
HIRZ_CERTIFICATE=$([ "$domain" ] && echo domain || echo address)
HIRZ_SETUP_CODE=$code
COMPOSE_PROFILES=https
HIRZ_BACKUPS=$home/backups
HIRZ_KEEP_BACKUPS=14
END
    [ -z "$backups_to" ] || echo "HIRZ_BACKUPS_TO=$backups_to" >>$home/.env.new
    [ -z "$root_key_at" ] || echo "HIRZ_ROOT_KEY_AT=$root_key_at" >>$home/.env.new
    [ -z "$region" ] || echo "AWS_REGION=$region" >>$home/.env.new
    mv $home/.env.new $home/.env
  )
fi

# From here on it is the command of the version that was just brought.
export HIRZ_NEW_FILES="$work/files" HIRZ_NEW_VERSION="$version" HIRZ_NEW_IMAGES="$images"
if [ "$fresh" ]; then
  HIRZ_NEW_SETTINGS="$settings" sh "$work/files/hirz-server" first-start ${restore:+--restore}
else
  sh "$work/files/hirz-server" take-over
fi

#!/bin/sh
# Hirz on one server in your project of Google Cloud, with a certificate and a backup every night.
# Made for Cloud Shell, where everything it needs is there:
#
#   sh deploy/google-cloud/hirz.sh up
#   sh deploy/google-cloud/hirz.sh remove
#
# `up` can be run again: what is there stays, and what is missing is made. When there are backups of
# an earlier server, the new one goes on from the newest.
#
#   --domain NAME    a domain of yours. Without one the server has its address as its name
#   --zone NAME      where the server is, europe-west1-b if you do not say
#   --size NAME      e2-small, with 2 GB of memory, is enough for a team
#   --project ID     when it is not the one that is chosen in Cloud Shell
set -eu
what=${1:-}
[ $# = 0 ] || shift
domain='' zone=europe-west1-b size=e2-small project=''
while [ $# -gt 0 ]; do
  case $1 in
    --domain) domain=$2 ;;
    --zone) zone=$2 ;;
    --size) size=$2 ;;
    --project) project=$2 ;;
    *) echo "$1 is not an option. See the first lines of this file." >&2; exit 2 ;;
  esac
  shift 2
done
say() { printf '%s\n' "$*"; }
stop() { printf '%s\n' "$*" >&2; exit 1; }
[ "$project" ] || project=$(gcloud config get-value project 2>/dev/null)
[ "$project" ] || stop "Choose a project first: gcloud config set project ID"
region=${zone%-*}
bucket=hirz-backups-$project
said=$(mktemp)
trap 'rm -f "$said" "${script:-}"' EXIT
person=hirz@$project.iam.gserviceaccount.com
g() { gcloud --quiet --project "$project" "$@"; }
# The same, and what it says is shown only when it fails.
make() {
  g "$@" >"$said" 2>&1 || { cat "$said" >&2; exit 1; }
}
# Whether something exists already.
there() { g "$@" >/dev/null 2>&1; }

up() {
  say "Preparing the project…"
  make services enable compute.googleapis.com secretmanager.googleapis.com storage.googleapis.com iam.googleapis.com

  # What stays when the server goes. Nobody can read a backup without the root key, which is not beside them.
  # Deleted backups can still be brought back for 30 days, also when somebody broke into the server.
  there storage buckets describe "gs://$bucket" ||
    make storage buckets create "gs://$bucket" --location "$region" --uniform-bucket-level-access \
      --public-access-prevention --soft-delete-duration 30d
  there secrets describe hirz-root-key || make secrets create hirz-root-key --replication-policy automatic

  there iam service-accounts describe "$person" || make iam service-accounts create hirz --display-name "The server of Hirz"
  # A new account is not known everywhere at once.
  again g storage buckets add-iam-policy-binding "gs://$bucket" --member "serviceAccount:$person" --role roles/storage.objectAdmin
  for role in secretAccessor secretVersionAdder; do
    again g secrets add-iam-policy-binding hirz-root-key --member "serviceAccount:$person" --role "roles/secretmanager.$role"
  done

  say "Making the network…"
  there compute networks describe hirz || make compute networks create hirz --subnet-mode custom
  there compute networks subnets describe hirz --region "$region" ||
    make compute networks subnets create hirz --network hirz --region "$region" --range 10.77.0.0/28
  there compute firewall-rules describe hirz-door ||
    make compute firewall-rules create hirz-door --network hirz --allow tcp:80,tcp:443,udp:443
  # Only through Google, which asks who you are: gcloud compute ssh hirz --tunnel-through-iap
  there compute firewall-rules describe hirz-command-line ||
    make compute firewall-rules create hirz-command-line --network hirz --allow tcp:22 --source-ranges 35.235.240.0/20
  there compute addresses describe hirz --region "$region" || make compute addresses create hirz --region "$region"
  address=$(g compute addresses describe hirz --region "$region" --format 'value(address)')

  if there compute instances describe hirz --zone "$zone"; then
    say "The server is there already: https://${domain:-$address}"
    return
  fi
  say "Making the server…"
  code=$(head -c 16 /dev/urandom | od -An -v -tx1 | tr -d ' \n')
  if [ "$domain" ]; then named="--domain $domain"; else named="--address $address"; fi
  script=$(mktemp)
  cat >"$script" <<END
#!/bin/sh
# Google runs this at every start, and only the first one installs.
[ ! -f /opt/hirz/started ] || exit 0
cd /root
curl -fsSL --retry 10 --retry-all-errors -o install.sh https://github.com/salemaljebaly/hirz/releases/latest/download/install.sh &&
  HIRZ_SETUP_CODE=$code sh install.sh $named --restore --backups-to gs://$bucket --root-key-at gcp:projects/$project/secrets/hirz-root-key
END
  make compute instances create hirz --zone "$zone" --machine-type "$size" \
    --image-family ubuntu-2604-lts-amd64 --image-project ubuntu-os-cloud \
    --boot-disk-size 20GB --boot-disk-type pd-balanced --shielded-secure-boot \
    --network-interface "subnet=hirz,address=$address" \
    --service-account "$person" --scopes cloud-platform \
    --metadata-from-file "startup-script=$script"

  say "Installing. This takes about three minutes…"
  tries=0
  # The certificate for the name is checked too, so an answer here is what a browser gets.
  until curl -fs --max-time 5 -o /dev/null "https://${domain:-$address}/sign-in"; do
    tries=$((tries + 1))
    if [ $tries -ge "${HIRZ_TRIES:-120}" ]; then
      [ -z "$domain" ] || stop "Point $domain at $address. The certificate comes a moment after that, and then this opens: https://$domain/sign-up#setup=$code"
      g compute instances get-serial-port-output hirz --zone "$zone" 2>/dev/null | grep startup-script | tail -n 10 >&2
      stop "The server does not answer. Above is what it said last."
    fi
    sleep 5
  done
  say "" "Hirz runs. On a new server, make the first account here, it runs the server:" "" "  https://${domain:-$address}/sign-up#setup=$code"
  say "" "Its backups are in gs://$bucket, and the root key for them is in the secret hirz-root-key."
}
again() {
  tries=0
  until "$@" >/dev/null 2>&1; do
    tries=$((tries + 1))
    [ $tries -lt 12 ] || { "$@" >/dev/null; return; }
    sleep 5
  done
}

remove() {
  if there compute instances describe hirz --zone "$zone"; then
    say "Stopping the server. It makes a last backup…"
    make compute instances stop hirz --zone "$zone"
    make compute instances delete hirz --zone "$zone"
  fi
  say "Taking the rest away…"
  ! there compute addresses describe hirz --region "$region" || make compute addresses delete hirz --region "$region"
  for rule in hirz-door hirz-command-line; do
    ! there compute firewall-rules describe $rule || make compute firewall-rules delete $rule
  done
  ! there compute networks subnets describe hirz --region "$region" || make compute networks subnets delete hirz --region "$region"
  ! there compute networks describe hirz || make compute networks delete hirz
  ! there iam service-accounts describe "$person" || make iam service-accounts delete "$person"
  say "" "The server is gone. These stay, and a new server goes on from them:" "" "  gs://$bucket" "  the secret hirz-root-key"
  say "" "To delete them too, for ever:" "" "  gcloud storage rm --recursive gs://$bucket" "  gcloud secrets delete hirz-root-key"
}

case $what in
  up) up ;;
  remove) remove ;;
  *) sed -n '2,/^set/p' "$0" | sed '$d; s/^# \{0,1\}//' >&2; exit 2 ;;
esac

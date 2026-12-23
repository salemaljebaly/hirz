set -e
# The files of a container keep no rights of Windows, so they are written beside them.
samba-tool domain provision --realm=CORP.TEST --domain=CORP --server-role=dc --dns-backend=SAMBA_INTERNAL \
  --adminpass="$PASSWORD" --option="vfs objects=acl_xattr xattr_tdb" \
  --option="acl_xattr:ignore system acls=yes" > /tmp/provision.log 2>&1 || { cat /tmp/provision.log; exit 1; }
# Active Directory takes a new password only over TLS.
tls=/var/lib/samba/private/tls
mkdir -p $tls
(umask 077; echo "$KEY" > $tls/key.pem)
echo "$CERTIFICATE" > $tls/cert.pem
echo "$AUTHORITY" > $tls/ca.pem
samba-tool domain passwordsettings set --min-pwd-age=0 --history-length=0 > /dev/null
exec samba --foreground --no-process-group

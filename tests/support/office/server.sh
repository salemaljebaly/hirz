set -e
# Whoever looks after the machine, and may do so as root.
useradd -m -s /bin/bash -c "Looks after it" keeper
echo "keeper:$PASSWORD" | chpasswd
echo 'keeper ALL=(ALL) NOPASSWD: ALL' > /etc/sudoers.d/keeper
exec /usr/sbin/sshd -D -e

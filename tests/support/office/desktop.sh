set -e
# A desktop with one window, and a server that shows it to whoever knows the password.
Xvfb :1 -screen 0 1024x768x24 -nolisten tcp -noreset > /dev/null 2>&1 &
export DISPLAY=:1
until xdpyinfo > /dev/null 2>&1; do sleep 0.1; done
xterm -geometry 80x24+40+40 -fa DejaVuSansMono -fs 12 -bg white -fg black &
until xwininfo -root -tree | grep -q XTerm; do sleep 0.1; done
xsetroot -solid '#336699'
winpr-hash3 -u "$NAME" -p "$PASSWORD" ${DOMAIN:+-d "$DOMAIN"} -v 1 -f sam > /tmp/sam
exec freerdp-shadow-cli3 /port:3389 /sam-file:/tmp/sam +auth /sec:nla

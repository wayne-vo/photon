#!/usr/bin/env bash
# Richtet die automatischen Updates einmalig ein. Als root ausführen, mit dem Photon-Ordner
# (dort, wo deine docker-compose.yml liegt) als Argument:
#
#   curl -fsSL https://raw.githubusercontent.com/wayne-vo/photon/main/deploy/auto-update-einrichten.sh | bash -s /root/photon
#
# Danach prüft der Server jede Minute selbst, ob es auf GitHub einen neuen Stand gibt.
#   Status:     systemctl list-timers photon-update.timer
#   Protokoll:  journalctl -u photon-update -n 50
#   Von Hand:   bash /root/photon/auto-update.sh --force
#   Abschalten: systemctl disable --now photon-update.timer
set -euo pipefail
DIR="$(cd "${1:-$PWD}" && pwd)"
[ "$(id -u)" = 0 ] || { echo "Bitte als root ausführen."; exit 1; }
FOUND=""
for f in docker-compose.yml docker-compose.yaml compose.yml compose.yaml; do [ -f "$DIR/$f" ] && FOUND="$f" && break; done
[ -n "$FOUND" ] || { echo "In $DIR liegt keine docker-compose.yml."; exit 1; }
for cmd in git curl flock docker; do command -v "$cmd" >/dev/null || { echo "Es fehlt: $cmd (z. B. apt install $cmd)"; exit 1; }; done
docker compose version >/dev/null 2>&1 || { echo "Es fehlt das Docker-Compose-Plugin."; exit 1; }
SERVICE="${PHOTON_SERVICE:-photon}"
(cd "$DIR" && docker compose config --services | grep -qx "$SERVICE") || { echo "Der Dienst \"$SERVICE\" steht nicht in $DIR/docker-compose.yml (anderer Name? PHOTON_SERVICE=… davor setzen)."; exit 1; }

curl -fsSL https://raw.githubusercontent.com/wayne-vo/photon/main/deploy/auto-update.sh -o "$DIR/auto-update.sh"
chmod 755 "$DIR/auto-update.sh"

cat > /etc/systemd/system/photon-update.service <<UNIT
[Unit]
Description=Photon: neuen Stand von GitHub holen und einspielen
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=oneshot
WorkingDirectory=$DIR
Environment=PHOTON_SERVICE=$SERVICE
ExecStart=/usr/bin/env bash $DIR/auto-update.sh
TimeoutStartSec=20min
UNIT

cat > /etc/systemd/system/photon-update.timer <<'UNIT'
[Unit]
Description=Photon jede Minute auf Updates prüfen

[Timer]
OnBootSec=2min
OnUnitActiveSec=1min
AccuracySec=5s

[Install]
WantedBy=timers.target
UNIT

systemctl daemon-reload
systemctl enable --now photon-update.timer
echo "Fertig. Automatische Updates sind an:"
systemctl list-timers photon-update.timer --no-pager | head -3

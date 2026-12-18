#!/usr/bin/env bash
# Photon automatisch aktualisieren (läuft per systemd-Timer, siehe auto-update-einrichten.sh)
#
# Ablauf:
#  1. Fragt GitHub, auf welchem Commit "main" gerade steht (git ls-remote, ohne Klon).
#  2. Neu? Dann wartet es, bis GitHub das Image dazu gebaut hat (<Image aus der Compose-Datei>:sha-<commit>).
#     Schlägt der Build fehl, gibt es kein Image – dann bleibt einfach alles, wie es ist.
#  3. Holt das Image, gibt ihm das Etikett :latest und startet Photon mit der eigenen Compose-Datei neu.
#  4. Wird Photon nicht innerhalb von 4 Minuten "healthy", geht es automatisch auf das alte Image zurück.
#     Dieser Commit wird dann nicht noch einmal versucht (erst der nächste, oder von Hand mit --force).
#
# Unangetastet bleiben die Compose-Datei, data/ und alles andere im Ordner. Der Zustand liegt in .auto-update/.
#
# Aufruf von Hand:  bash auto-update.sh           (nur wenn es etwas Neues gibt)
#                   bash auto-update.sh --force   (aktuellen Stand von main auf jeden Fall einspielen)

main() {
  set -euo pipefail
  export GIT_TERMINAL_PROMPT=0   # nie nach Zugangsdaten fragen (z. B. wenn ein Repo-Name nicht existiert)
  local DIR REPO IMAGE SERVICE FORCE=0
  DIR="${PHOTON_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)}"
  REPO="${PHOTON_REPO:-wayne-vo/photon}"
  IMAGE="${PHOTON_IMAGE:-}"
  SERVICE="${PHOTON_SERVICE:-photon}"
  [ "${1:-}" = "--force" ] && FORCE=1
  cd "$DIR"

  # Image so nehmen, wie es in der eigenen Compose-Datei steht (ohne Etikett)
  if [ -z "$IMAGE" ]; then
    IMAGE=$(docker compose config --images "$SERVICE" 2>/dev/null | head -1 || true)
    IMAGE="${IMAGE%@*}"
    [[ "${IMAGE##*/}" == *:* ]] && IMAGE="${IMAGE%:*}"
    [ -n "$IMAGE" ] || IMAGE="ghcr.io/wayne-vo/photon"
  fi

  exec 9>"/tmp/photon-auto-update.lock"
  flock -n 9 || { log "Läuft schon – übersprungen"; return 0; }

  local STATE=.auto-update
  mkdir -p "$STATE"
  local NEW OLD SHORT
  NEW=$(git ls-remote "https://github.com/$REPO.git" refs/heads/main 2>/dev/null | cut -f1)
  [ -n "$NEW" ] || { log "GitHub nicht erreichbar – nächster Versuch beim nächsten Lauf"; return 0; }
  OLD=$(cat "$STATE/aktuell" 2>/dev/null || true)
  if [ "$OLD" = "$NEW" ] && [ "$FORCE" = 0 ]; then return 0; fi
  SHORT=${NEW:0:7}
  local OLDS=${OLD:0:7}
  [ -n "$OLDS" ] || OLDS="erster-lauf"
  if [ "$FORCE" = 0 ] && [ "$(cat "$STATE/fehlgeschlagen" 2>/dev/null)" = "$NEW" ]; then
    return 0   # dieser Stand ist schon einmal gescheitert
  fi

  if ! docker pull -q "$IMAGE:sha-$SHORT" >/dev/null 2>&1; then
    [ "$(cat "$STATE/wartet" 2>/dev/null)" = "$NEW" ] && return 0   # nur einmal ins Protokoll schreiben
    echo "$NEW" > "$STATE/wartet"
    log "Image für $SHORT gibt es (noch) nicht – GitHub baut vermutlich noch. Alter Stand bleibt."
    return 0
  fi
  rm -f "$STATE/wartet"
  log "Neuer Stand $OLDS → $SHORT, Image ist da, spiele ein"

  # Container über die eigene Compose-Datei finden (Name kann frei gewählt sein)
  local CID PREV_IMG
  CID=$(docker compose ps -q "$SERVICE" 2>/dev/null | head -1 || true)
  PREV_IMG=$( [ -n "$CID" ] && docker inspect -f '{{.Image}}' "$CID" 2>/dev/null || true)
  [ -n "$PREV_IMG" ] && docker tag "$PREV_IMG" "$IMAGE:vorher"
  save_logs "$CID" "$OLDS"

  docker tag "$IMAGE:sha-$SHORT" "$IMAGE:latest"
  if docker compose up -d "$SERVICE" && wait_healthy "$SERVICE"; then
    echo "$NEW" > "$STATE/aktuell"
    log "Photon läuft jetzt auf $SHORT"
    self_update "$REPO" "$NEW"
    docker rmi "$IMAGE:sha-$SHORT" >/dev/null 2>&1 || true   # nur das Etikett, das Image bleibt als :latest
    docker image prune -f >/dev/null 2>&1 || true
    return 0
  fi

  log "FEHLER: $SHORT startet nicht sauber – zurück auf den alten Stand. Dieser Stand wird nicht noch einmal versucht."
  echo "$NEW" > "$STATE/fehlgeschlagen"
  save_logs "$(docker compose ps -q "$SERVICE" 2>/dev/null | head -1 || true)" "$SHORT-fehlgeschlagen"
  if [ -n "$PREV_IMG" ]; then
    docker tag "$IMAGE:vorher" "$IMAGE:latest"
    docker compose up -d "$SERVICE" || true
  fi
  return 1
}

log() { echo "[photon-update] $*"; }

# Neue Fassung dieses Skripts übernehmen, falls sie sich auf GitHub geändert hat.
self_update() {
  local tmp self
  self="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
  tmp=$(mktemp)
  if curl -fsSL "https://raw.githubusercontent.com/$1/$2/deploy/auto-update.sh" -o "$tmp" 2>/dev/null \
    && head -1 "$tmp" | grep -q '^#!/usr/bin/env bash' && ! cmp -s "$tmp" "$self"; then
    chmod 755 "$tmp" && mv "$tmp" "$self" && log "Update-Skript aktualisiert"
  else
    rm -f "$tmp"
  fi
}

# Protokoll des laufenden Containers sichern, bevor er neu erstellt wird (die letzten 30, gzip).
save_logs() {
  local d="logs" f
  [ -n "$1" ] && docker inspect "$1" >/dev/null 2>&1 || return 0
  mkdir -p "$d"
  f="$d/photon-$(date -u +%Y%m%d-%H%M%S)-$2.log.gz"
  if docker logs --timestamps "$1" 2>&1 | gzip > "$f"; then log "Protokoll gesichert: $f"; else rm -f "$f"; fi
  ls -1t "$d"/photon-*.log.gz 2>/dev/null | tail -n +31 | xargs -r rm -f || true
  return 0
}

# Wartet, bis der Healthcheck "healthy" meldet (max. 4 Minuten)
wait_healthy() {
  local s i cid
  for i in $(seq 1 120); do
    sleep 2
    cid=$(docker compose ps -q "$1" 2>/dev/null | head -1 || true)
    s=$( [ -n "$cid" ] && docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid" 2>/dev/null || echo fehlt)
    case "$s" in
      healthy) return 0 ;;
      unhealthy|exited|dead|fehlt) log "Zustand: $s"; return 1 ;;
    esac
  done
  log "Zeitüberschreitung, Zustand: $s"
  return 1
}

main "$@"
exit $?

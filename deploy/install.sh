#!/bin/sh
# Called over SSH with validated paths exported by tools/deploy.py.
# Adapted from terminology-mcp deploy/install.sh (2026-11-27).
set -eu
umask 0027
export PATH=/opt/provenance-mcp/runtime/bin:$PATH
test -x /opt/provenance-mcp/runtime/bin/node || { echo 'Run --provision to install the dedicated Node.js runtime.' >&2; exit 1; }
for tool in npm curl tar flock systemctl; do command -v "$tool" >/dev/null; done
/opt/provenance-mcp/runtime/bin/node -e 'if (Number(process.versions.node.split(".")[0]) < 22) process.exit(1)'
exec 9>/var/lock/provenance-mcp-deploy.lock
flock -n 9 || { echo 'Another deployment is already running.' >&2; exit 1; }
trap 'rm -f "$ARCHIVE" "$UNIT" "$RECORD"' EXIT
getent group provenance-mcp >/dev/null || groupadd --system provenance-mcp
id provenance-mcp >/dev/null 2>&1 || useradd --system --gid provenance-mcp --home-dir /var/lib/provenance-mcp --shell /usr/sbin/nologin provenance-mcp
install -d -m 0755 /opt/provenance-mcp/releases
test ! -e "$RELEASE"
install -d -m 0755 "$RELEASE"
tar -xzf "$ARCHIVE" -C "$RELEASE"
cd "$RELEASE"
npm ci --no-audit --no-fund
npm run build
npm prune --omit=dev --no-audit --no-fund
install -m 0644 "$RECORD" "$RELEASE/deployed.json"
chown -R root:provenance-mcp "$RELEASE"
chmod -R a+rX,go-w "$RELEASE"
install -d -m 0700 -o provenance-mcp -g provenance-mcp /var/lib/provenance-mcp
install -d -m 0755 /etc/provenance-mcp
install -d -m 0700 "$RELEASE/rollback"
previous=$(readlink /opt/provenance-mcp/current || true)
if test -f /etc/systemd/system/provenance-mcp.service; then
  cp -a /etc/systemd/system/provenance-mcp.service "$RELEASE/rollback/service"
fi
cutover=0
recover() {
  code=$?
  trap - EXIT
  if test "$code" != 0 && test "$cutover" = 1; then
    systemctl stop provenance-mcp || true
    if test -n "$previous" && test -d "$previous"; then
      ln -sfn "$previous" /opt/provenance-mcp/current.next
      mv -Tf /opt/provenance-mcp/current.next /opt/provenance-mcp/current
      if test -f "$RELEASE/rollback/service"; then
        cp -a "$RELEASE/rollback/service" /etc/systemd/system/provenance-mcp.service
      fi
      systemctl daemon-reload
      systemctl restart provenance-mcp || true
      echo "Deployment failed; restored previous release $previous. Database backup retained; live database not overwritten." >&2
    else
      systemctl disable provenance-mcp || true
      rm -f /opt/provenance-mcp/current /opt/provenance-mcp/current.next
      if test -f "$RELEASE/rollback/service"; then
        cp -a "$RELEASE/rollback/service" /etc/systemd/system/provenance-mcp.service
      else
        rm -f /etc/systemd/system/provenance-mcp.service
      fi
      systemctl daemon-reload
      echo 'First deployment failed. Service stopped and disabled; database and release retained for inspection.' >&2
    fi
  fi
  rm -f "$ARCHIVE" "$UNIT" "$RECORD"
  exit "$code"
}
trap recover EXIT
cutover=1
if systemctl cat provenance-mcp >/dev/null 2>&1; then systemctl stop provenance-mcp; fi
if test -f /var/lib/provenance-mcp/provenance.sqlite; then
  cp -a /var/lib/provenance-mcp "/var/lib/provenance-mcp.backup-$RELEASE_ID"
fi
install -m 0644 "$UNIT" /etc/systemd/system/provenance-mcp.service
ln -sfn "$RELEASE" /opt/provenance-mcp/current.next
mv -Tf /opt/provenance-mcp/current.next /opt/provenance-mcp/current
systemctl daemon-reload
systemctl enable provenance-mcp
systemctl restart provenance-mcp
healthy=0
for attempt in $(seq 1 20); do
  if curl -fsS --connect-timeout 2 --max-time 4 "$LAN_URL/api/health" >/dev/null 2>&1 && systemctl is-active --quiet provenance-mcp; then
    pid=$(systemctl show provenance-mcp --property=MainPID --value)
    if test "$(readlink "/proc/$pid/cwd")" = "$RELEASE"; then healthy=1; break; fi
  fi
  sleep 1
done
if test "$healthy" != 1; then
  journalctl -u provenance-mcp -n 30 --no-pager || true
  echo 'Release did not pass its LAN health check.' >&2
  exit 1
fi
install -m 0640 -o root -g provenance-mcp "$RELEASE/deployed.json" /var/lib/provenance-mcp/deployed.json.next
mv -f /var/lib/provenance-mcp/deployed.json.next /var/lib/provenance-mcp/deployed.json
echo "Healthy release $RELEASE_ID ($COMMIT)"

#!/usr/bin/env bash
# Installs Playwright's Chromium and the system packages it needs, for CI's
# end-to-end and Screenshots jobs.
#
# `playwright install --with-deps` runs `apt-get update` and then installs
# fonts and libraries, several of them from Ubuntu's universe component. Now
# and then a hosted runner's update never reaches the Ubuntu archive (its
# mirror list fails to load, and only packages.microsoft.com is fetched), so
# the install fails with "Unable to locate package fonts-unifont" and the
# like. Each failed attempt is tried again; when no Ubuntu archive lists were
# fetched at all, the main archive is added as a source first.
set -uo pipefail

attempts=3

for attempt in $(seq 1 "$attempts"); do
  if pnpm --filter @ai-office/e2e exec playwright install --with-deps chromium; then
    exit 0
  fi
  if [ "$attempt" -eq "$attempts" ]; then
    break
  fi
  echo "::warning::Installing Chromium failed (attempt $attempt of $attempts); trying again."
  if ! ls /var/lib/apt/lists/ | grep -q "ubuntu.com_ubuntu_dists"; then
    # shellcheck source=/dev/null
    . /etc/os-release
    echo "No Ubuntu archive lists were fetched; adding archive.ubuntu.com for $VERSION_CODENAME."
    sudo tee /etc/apt/sources.list.d/ci-ubuntu-archive.sources >/dev/null <<EOF
Types: deb
URIs: http://archive.ubuntu.com/ubuntu/
Suites: $VERSION_CODENAME $VERSION_CODENAME-updates $VERSION_CODENAME-security
Components: main restricted universe multiverse
Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg
EOF
  fi
  sleep $((attempt * 10))
done

echo "::error::Installing Chromium failed after $attempts attempts."
exit 1

#!/usr/bin/env bash
# Installs Playwright's Chromium and the system packages it needs, for CI's
# end-to-end and Screenshots jobs.
#
# `playwright install --with-deps` runs `apt-get update` and then installs
# fonts and libraries, several of them from Ubuntu's universe component. Now
# and then a hosted runner's update never reaches the Ubuntu archive (its
# mirror list fails to load, and only packages.microsoft.com is fetched), so
# the install fails with "Unable to locate package fonts-unifont" and the
# like. Other times the Ubuntu archive is fetched but packages.microsoft.com
# answers 403, and that one failed source makes `apt-get update` exit 100.
# Each failed attempt is tried again: packages.microsoft.com is turned off as
# a source first (Chromium needs nothing from it), and when no Ubuntu archive
# lists were fetched at all, the main archive is added as a source.
#
# The packages it downloads are kept in ~/.cache/apt-debs, which the
# workflow caches (actions/cache) for the runner image: some runners' Ubuntu
# mirror is slow (22 MB took over three and a half minutes in one run), and
# apt installs a package from /var/cache/apt/archives without downloading it
# when the same version is there.
set -uo pipefail

attempts=3
debs="$HOME/.cache/apt-debs"

if compgen -G "$debs/*.deb" >/dev/null; then
  echo "Reusing $(ls "$debs"/*.deb | wc -l) cached packages."
  sudo cp "$debs"/*.deb /var/cache/apt/archives/
fi

# Keeps what apt downloaded, for the cache to save.
keep_debs() {
  mkdir -p "$debs"
  if compgen -G "/var/cache/apt/archives/*.deb" >/dev/null; then
    cp /var/cache/apt/archives/*.deb "$debs"/
  fi
}

for attempt in $(seq 1 "$attempts"); do
  if pnpm --filter @ai-office/e2e exec playwright install --with-deps chromium; then
    keep_debs
    exit 0
  fi
  if [ "$attempt" -eq "$attempts" ]; then
    break
  fi
  echo "::warning::Installing Chromium failed (attempt $attempt of $attempts); trying again."
  for source in /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources; do
    if [ -f "$source" ] && grep -q "packages.microsoft.com" "$source"; then
      echo "Turning off $source, which Chromium does not need."
      sudo mv "$source" "$source.disabled"
    fi
  done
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

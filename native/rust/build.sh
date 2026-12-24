#!/bin/sh
# Builds libbv_native.a and puts it where the Blood package `tools` links it from.
#   native/rust/build.sh            for this machine
#   native/rust/build.sh TRIPLE     for another, see README.md
#   PROFILE=quick native/rust/build.sh    while working on it
set -eu
cd "$(dirname "$0")"
host=$(rustc -vV | sed -n 's/^host: //p')
target=${1:-$host}
profile=${PROFILE:-release}
cargo build --profile "$profile" --locked --target "$target"
case $target in
  *-apple-darwin) to=blood/lib/macos ;;
  *-linux-*) to=blood/lib/linux ;;
  *) echo "no place for $target" >&2; exit 1 ;;
esac
mkdir -p "$to"
# Beside it first, so that a link never sees half a file.
cp "target/$target/$profile/libbv_native.a" "$to/new.a"
mv "$to/new.a" "$to/libbv_native.a"
ls -l "$to/libbv_native.a"

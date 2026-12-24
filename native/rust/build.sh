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
case $host/$target in
  *-apple-*/*-linux-gnu)
    name=$(echo "$target" | tr - _)
    export "CC_$name=$PWD/zig/cc.sh" "CXX_$name=$PWD/zig/cc.sh" "AR_$name=$PWD/zig/ar.sh"
    export "CMAKE_TOOLCHAIN_FILE_$name=$PWD/zig/linux.cmake"
    # A static library is not linked. oxc_sourcemap also makes a .so, which nothing here uses.
    export "CARGO_TARGET_$(echo "$name" | tr a-z A-Z)_LINKER=$PWD/zig/no-linker.sh"
    rustup target add "$target" ;;
esac
# The messages of a panic name files. Not with the home folder of who built it.
export RUSTFLAGS="${RUSTFLAGS:-} --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}/registry/src=crates --remap-path-prefix=$PWD=native/rust"
cargo build --profile "$profile" --locked --target "$target"
case $target in
  *-apple-darwin) to=blood/lib/macos ;;
  # Blood has one place for all Linux: the last one built is the one that is linked.
  *-linux-gnu) to=blood/lib/linux ;;
  *) echo "no place for $target" >&2; exit 1 ;;
esac
built="target/$target/$profile/libbv_native.a"
# The C in here goes missing without an error when the wrong `ar` is used.
if ! LC_ALL=C grep -q "static.c.o" "$built"; then
  echo "$built has no mimalloc in it" >&2
  exit 1
fi
mkdir -p "$to"
# Beside it first, so that a link never sees half a file.
cp "$built" "$to/new.a"
mv "$to/new.a" "$to/libbv_native.a"
ls -l "$to/libbv_native.a"

#!/bin/sh
# clang for Linux on a Mac, from zig ($ZIG, or `zig` in PATH): cc-rs calls it for the C in here.
# It gives a triple zig does not know, and gets the oldest glibc Blood runs on.
for arg do
  shift
  case $arg in
    --target=x86_64-unknown-linux-gnu) set -- "$@" -target x86_64-linux-gnu.2.27 ;;
    --target=aarch64-unknown-linux-gnu) set -- "$@" -target aarch64-linux-gnu.2.27 ;;
    *) set -- "$@" "$arg" ;;
  esac
done
exec "${ZIG:-zig}" cc "$@"

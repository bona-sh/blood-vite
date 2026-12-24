#!/bin/sh
# What building the native program needs on Debian 12, as root: clang, cmake, rustup, and lsof and ps for
# the tests. CI builds the Linux programs there because its glibc, 2.36, is older than that of most
# systems in use, and a program asks for the glibc it was built with.
#
# clang 19 from LLVM: with Debian's clang 16, Blood 0.0.19 makes IR that it refuses (llvm.fshr.i64 is
# used and not declared).
set -eu
apt-get update -q
apt-get install -qy --no-install-recommends cmake make g++ git curl ca-certificates lsof procps rsync xz-utils
curl -fsSL https://apt.llvm.org/llvm-snapshot.gpg.key -o /etc/apt/trusted.gpg.d/llvm.asc
echo "deb https://apt.llvm.org/bookworm/ llvm-toolchain-bookworm-19 main" > /etc/apt/sources.list.d/llvm.list
apt-get update -q
apt-get install -qy --no-install-recommends clang-19 lld-19 llvm-19
for tool in clang clang++ ld.lld llvm-ar; do ln -sf "/usr/bin/$tool-19" "/usr/local/bin/$tool"; done
command -v rustup || curl -fsSL https://sh.rustup.rs | sh -s -- -y --default-toolchain none --profile minimal

#!/bin/sh
# In place of a linker for Linux: makes an empty file where the result should go. See build.sh.
while [ $# -gt 0 ]; do
  if [ "$1" = -o ]; then : > "$2"; fi
  shift
done

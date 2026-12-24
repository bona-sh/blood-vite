# For mimalloc's CMake build. Without it CMake takes the `ar` of macOS, which makes an archive
# without the Linux objects and says nothing.
set(CMAKE_SYSTEM_NAME Linux)
set(CMAKE_AR "${CMAKE_CURRENT_LIST_DIR}/ar.sh")
set(CMAKE_RANLIB "/usr/bin/true")

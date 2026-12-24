# Prevent dyld misaligned Mach-O LINKEDIT string pool crashes on macOS 27+ when host
# proc-macro dylibs or build scripts are stripped during cargo --release builds.
export CARGO_PROFILE_RELEASE_BUILD_OVERRIDE_STRIP="${CARGO_PROFILE_RELEASE_BUILD_OVERRIDE_STRIP:-none}"


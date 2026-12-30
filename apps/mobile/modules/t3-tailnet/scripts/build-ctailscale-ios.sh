#!/bin/bash
# Bootstrap the local Expo pod before running CocoaPods. Requires Go and Xcode.
set -euo pipefail

revision=6e39932dde8ba75d13a79281cb0792d78e74e79f
sha256=ee54d7092a359d473e4b325a3fb1a58e426e0cde636d8daa6644b1afcd957ae9
scripts="$(cd "$(dirname "$0")" && pwd)"
destination="$scripts/../ios/CTailscale.xcframework"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

cd "$work"
curl -fsSL --retry 3 "https://codeload.github.com/tailscale/libtailscale/tar.gz/$revision" -o source.tar.gz
echo "$sha256  source.tar.gz" | shasum -a 256 --check
tar -xzf source.tar.gz
cd "libtailscale-$revision"
mkdir -p headers device simulator
cp "$scripts/t3dial.go" .
sed '/^extern int tailscale_dial(/a\
extern int t3_tailnet_dial(tailscale sd, const char* target, tailscale_conn* conn_out);
' tailscale.h > headers/tailscale.h
echo 'module CTailscale { header "tailscale.h" export * }' > headers/module.modulemap

# Let iOS choose the route, including when another VPN supplies synthetic DNS answers.
cat > t3.go <<'GO'
package main

import (
    "tailscale.com/envknob"
    "tailscale.com/net/netns"
)

func init() {
    netns.SetEnabled(false)
    envknob.SetNoLogsNoSupport()
}
GO

# set_logfd(-1) leaves UserLogf printing sign-in URLs to the process console.
sed -i '' 's/s\.s\.Logf = logger\.Discard/s.s.UserLogf = logger.Discard; s.s.Logf = logger.Discard/' tailscale.go

# A stable UDP port keeps replies reaching a quickly reopened app. Peers send to the old address for
# several seconds, and a lost WireGuard handshake is only retried after five.
perl -0pi -e 's/s: &tsnet\.Server\{\}/s: &tsnet.Server{Port: 41642}/ or die "Port patch failed\n"' tailscale.go

# Start from the last network map instead of waiting for the control server. Tailscale does not grant
# mobile clients this attribute yet, so assume it unless the tailnet policy disables it.
go mod vendor
perl -0pi -e 's/(\) SelfHasCap\(wantCap nodecap\.Cap\) bool \{\n)/$1\tif wantCap == nodecap.CacheNetworkMaps {\n\t\treturn !nb.SelfHasCapOr(nodecap.DisableCacheNetworkMaps, false)\n\t}\n/ or die "Network map patch failed\n"' \
  vendor/tailscale.com/ipn/ipnlocal/node_backend.go

export GOOS=ios GOARCH=arm64 CGO_ENABLED=1
build_slice() {
  CC="$PWD/swift/script/clangwrap-$1.sh" go build -trimpath -tags ios,ts_omit_logtail \
    -ldflags -w -buildmode=c-archive -o "$2/libCTailscale.a"
}
build_slice ios device
build_slice ios-sim-arm simulator
xcodebuild -create-xcframework \
  -library device/libCTailscale.a -headers headers \
  -library simulator/libCTailscale.a -headers headers \
  -output "$work/CTailscale.xcframework"
rm -rf "$destination"
mv "$work/CTailscale.xcframework" "$destination"

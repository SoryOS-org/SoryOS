# SoryOS package publication status

The project repository is `https://github.com/SoryOS-org/SoryOS` and the APT
source/tooling repository is `https://github.com/SoryOS-org/soryos-apt`.

The public Pages metadata site is `https://soryos-org.github.io/soryos-apt-pages/`
and its source repository is `https://github.com/SoryOS-org/soryos-apt-pages`.
It serves the verified signed indexes, public keyring, and a map for 534
published Release assets. The package Release is
`https://github.com/SoryOS-org/soryos-apt/releases/tag/apt-mirror-2026.12.17-1`.

The Cloudflare Worker gateway is not deployed. Pages is a static host and
cannot redirect APT's relative `pool/...` requests to the Release assets, so
the Pages URL must not be used as the APT base URI yet.

The current ISO source file, `packaging/apt/lordos.sources`, still points to
`https://lordos.org/apt`. Keep it until the gateway is deployed and a real
`apt update` plus package download/install test succeeds through it. The
current index signature is still LordOS's signature; the two Qwen model
payloads continue to use their LordOS URLs, while the other payloads map to
SoryOS GitHub Releases.

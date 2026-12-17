# SoryOS package publication status

The project repository is `https://github.com/SoryOS-org/SoryOS` and the APT
source/tooling repository is `https://github.com/SoryOS-org/soryos-apt`.

The planned Pages metadata site is `https://soryos-org.github.io/soryos-apt-pages`.
That site and the `soryos-apt-pages` repository have not been created or enabled
yet. The Worker configuration records this destination in preparation, but it
is not a live APT endpoint.

The current ISO source file, `packaging/apt/lordos.sources`, still points to
`https://lordos.org/apt`. Keep it until the SoryOS metadata site, signatures,
Release assets and gateway are published and verified by `apt update` and an
installation test. Only then should the ISO source and keyring migrate. The two
Qwen model payloads are planned to keep their LordOS download URLs after that
migration; other package payloads will use SoryOS GitHub Releases.

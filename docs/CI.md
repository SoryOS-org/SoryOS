# Continuous integration for LordOS

The ISO pipeline reuses the release builder in [`tools/iso/build.sh`](../tools/iso/build.sh). It targets Debian 13 (trixie), builds the browser bundles and native helpers, then runs the ISO builder as root because it creates a chroot and mounts `/dev`, `/proc` and `/sys` inside it.

## Workflows

### Build the ISO

`.github/workflows/iso-build.yml` runs on demand and when relevant files change on `main` or in a pull request. It uses an Ubuntu hosted runner with a privileged Debian 13 job container, installs the build dependencies documented in [ISO.md](ISO.md), restores the pinned third-party source trees, and runs the project's three pinned source fetchers. The npm cache and native source cache avoid repeating downloads; compiled objects are rebuilt so a cache cannot hide toolchain changes. The build has a six-hour limit.

The builder produces an amd64 hybrid BIOS/UEFI image. It checks and records a SHA-256 checksum, then uploads the ISO and the builder's package/source metadata as `lordos-live-iso-amd64` for 14 days. To run it manually, open **Actions → LordOS ISO build → Run workflow**. Select the ISO artifact from the completed run to download it.

The Debian 13 package versions and compiler environment matter: the installed system is Debian 13. This job deliberately does not use Ubuntu's host packages for LordOS binaries. The optional WPE browser runtime is not built into the ISO; it is a separate `lordos-web` package. Arm64 builds are also out of scope for this amd64 QEMU pipeline.

### Boot-test the ISO

`.github/workflows/iso-qemu.yml` runs after a successful ISO workflow and can also be started manually. It checks the artifact checksum, launches QEMU with OVMF, q35, four emulated CPUs, 4 GiB of RAM and VirtIO graphics, then waits at most ten minutes for the guest agent and LordOS's actual first desktop frame. It shuts the guest down through QMP after success; the outer job has a 30-minute timeout.

The test uploads the serial log, QEMU stderr, guest journal, first-frame record and QMP screenshot even when the boot check fails. A timeout or an early QEMU exit fails the job. Since hosted runners do not promise nested KVM, this check uses TCG and may be slower than a local VM.

To start the check manually, open **Actions → LordOS ISO QEMU boot test → Run workflow**. It downloads the latest successful ISO build artifact. When started by the build workflow, it tests that exact run's artifact.

### Download and check the ISO locally

After downloading the ISO artifact, verify it with:

```sh
sha256sum -c lordos-live-<version>-amd64.iso.sha256
```

The workflow artifact also contains the `.deb` packages and source manifest generated beside the ISO by `tools/iso/build.sh`.

## Browser preview of the real desktop

The existing remote desktop is part of `lord-sessiond`; it uses HTTPS and WebSocket signaling on TCP 5673 and WebRTC for video/input. LordOS can also nominate an ICE-TCP candidate on that same port, so a tailnet TCP forward can carry both the browser's HTTPS/WebSocket connection and the WebRTC ICE-TCP path. UDP gives WebRTC its preferred path, but is not strictly required when ICE-TCP is reachable. See [REMOTE.md](REMOTE.md), especially “Video (WebRTC)” and “ICE over TCP”.

The service is packaged in the ISO and `lordos.service` starts `lord-sessiond` automatically. The remote listener is intentionally off by default. The live account autologs in but has an empty password, and remote sign-in rejects accounts without a password. A preview therefore needs to set a one-time password inside the disposable guest, enable `/etc/lordos/remote/config`, and signal `lord-sessiond`; it must not put that password in the repository or the job log.

A controlled preview can run on a manually triggered, disposable job with a protected GitHub Environment and short-lived Tailscale credentials. QEMU should forward only guest TCP 5673 to loopback on the runner; Tailscale Serve can expose that TCP stream only to authorized tailnet members. The browser then opens the guest's `https://<runner-tailnet-name>:5673`, signs in with the temporary guest account password, and accepts/checks the guest's self-signed TLS fingerprint. Do not expose QEMU monitor, QMP, VNC, or the guest port directly to the public internet. A working browser preview also depends on the browser device being authorized on the same tailnet and the network allowing ICE-TCP.

No preview workflow is enabled yet: this repository has no Tailscale credentials or protected preview environment configured, and a public preview would require an explicit access policy. The architecture is compatible with the existing remote desktop, but the Actions-hosted mode exists only while its job is running. The job must stop QEMU and delete its temporary network identity when it ends.

## Hosted and persistent environments

GitHub-hosted runners are temporary: the ISO build and QEMU VM end with their job, while selected artifacts remain downloadable for 14 days. They do not provide an always-on development machine. A persistent preview requires a controlled server or a self-hosted runner with QEMU, OVMF and Tailscale; keep its VM and credentials isolated, restrict workflow dispatch and tailnet membership, rotate guest credentials, and arrange cleanup/restarts. Do not run untrusted pull-request code on a persistent self-hosted runner.

## Validation

The build and QEMU workflows are themselves the end-to-end validation. Local YAML/script checks do not prove that GitHub Actions can obtain all Debian packages or that the ISO boots; those results are available only after the workflows run in the repository.

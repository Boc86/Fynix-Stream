# Fynix Stream

Self-hosted media hub — MDBList tracking, Vyla playback, Live TV and YouTube. A Netflix-grade Linux desktop app (Electron).

## Quick Install (Linux)

```bash
curl -sL https://raw.githubusercontent.com/Boc86/Fynix-Stream/main/scripts/install-fynix-stream.sh | bash
```

Checks for current installations and allows for updating or allows the user to select a package type and install.

Update an existing install non-interactively at any time:

```bash
curl -sL https://raw.githubusercontent.com/Boc86/Fynix-Stream/main/scripts/install-fynix-stream.sh | bash -s -- --update
```

## Download

Download the latest release for Linux from the [Releases page](https://github.com/Boc86/Fynix-Stream/releases).

### Available Formats

| Format | File |
|--------|------|
| Debian / Ubuntu | `fynix-stream_*_amd64.deb` |
| Fedora / RHEL / openSUSE | `fynix-stream-*.x86_64.rpm` |

## Build from source

```bash
git clone https://github.com/Boc86/Fynix-Stream.git
cd Fynix-Stream
npm ci
npm run make
```

The built packages will be in `out/make/deb/x64/` and `out/make/rpm/x64/`.

### Prerequisites

- Node.js 22+
- npm
- For .deb builds: `dpkg`, `fakeroot`
- For .rpm builds: `rpmbuild`

## Releasing

Bump `version` in `package.json`, commit, then tag:

```bash
git tag v<version> && git push origin v<version>
```

The **Build & Release** GitHub Action builds the `.deb` + `.rpm` and attaches them to a GitHub Release. Branch pushes to `dev`/`main` build the packages as downloadable run artifacts.

## Notes

- The vendored `vyla-api-source/` server is licensed **CC BY-NC 4.0** (see `vendor/vyla-api-source/LICENSE`) — non-commercial use only, attribution included.
- API keys and account data live in `~/.config/fynix-stream/` and are never bundled into packages.
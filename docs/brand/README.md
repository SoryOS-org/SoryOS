# SoryOS brand assets

SoryOS uses a flowing **S** mark with an orbital arc and a warm marker. Its palette combines
midnight blue, mint, sky blue and amber. The wordmark is **SoryOS**, with “Sory” in Plus Jakarta Sans
ExtraBold and “OS” in Medium.

The canonical SVG artwork lives in `assets/brand/`. The generator creates the OS PNGs and the
documentation kit:

```sh
python3 tools/gen-brand.py --svg   # author the canonical SVG files (needs fontTools)
python3 tools/gen-brand.py        # render PNGs and copy the documentation SVGs (needs rsvg-convert)
python3 tools/boot/gen-boot-assets.py --preview
```

## Files and compatibility

| File | Purpose |
|---|---|
| `assets/brand/crown.svg` | SoryOS mark without a background; the historical filename is kept for callers. |
| `assets/brand/crown-mono.svg` and `crown-mono-small.svg` | Single-colour mark for menu bars and small controls. |
| `assets/brand/app-icon.svg` and `app-icon-small.svg` | Dark blue app tile with the S mark, including a simplified small-size version. |
| `assets/brand/logo-horizontal-{light,dark}.svg` | Full-colour mark and SoryOS wordmark for light or dark surfaces. |
| `assets/brand/logo-mono-{black,white}.svg` | Single-colour horizontal lockups. |
| `assets/brand/social-card.svg` | 1200 × 630 link-preview composition. |
| `assets/icons/lordos-icon-*.png` | App icon sizes consumed by existing applications and themes. |
| `assets/icons/lordos-glyph-{light,dark}-*.png` | Monochrome menu-bar icons. |
| `assets/icons/lordos-crown*.png` | Standalone S mark consumed by existing applications. |
| `tools/boot/plymouth/lordos/` | Plymouth logo, progress bar and password prompt assets. |
| `tools/iso/grub/lordos/` | GRUB background, mark and selection decoration. |

The `lordos-*` filenames and the `LordOSLogo`, `LordOSGlyph` and `LordOSWordmark` component names
remain compatibility interfaces. They render SoryOS artwork and do not change URLs, package names,
service names or runtime asset paths.

## Where the marks appear

- `sdk/logo.js` supplies the app icon, monochrome menu glyph and live SoryOS wordmark.
- The greeter, About, Settings, Monitor, Dock, taskbar and first-start screens use those SDK assets.
- GRUB shows the mark above the boot choices. Plymouth shows the mark, progress bar and, for an
  encrypted disk, the password field. The boot asset generator derives both from the SVG masters.
- `themes/workspaces/components/Spine.jsx` and Android-related screens use the standalone mark.

The boot theme is installed by `tools/iso/mkdeb.sh`; `tools/iso/build.sh` selects it for the live
system. Updating the files under `tools/boot/plymouth/lordos/` changes the next generated initramfs
and ISO; it does not update an ISO that has already been built.

The existing Alma mascot and branded wallpapers are illustrations, not OS logo assets. Their
artwork remains unchanged by this logo refresh.

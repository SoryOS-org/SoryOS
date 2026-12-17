# SoryOS brand identity

This guide defines the SoryOS visual identity. Vector masters and generated assets are indexed in
[`brand/README.md`](brand/README.md); generation instructions are maintained in
[`tools/gen-brand.py`](../tools/gen-brand.py).

## 1. Identity mark

The SoryOS mark is a flowing **S** crossed by an orbital arc, with an amber marker at its leading
end. It represents a system in motion whose parts remain connected. The horizontal lockup pairs the
mark with **SoryOS**. “Sory” uses Plus Jakarta Sans ExtraBold and “OS” uses Plus Jakarta Sans Medium.

The app icon places the mark on a rounded midnight-blue tile. The menu-bar glyph is a simplified,
monochrome S. Light and dark horizontal lockups keep the mark in colour and adjust the wordmark for
contrast. All variants are generated from the SVG masters in `assets/brand/`.

The old `crown*.svg`, `lordos-icon-*.png`, and `lordos-crown*.png` paths and SDK component names
remain in place for compatibility with existing code. They now contain the SoryOS mark. They are
resource identifiers, not the displayed brand name.

## 2. Palette

| Colour | Hex | Use |
|---|---|---|
| Midnight | `#15233A` | Main icon background and dark surfaces |
| Deep blue | `#203B5D` | Icon gradient and supporting surfaces |
| Mint | `#55E6C1` | Main S stroke and boot progress |
| Sky blue | `#62A8FF` | Secondary S/orbit gradient |
| Amber | `#FFC66D` | S mark's orientation point |
| White | `#FFFFFF` | Wordmark on dark surfaces |

Keep enough contrast for the monochrome glyph and wordmark at small sizes. The 16–32 px app icon
uses its dedicated simplified vector rather than shrinking the detailed symbol.

## 3. Logo placements and startup

`LordOSLogo`, `LordOSGlyph` and `LordOSWordmark` in `sdk/logo.js` are retained as compatibility
component names. They are used by the Dock, theme bars, greeter, About, Settings, Monitor, Android
landing screens and first-start flow. `assets/icons/lordos-*` is still the resource namespace read
by those components.

At startup, GRUB displays the SoryOS mark above the boot menu. Plymouth then displays the mark and
wordmark with a restrained progress animation; encrypted disks add a password prompt. The masters
are `assets/brand/crown.svg` (legacy path) and `assets/brand/logo-horizontal-dark.svg`;
`tools/boot/gen-boot-assets.py` renders the files installed by `tools/iso/mkdeb.sh`. The next ISO
build is required for startup artwork to appear in an image already built.

## 4. Generation and compatibility

```sh
python3 tools/gen-brand.py --svg
python3 tools/gen-brand.py
python3 tools/boot/gen-boot-assets.py --preview
```

The first command updates vector masters from the generator and needs `fontTools`. The second writes
OS icon PNGs and the documentation brand kit with `rsvg-convert`. The third updates GRUB and Plymouth
artwork and its previews. Do not edit generated PNGs by hand. Keep legacy resource paths and system
identifiers stable unless performing a separate migration.

## 5. Existing illustrations

The Alma mascot and signature wallpapers are separate illustrations, not logo variants. Their current
artwork is retained in this refresh; it is not used by the SoryOS logo generators or the startup
splash.

## 6. Alma, existing mascot artwork

Alma's original illustrations still include the earlier LordOS crown and cape. They are retained as
character artwork, not as SoryOS logo assets; this refresh does not redraw the mascot.

**A L M A — The soul of LordOS. Personal System Intelligence.** The name is a word ("soul" in Spanish and
Portuguese) and an acronym: *Asistente Local de Memoria y Automatización* (local assistant for memory and
automation). The tagline and the acronym are the maintainer's, of 2026-12-02; Alma is "she".

Alma, the guardian of LordOS: a small celestial fox with white fur and violet highlights, who wears
the LordOS crown and a violet cape as symbols of protection, freedom and control.

**Anatomy:**

- big, pointed fox ears with violet tips and lavender insides;
- abundant, fluffy white fur, like an arctic fox, with soft lavender shading;
- a short, fluffy tail with a violet tip;
- a round, kitten-like face with big, expressive violet eyes;
- a small, compact fantasy-creature body.

Alma is curious by nature and loyal by design: a small guardian for a greater tomorrow. She
watches over the system quietly and shows up only when there is something worth a little warmth:
a welcome, a job well done, a moment of calm, or a gentle hand when something goes wrong.

### The 3D Alma

Since 0.8.9.6.2 Alma is drawn in 3D: soft, rendered fur and cloth with real light and shadow, instead
of the flat vector drawing with a dark outline it had before. The design is the Alma on the cover of
LordOS 0.8.8.9: white and lavender fur, big ears, the white crown with golden gems, the violet cape
fastened with a diamond-shaped golden brooch.

**Provenance:** the ten pictures are AI-generated art, made from that cover Alma provided by the
LordOS team and approved by the maintainer. They are raster pictures (PNG with a real transparent
background), not an editable 3D model, a vector file or an animation rig. A new pose is a new
picture made the same way and checked against these ten for the same character; never retouch,
trace or redraw one by hand.

| Front | Three-quarter | Back | Avatar |
|:-:|:-:|:-:|:-:|
| ![Alma, front view](../assets/brand/mascot/png/alma-front-512.png) | ![Alma, three-quarter view](../assets/brand/mascot/png/alma-three-quarter-512.png) | ![Alma, back view](../assets/brand/mascot/png/alma-back-512.png) | ![Alma avatar](../assets/brand/mascot/png/alma-avatar-512.png) |

The head is big and the body small. The crown sits on top of the head, between the ears, with a
small tuft of fur in front of its band. The cape is fastened at the neck with the golden brooch; from
the back it shows a golden four-point star.

### Poses

| Pose | Name | Meaning | Where LordOS uses it |
|:-:|---|---|---|
| ![Alma waving](../assets/brand/mascot/png/alma-wave-512.png) | `alma-wave` | Hello, welcome | The installer's welcome step and the first page of the first-login tour (Help); the Imager's first step |
| ![Alma with a shield](../assets/brand/mascot/png/alma-shield-512.png) | `alma-shield` | Firewall on, network protected | Monitor → Network when the firewall is on and nothing was blocked; the Imager's safety tip |
| ![Alma running](../assets/brand/mascot/png/alma-run-512.png) | `alma-run` | Speed, downloads, work in progress | The Imager while it writes; brand material for speed and downloads |
| ![Alma sleeping](../assets/brand/mascot/png/alma-sleep-512.png) | `alma-sleep` | Rest, energy saving, idle | Brand material for energy saving and idle |
| ![Alma celebrating](../assets/brand/mascot/png/alma-celebrate-512.png) | `alma-celebrate` | Updates done, success | Store → Updates when everything is up to date; the Imager's last step |
| ![Alma confused](../assets/brand/mascot/png/alma-confused-512.png) | `alma-confused` | Errors, not available, nothing here | Error, "not available" and empty states (Calendar, Contacts, Reminders, Logs, Disks, Help, System Information, the Store's package engine) |

In LordOS (light and dark):

| First-login tour (Help) | Installer | Service not available | About |
|:-:|:-:|:-:|:-:|
| ![Welcome tour with Alma waving](brand/mascot/screens/help-welcome-light.png) | ![Installer welcome with Alma waving](brand/mascot/screens/installer-welcome-light.png) | ![Calendar not available, Alma confused](brand/mascot/screens/calendar-unavailable-dark.png) | ![About with the Alma avatar](brand/mascot/screens/about-dark.png) |

In the UI, `<Alma pose="..." size={...} />` (sdk/mascot.js) or `<EmptyState mascot="confused" />`
draws a pose; `<Alma pose="avatar" size={24} />` draws the avatar (About). One Alma per view at most,
in outcome states, never in "nothing selected" panes.

### Files and sizes

| File | What it is | Use it for |
|---|---|---|
| `assets/brand/mascot/png/alma-<name>-1024.png` | the **high-quality master**, 1024 × 1024 | print, posters, slides, hero pictures drawn larger than 300 px (or 150 px on a 2x screen), and the source of every smaller size |
| `assets/brand/mascot/png/alma-<name>-512.png` | the **standard** master, 512 × 512 | documents, articles, the README, social posts, anything drawn up to 256 px |
| `assets/mascot/alma-<pose>-{128,256,512}.png` | the poses the OS draws, made from the 1024 master | only through `sdk/mascot.js` |
| `assets/mascot/alma-avatar-{128,256}.png`, `alma-avatar-small-{32,64}.png` | the avatar, and a tighter crop of it (head, crown and the top of the cape, no margin) for up to 40 px | only through `sdk/mascot.js` |

`<name>` is one of the four views (`front`, `three-quarter`, `back`, `avatar`) or the six poses.
Both masters are kept as delivered, pixel for pixel. **Quality rule:** never enlarge a picture: use
the 512 when it is drawn up to 512 device pixels and the 1024 above that; derive every smaller size
from the 1024 with `python3 tools/gen-mascot.py` (Lanczos on premultiplied alpha, so the soft fur
edges keep no dark or light halo on either background), never by resizing a 512 again.

The OS picks the render by the size it draws times the largest display scale (`almaSource` in
`sdk/mascot.js`): the poses at 128 px for up to 128 device pixels, 256 up to 256, 512 above (a
128 px Alma on a 300 % display); the avatar from the small crop up to 40 px. The website uses WebP
of the same renders with `srcset` (`web/build.mjs`).

**Small sizes:** the 3D pictures are detailed. Down to about 64 px a pose reads well; under 48 px
use the avatar instead of a pose. At 20–24 px the small avatar still reads as Alma (the ears, the
crown and the face, the eyes as two dark arcs), but the gems and the brooch become dots: use it as
a small mark next to text, never alone as an icon or a button. The app icon and the favicon are the
crown, not Alma.

### Palette

The colours below are sampled from the 3D pictures; they are a guide for things drawn next to Alma
(backgrounds, bubbles, a sticker outline), not a recipe to redraw it.

| Colour | Hex (approximate) | Where |
|---|---|---|
| Fur | `#F5EDFA` → `#E3D2EC` → `#D6C2E8` | white face and belly, lavender shading |
| Violet highlights | `#A466BC` → `#6E2DA5` | ear tips and insides, tail tip |
| Cape | `#6E2DA5`, shadows `#2F1248` | the cape and its folds |
| Gold | `#F5B91E` | the crown's gems, the brooch, the star on the cape |
| Crown | white and pale silver | the crown's body |

### Do's and don'ts

- Do use the files in `assets/brand/mascot/png/` or the renders made from them; one picture per pose,
  so every pose stays the same character.
- Do keep Alma small and occasional: one per view, in welcome, success, security and error states.
- Do keep the transparent background: Alma's fur and cape read on light and dark backgrounds as they
  are; there is no outline to add.
- Do pick the size by the rule above: the 1024 master for large uses, the 512 for the rest, the
  small avatar up to 40 px.
- Don't enlarge a picture, distort, stretch, rotate, mirror or crop Alma (the small avatar is the
  only crop).
- Don't recolour the crown or its gems; it is the LordOS crown.
- Don't change the cape's colour: it stays violet.
- Don't add effects to the picture (drop shadows, glows, filters); light the scene behind it instead.
- Don't give Alma a long snout, a long tail or a big body; don't make it look like another
  project's mascot.
- Don't put the flat, outlined Alma of earlier versions next to the 3D one.

## 7. Wallpapers

Created by iPERFEX with an AI image generator; part of the LordOS brand assets.
© iPERFEX, part of the LordOS brand.

Eleven original wallpapers in three categories, shipped in `/usr/share/backgrounds/lordos/` and
listed by category in **Settings → Wallpaper** (with the Flow theme's four gradients as a fourth
category, "Gradients"). The files, sizes and how to regenerate them are in
[`assets/wallpapers/README.md`](../assets/wallpapers/README.md).

| | Signature | |
|:-:|:-:|:-:|
| ![Crystal Crown](../assets/wallpapers/thumbs/signature/lordos-crystal-crown.jpg)<br>**Crystal Crown** (login screen) | ![Eternal Dawn](../assets/wallpapers/thumbs/signature/lordos-eternal-dawn.jpg)<br>**Eternal Dawn** | ![Royal Flow](../assets/wallpapers/thumbs/signature/lordos-royal-flow.jpg)<br>**Royal Flow** |
| ![Royal Waves](../assets/wallpapers/thumbs/signature/lordos-royal-waves.jpg)<br>**Royal Waves** | ![Violet Horizon](../assets/wallpapers/thumbs/signature/lordos-violet-horizon.jpg)<br>**Violet Horizon** | |

| Alma | |
|:-:|:-:|
| ![Celestial](../assets/wallpapers/thumbs/lumo/lordos-lumo-celestial.jpg)<br>**Celestial** (default desktop) | ![Aurora](../assets/wallpapers/thumbs/lumo/lordos-lumo-aurora.jpg)<br>**Aurora** |

| | Cosmos | | |
|:-:|:-:|:-:|:-:|
| ![Event Horizon](../assets/wallpapers/thumbs/cosmos/lordos-event-horizon.jpg)<br>**Event Horizon** | ![Infinite Galaxy](../assets/wallpapers/thumbs/cosmos/lordos-infinite-galaxy.jpg)<br>**Infinite Galaxy** | ![Solar Odyssey](../assets/wallpapers/thumbs/cosmos/lordos-solar-odyssey.jpg)<br>**Solar Odyssey** | ![Stellar Voyage](../assets/wallpapers/thumbs/cosmos/lordos-stellar-voyage.jpg)<br>**Stellar Voyage** |

- **Defaults:** new users start on **Celestial** (Alma); the login screen and the remote login page
  use **Crystal Crown**. Users who already chose a wallpaper keep it.
- **Size:** the originals are 1672×941. They ship as high-quality JPEG (about 4 MB for all eleven
  instead of 23 MB of PNG) with 320×180 thumbnails for the pickers. On 4K screens they look soft;
  a `lordos-<name>@3840x2160` version added to the collection is picked automatically on screens
  that need it.
- **License and provenance:** iPERFEX created the images with an AI image generator; they are
  not hand-drawn. They ship under the repository's terms (MIT) like
  the rest of the brand kit, and the name, crown and Alma in them fall under the trademark and brand
  policy. AI-generated images may get limited copyright protection in some countries; the
  trademark policy still applies.
- **Alma pieces:** Celestial and Aurora are an artistic interpretation of the celestial fox, with a
  long flowing tail. They don't replace the mascot drawings in section 6; for Alma in the interface,
  use the brand kit.
- **Do** use them as desktop, login and promotional backgrounds for LordOS, with the logo on top
  following section 5.
- **Don't** crop the crown out of Crystal Crown for use as a logo, or present them as another
  project's artwork.

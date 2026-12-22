# Agent guide for SoryOS

Read this file before changing this repository. It records the repository's current architecture and the rules that apply to work here. If code and a description disagree, inspect the current implementation and update the affected documentation; do not assume an old design proposal describes shipped behavior.

## Project identity and version

- This checkout is the SoryOS continuation/fork. Use **SoryOS** in new user-facing documentation, app text, and branding. Existing technical identifiers such as `lord-server`, `lordos`, `@lordos/sdk`, `~/.config/lordos`, and protocol names are compatibility interfaces: do not rename them as a cosmetic cleanup.
- The repository release version is `0.8.10.4`, and its channel is `beta`, as declared in the root `package.json`. Treat that file as the source of truth for the repository version. Do not infer the version from a built ISO, another package, a changelog heading, or an individual app manifest.
- App versions in `apps/<id>/manifest.json` are separate from the OS release version. Change an app's version when its own code changes, following `apps/README.md` and `tools/app-versions.mjs`.
- Preserve the SoryOS names, logos, and assets already in this fork. Do not restore upstream public names or logos while working on internal compatibility code.

## Map: how an app becomes visible and runs

The shared app catalog is assembled in `sdk/windows.js` and `sdk/apps.js`. Themes draw the catalog in their own launcher, start menu, Dock, search, and desktop surfaces. An app being mentioned in settings or documentation does not make it an app: verify that it has a registered entry, an openable component or launch route, and an icon/visible entry in the relevant surface.

### 1. Built-in theme apps

1. Add an app under `apps/<id>/` with `manifest.json` and `index.jsx`; follow `apps/README.md` for the full SDK and manifest reference. The folder id, manifest `id`, localization namespace, and file names must agree.
2. `tools/build-theme.mjs` discovers every `apps/*/manifest.json`, checks the required app version, imports each app's module and manifest, and constructs the app list. There is no separate hand-maintained app registration list for ordinary built-in apps.
3. For a normal built-in app, the app component and `Icon` are included in each built theme. The app manifest's `name`, `description`, `category`, `size`, optional `minSize`/`transparent`, `dock`, `permissions`, and other supported fields feed the catalog and shell behavior. Check existing manifests and consumers before adding a field; an undocumented field may have no effect.
4. `sdk/windows.js` builds the registry. `listApps()` filters entries marked built-in/hidden, non-live entries, and apps whose `available()` returns false. `available()` is a runtime visibility condition, not an installation mechanism. `sdk/apps.js` composes this list with installed `.lpk`, Linux `.desktop`, Flatpak, web, and eligible guest apps for `useLauncherApps()`.
5. The app opens through the window manager (`wm.open(appId, options)`) and its registered component. Export a default window component and a named `Icon({ size })`. Use `useAppWindow()` for window identity/args; use the SDK window APIs for additional windows, titles, menus, focus, and close guards. Do not create a second shell/window system inside an app.

### 2. Isolated built-in apps

- A built-in app with `"process": "isolated"` remains in `apps/` and in the system catalog, but runs in a separate sandboxed app process. `build-theme.mjs` puts a launcher wrapper in theme bundles and builds its app code, manifest, and locale files under `assets/sysapps/<id>/`.
- Do not treat `process: isolated` as an ordinary visual option. Read `docs/NATIVE-APPS.md`, `docs/PRIVACY.md`, `docs/SIGNING.md`, and the relevant server/app-host code before changing isolation, permissions, broker calls, or package handling. Preserve server-side checks; UI declarations do not enforce permissions.

### 3. Installable `.lpk` apps

- `.lpk` apps are packaged separately with `node tools/lpk.mjs <folder>` and run using the app host. The package has its own manifest, bundled `app.js`, required PNG icon, and optional locale/assets files. Read `docs/NATIVE-APPS.md` for the current installer, signing, and trust policy.
- Do not claim that arbitrary third-party `.lpk` installation is available: the repository documentation states that only packages at the accepted LordOS trust level are currently installable. Verify the current C implementation and docs before changing this policy.
- Packaged/native apps and shell-integrated companions are a separate mechanism. `docs/PACKAGED-APPS.md` describes root-installed apps and companions; never blur this with a built-in React app or a home-installed `.lpk`.

### 4. Launch and visibility surfaces

- `useLauncherApps()` is the common catalog used by theme launchers and other shell surfaces. Preserve its typed ids and route launches through `launchApp(id)` (or the specific SDK open API where the existing design requires it). Linux apps, Flatpaks, web apps, packages, and guest apps have distinct IDs and approved launch paths; never execute a `.desktop` `Exec` line from JavaScript or construct a shell command.
- A built-in app's `Icon` is the shared visual source for launcher, Dock, taskbar/window chrome, and other surfaces. Keep it scalable and theme-compatible. For standalone `.lpk` apps use the package icon rules. Do not use a documentation image as an app icon or introduce an icon path that the relevant renderer cannot load.
- Do not assume that a manifest field makes an app visible in a particular surface. `apps/README.md` shows a `dock` example, but a repository search currently finds no `manifest.dock` consumer in the Dock implementation. Trace the target branch's actual consumer before relying on this field; use the Dock's typed pinning APIs and `sdk/dock.js`/`sdk/dockmodel.js` for user-managed pins.
- Desktop icons are implemented by the shared SDK (`sdk/deskicons.js`, `sdk/deskicons.jsx`, `sdk/deskiconsmodel.js`) and mounted by themes. App launchers on the desktop are typed IDs stored in settings and opened with `launchApp`; they are not `.desktop` files. Read `docs/DESKTOP-ICONS.md`, especially section 12 for what is actually built and the documented gaps. Do not implement or describe a design-proposal feature as shipped without checking that section and code.
- Theme-specific presentation is in `themes/<theme>/`. A shared app should not depend on one theme's private components. Use SDK primitives/tokens and keep behavior in SDK/app code, with only layout/presentation integration in each supported theme.
- App deactivation and conditional availability affect visibility and launch behavior. Respect `available()`, `isAppOff`/`useAppsOff()`, `CORE_APPS`, and the current Store rules. Do not hide an app in only one launcher if the intended policy is system-wide.

## App implementation rules

- Follow `apps/README.md` and the existing neighboring app patterns before editing. Keep app code under its own `apps/<id>/` folder; put shared system behavior in `sdk/` only when it truly belongs to multiple apps or shell surfaces.
- Visible strings must use `t('namespace.key')` and be added to **every** supported locale under `assets/locales/<locale>/` (this checkout currently has 35 locale directories). Put translated app names in each locale's shared `apps.json` catalog. Build lists containing translated text at render time so changing language updates them. Run `node tools/i18n-check.mjs` when interface text or locale data changes.
- Declare only the permissions the app needs. Built-in `permissions` are declarative; they do not themselves sandbox code. Never add a privileged native action, broker verb, helper, or command-running path as an incidental app feature. Read `CONTRIBUTING.md`, `SECURITY.md`, and the relevant security docs and request a separately scoped design when a feature needs a new privileged capability.
- Do not write `.desktop` launchers, autostart entries, package install data, system settings, or permission records through app filesystem APIs. Never use `eval`, shell invocation, or a constructed command as a way to launch an app. Preserve the server's path validation, trust checks, sandboxing, and permission prompts.
- If declaring Alma skills in a system app manifest, follow `apps/README.md` and `docs/HANDS.md`: skills describe controls and risk as data; they do not implement or grant actions. Verify that every locale key referenced by a skill exists and corresponds to the real UI control.
- For Alma itself, confirm all three pieces separately: a visible/registered app entry, a working launch route, and functional UI/actions. Settings catalog entries, `AlmaPanel` mounts, readiness checks, or a no-op button are not proof that a standalone Alma app exists. Keep this distinction explicit in code and docs.

## Build, generated files, and themes

- `npm run build` runs `tools/build-theme.mjs`. It bundles all checked-in themes with the shared SDK and apps, builds the app host and theme host, builds isolated system apps, and refreshes the code manifest. A single theme can be built with `node tools/build-theme.mjs <theme>`; an isolated app target uses the script's `sysapp:<id>` form. Inspect script behavior before choosing a targeted build.
- Generated outputs include theme bundles and host/system-app bundles. Do not hand-edit generated bundles. Edit source and regenerate only when the task calls for build outputs; inspect `git status` (or available workspace diff tooling) so unrelated generated changes are not swept in.
- `themes/default`, `themes/classic`, `themes/workspaces`, and `themes/luna` are pinned theme copies per `CONTRIBUTING.md`. Do not casually change their upstream theme source or overwrite their pin. Check the contribution guidance and theme metadata before a theme-level edit. SDK/app work is usually the correct shared integration point; still verify each theme mounts and presents the feature as intended.
- Do not rename compatibility identifiers as part of branding work. Public SoryOS identity belongs in user-facing metadata, assets, docs, and locale strings while legacy API/file/protocol names remain stable unless a migration is explicitly designed.

## Required workflow and verification

1. Read this file, the closest `README`/docs, relevant manifest, SDK implementation, and the theme/app callers. Search both references and runtime registration/launch code before concluding a feature exists or is absent.
2. Trace the complete path for app work: manifest discovery → registry/filter → launcher list → icon → launch route → window/app host → permissions/data/lifecycle. Also trace every relevant locale and theme surface.
3. Make the smallest source-level change that satisfies the request; preserve current IDs, security boundaries, and fork branding.
4. For changes in `sdk/`, `runtime/`, `apps/`, or the login screen, the contribution checklist calls for `npm install && npm run build`. For interface/localization changes, run `node tools/i18n-check.mjs`. Follow relevant subsystem test instructions in the docs and `CONTRIBUTING.md` when the task asks for validation or the implementation requires it. Report exactly what was run and its result; never imply an unrun test passed.
5. Review changed files for generated noise, missed languages, app-version requirements, and claims that exceed implemented behavior. Update docs when behavior or architecture changed.

## Documentation and contribution expectations

- Write code comments and repository documentation in English, as required by `CONTRIBUTING.md`; user-facing product strings belong in the locale catalogs. Keep SoryOS branding in newly authored public text.
- `CONTRIBUTING.md` is the general contribution checklist. It also requires following `AGENTS.md`; this file supplies the previously missing root-level agent guide. More specific subsystem docs remain authoritative for detailed behavior.
- `docs/DESKTOP-ICONS.md` contains historical proposal text as well as an implementation report. Use its “What was built” and current code, not proposal sections alone, when stating current desktop behavior.
- Avoid broad version-number replacement in docs. Historical release references may be correct for their context; the current product version belongs to `package.json`, while app versions belong to manifests.

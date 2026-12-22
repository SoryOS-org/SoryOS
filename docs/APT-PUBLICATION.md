# Publication automatique du dépôt APT SoryOS

> **Script principal :** [`tools/release/soryos-apt-publish.sh`](../tools/release/soryos-apt-publish.sh)
>
> Ce document décrit le fonctionnement réel du pipeline, les paquets volontairement
> exclus du miroir, et l’utilisation du script d’orchestration.
>
> **Périmètre du build :** le script construit uniquement les applications et les
> paquets `.deb` cœur avec `./build-manager packages`, vérifie le build local,
> publie les paquets dans `soryos-apt`, met à jour Pages, puis vérifie le
> gateway. Il ne lance **jamais** `tools/iso/build.sh` et ne construit ni ne
> publie jamais l’ISO live.

---

## Sommaire

1. [Vue d’ensemble](#1-vue-densemble)
2. [Exceptions LordOS : les deux paquets Qwen](#2-exceptions-lordos--les-deux-paquets-qwen)
3. [Composants et responsabilités](#3-composants-et-responsabilités)
4. [Cycle de publication d’un build SoryOS](#4-cycle-de-publication-dun-build-soryos)
5. [Publication d’un nouveau miroir LordOS](#5-publication-dun-nouveau-miroir-lordos)
6. [Utilisation du script](#6-utilisation-du-script)
7. [Vérifications post-publication](#7-vérifications-post-publication)
8. [Sécurité et immutabilité](#8-sécurité-et-immutabilité)
9. [Dépannage](#9-dépannage)
10. [Checklist de publication](#10-checklist-de-publication)

---

## 1. Vue d’ensemble

Le dépôt APT SoryOS est publié en trois couches :

- **Les paquets `.deb`** sont stockés comme assets de releases GitHub immuables dans
  `SoryOS-org/soryos-apt`.
- **Les métadonnées APT signées** (`InRelease`, `Release`, `Packages.*`, keyrings,
  `asset-map.json` et le site web) sont construites et déployées sur GitHub Pages
  via `SoryOS-org/soryos-apt-pages`.
- **Le gateway Cloudflare Worker** expose une URL APT unique et redirige chaque
  `Filename` vers le bon asset GitHub Release, ou vers LordOS pour les deux
  exceptions Qwen.

```mermaid
flowchart LR
    subgraph SRC["Build SoryOS"]
        A["SoryOS-org/SoryOS<br/>Release soryos-pkgs-*"]
    end

    subgraph UP["LordOS amont"]
        M["lordos.org/apt<br/>index + paquets"]
        Q["lordos-llm-qwen3-1.7b<br/>lordos-llm-qwen3-4b"]
    end

    subgraph APT["SoryOS-org/soryos-apt"]
        B["Release soryos-local-*<br/>paquets reconstruits SoryOS"]
        C["Release apt-mirror-*<br/>miroir des paquets LordOS"]
    end

    subgraph PAGES["SoryOS-org/soryos-apt-pages"]
        D["Workflow Pages<br/>fusion + signature SoryOS"]
        E["GitHub Pages<br/>soryos-stable + stable<br/>asset-map.json + site"]
    end

    W["Cloudflare Worker<br/>soryos-apt-gateway"]
    U["Clients APT SoryOS"]

    A -->|"publish-soryos-packages.yml"| B
    M -->|"publish-mirror.yml<br/>hors Qwen"| C
    B --> D
    C --> D
    D --> E
    E --> W
    W -->|"redirection 302"| B
    W -->|"redirection 302"| C
    W -->|"redirection 302<br/>jamais miroité"| Q
    U --> W
```

### Vue compacte (secours texte)

```text
soryos-pkgs-* ──► publish-soryos-packages.yml ──► soryos-local-* ─┐
                                                                   ├─► Pages signé + asset-map
lordos.org/apt ──► publish-mirror.yml ─────────► apt-mirror-* ────┘            │
        │                                                                       ▼
        └── Qwen 1.7b / 4b (exclus) ──► redirection 302 du Worker ◄── Cloudflare Worker
```

---

## 2. Exceptions LordOS : les deux paquets Qwen

> **Règle absolue :** les paquets suivants ne sont **jamais** téléchargés dans le
> miroir, **jamais** téléversés dans une release `SoryOS-org/soryos-apt`, et
> **jamais** présents dans `asset-map.json`. Ils restent consommés directement
> depuis LordOS via une redirection HTTP 302 du Worker.

| Paquet | Taille | Stockage | Comportement |
| --- | --- | --- | --- |
| `lordos-llm-qwen3-1.7b` | volumineux | LordOS uniquement | Le Worker redirige vers `https://lordos.org/apt/pool/...` |
| `lordos-llm-qwen3-4b` | volumineux | LordOS uniquement | Le Worker redirige vers `https://lordos.org/apt/pool/...` |

Ces exceptions sont définies à deux endroits :

- `soryos-apt/config/upstream-exceptions.json` — utilisé par les outils de miroir
  et de construction de la carte des assets.
- `soryos-apt/worker/index.mjs` — constante `EXCEPTIONS` utilisée pour rediriger
  les requêtes APT avant toute lecture de `asset-map.json`.

```mermaid
flowchart LR
    APT["apt install lordos-llm-qwen3-*"] --> W["Cloudflare Worker"]
    W -->|"chemin pool/... reconnu<br/>dans EXCEPTIONS"| L["https://lordos.org/apt/..."]
    W -.->|"jamais"| GH["GitHub Releases SoryOS"]
    W -.->|"jamais"| MAP["asset-map.json"]
```

Le script de publication vérifie automatiquement après déploiement que :

- `asset-map.json` contient bien les deux paquets dans `excludedPackages` ;
- aucune entrée de `asset-map.json` ne concerne un paquet Qwen ;
- une requête de test vers le Worker pour `lordos-llm-qwen3-1.7b` renvoie
  `302` vers `https://lordos.org/apt/pool/...`.

---

## 3. Composants et responsabilités

> **Modèles IA — hors build.** Les paquets `lordos-ai-*`, `lordos-llm-*` et
> `lordos-voice-*` ne sont **jamais** construits ni téléchargés par
> `./build-manager` (ni `run`/`resume`, ni `packages`). Ils s’installent à la
> demande depuis **Réglages → IA** (dictée Whisper, amélioration d’image
> Real-ESRGAN, voix, Sentinela/Qwen). Le script de publication refuse donc tout
> paquet de modèle dans la release source : seuls les six paquets cœur
> ci-dessous sont publiés.

| Composant | Emplacement | Rôle | Déclenchement |
| --- | --- | --- | --- |
| Build local paquets | `./build-manager packages` | Compile sources, binaires natifs et bundles du bureau, puis les six `.deb` cœur dans `iso/out/` ; ne construit **ni ISO ni modèle IA** | Manuel ou via `--build-manager packages\|run\|resume` |
| Contrôle build local | `soryos-apt-publish.sh` → `./build-manager packages-status` + `iso/out/*.deb` | Exige les 4 étapes paquets (`sources`, `native`, `frontend`, `packages`) à jour, les six `.deb` cœur présents et valides, et refuse tout paquet de modèle IA | Automatique avant publication (`--skip-build-check` pour ignorer) |
| Build SoryOS | `SoryOS-org/SoryOS` | Produit les six `.deb` cœur signés dans une release `soryos-pkgs-*`, sans ISO | Workflow `packages-build.yml` (`workflow_dispatch`, sans ISO) |
| Publication paquets | `SoryOS-org/soryos-apt` · `publish-soryos-packages.yml` | Valide et copie les `.deb` dans une nouvelle release immuable `soryos-local-*` | `workflow_dispatch` |
| Miroir LordOS | `SoryOS-org/soryos-apt` · `publish-mirror.yml` | Miroir vérifié des paquets LordOS hors Qwen dans `apt-mirror-*` | `workflow_dispatch` |
| Gateway | `SoryOS-org/soryos-apt` · `deploy-gateway.yml` | Tests puis déploiement du Worker Cloudflare | `workflow_dispatch` |
| Pages | `SoryOS-org/soryos-apt-pages` · `publish-pages.yml` | Fusionne les releases, signe `soryos-stable`, déploie Pages | `workflow_dispatch` ou `workflow_call` |
| Orchestrateur | `tools/release/soryos-apt-publish.sh` | Enchaîne, attend et vérifie toutes les étapes | Manuel / CI locale |

Secrets GitHub utilisés (noms uniquement — aucune valeur n’est lue ni affichée par
le script) :

| Dépôt | Secret | Usage |
| --- | --- | --- |
| `soryos-apt` | `CLOUDFLARE_API_TOKEN` | Déploiement Worker |
| `soryos-apt` | `CLOUDFLARE_ACCOUNT_ID` | Déploiement Worker |
| `soryos-apt-pages` | `SORYOS_APT_SIGNING_KEY` | Signature OpenPGP SoryOS |
| `soryos-apt-pages` | `SORYOS_APT_SIGNING_PASSPHRASE` | Déverrouillage de la clé de signature |
| `SoryOS` | `SORYOS_CODE_SIGNING_KEY_PEM` | Signature de code SoryOS |

---

## 4. Cycle de publication d’un build SoryOS

C’est le mode par défaut du script (`--mode soryos`).

```mermaid
sequenceDiagram
    autonumber
    participant Dev as Développeur
    participant Script as soryos-apt-publish.sh
    participant SRC as SoryOS-org/SoryOS
    participant LOCAL as Build local<br/>./build-manager
    participant APT as SoryOS-org/soryos-apt
    participant PAGES as SoryOS-org/soryos-apt-pages
    participant GH as GitHub Pages
    participant CF as Cloudflare Worker

    Dev->>Script: --source-release soryos-pkgs-... [--build-manager packages] --yes
    Script->>SRC: Vérifie release publiée + 6 paquets cœur (aucun modèle IA)
    Script->>APT: Calcule le prochain tag soryos-local-*
    opt Optionnel : --build-manager packages (ou alias run|resume)
        Script->>LOCAL: Exécute ./build-manager packages (sans ISO)
        LOCAL-->>Script: Paquets cœur .deb prêts, aucune ISO construite
    end
    Script->>LOCAL: ./build-manager packages-status (4/4 étapes paquets à jour)
    Script->>LOCAL: Présence + validité des six .deb cœur de iso/out/ (aucun modèle IA)
    Script->>APT: workflow run publish-soryos-packages.yml
    APT-->>Script: Run terminé + release soryos-local-* publiée
    Script->>PAGES: workflow run publish-pages.yml<br/>(mirror_tag + package_release_tag)
    PAGES->>APT: Télécharge tous les soryos-local-* publiés
    PAGES->>PAGES: Fusionne index + asset-map, signe InRelease/Release.gpg
    PAGES->>GH: Déploie le site et les métadonnées
    Script->>GH: Vérifie InRelease GPG + asset-map.json
    Script->>CF: Vérifie InRelease + redirections paquets SoryOS et Qwen
```

### Étape 1 — Validation de la release source

Le script vérifie que la release `soryos-pkgs-*` :

- est publiée (pas un brouillon) ;
- contient les six paquets attendus :
  `lordos`, `lordos-hwdata`, `lordos-themes`, `lordos-rclone`,
  `lordos-machines`, `lordos-databases` ;
- ne contient que des noms de paquets autorisés et des architectures
  `amd64`, `arm64` ou `all` ;
- ne contient **aucun paquet de modèle IA** (`lordos-ai-*`, `lordos-llm-*`,
  `lordos-voice-*`) : ces paquets s’installent depuis **Réglages → IA**, jamais
  pendant le build ;
- ne contient pas de doublon `paquet:architecture` ;
- a une version `lordos` cohérente entre ses assets.

La version dpkg détectée (par exemple `0.8.10.2`) sert à proposer le tag :

```text
soryos-local-<version>-<n>
```

Le numéro `n` est le prochain entier libre. Les tags existants ne sont jamais
réutilisés.

### Contrôle du build local avant publication

En modes `soryos` et `all`, sauf `--skip-build-check`, le script vérifie que le
build local des paquets cœur est complet et sain avant de déclencher le moindre
workflow :

1. **Optionnel — construire d’abord :** avec `--build-manager packages`, ou
   ses alias `--build-manager run` et `--build-manager resume`, le script
   exécute `./build-manager packages` après confirmation et avant les
   contrôles. Ce mode construit les sources, les binaires natifs, les bundles
   du bureau et les six paquets cœur `.deb` dans `iso/out/` ; il n’appelle
   jamais `tools/iso/build.sh`, ne construit pas d’ISO, ne lance pas QEMU et
   ne télécharge aucun modèle IA.
2. **État du Build Manager :** `./build-manager packages-status` doit afficher
   `(4/4 étapes terminées)` et les quatre étapes `sources`, `native`,
   `frontend` et `packages` `à jour` (empreintes et sorties valides). Un build
   incomplet, interrompu, périmé ou limité à l’ISO est refusé.
3. **Vérification des `.deb` :** pour chacun des six assets `.deb` de la release
   source, le script vérifie que le fichier de même nom existe dans
   `~/.cache/lordos-build-manager/<id-du-dépôt>/iso/out/`, qu’il n’est pas vide,
   que `dpkg-deb` y lit un nom de paquet et une architecture valides, et qu’il
   ne s’agit pas d’un paquet de modèle IA (`lordos-ai-*`, `lordos-llm-*`,
   `lordos-voice-*`). Le SHA-256 local n’est pas comparé aux assets signés de la
   CI : un build local non signé ne peut pas produire les mêmes octets. La
   release source signée reste l’autorité publiée par le workflow GitHub. Le
   dossier `iso/out/` ne contient que des paquets cœur ici ; aucune ISO n’y est
   requise.

Le script ne télécharge **aucun** paquet ni modèle pour ce contrôle et ne
construit jamais l’ISO live. En `--dry-run`, le contrôle est exécuté en lecture
seule et un échec est signalé comme avertissement sans lancer ni build ni
publication. Avec `--build-manager`, le dry-run affiche seulement l’action qui
serait exécutée (`./build-manager packages`, sans ISO).

### Étape 2 — Release immuable des paquets SoryOS

Le workflow `publish-soryos-packages.yml` :

1. télécharge les `.deb` depuis `SoryOS-org/SoryOS` ;
2. revérifie les noms et architectures ;
3. crée une release GitHub immuable `soryos-local-*` dans `soryos-apt` ;
4. téléverse les `.deb` puis publie la release.

Le script attend la fin du run et compare la liste des assets publiés avec les
assets source.

### Étape 3 — Métadonnées APT et GitHub Pages

Le workflow `publish-pages.yml` :

1. importe et vérifie les index signés LordOS ;
2. vérifie que les assets de la release miroir correspondent aux SHA-256 signés ;
3. télécharge **toutes** les releases `soryos-local-*` publiées, de la plus
   ancienne à la plus récente ;
4. fusionne les paquets SoryOS dans la suite `soryos-stable` et met à jour
   `asset-map.json` ;
5. importe la clé de signature SoryOS et signe `Release`, `InRelease`,
   `Release.gpg` ;
6. déploie le site GitHub Pages.

> **Cumulativité :** le workflow Pages fusionne désormais toutes les releases
> `soryos-local-*`. Une nouvelle publication ne fait donc pas disparaître les
> builds SoryOS précédemment publiés.

### Étape 4 — Déploiement du Worker (optionnel)

Avec `--deploy-gateway`, le script déclenche `deploy-gateway.yml`, qui :

1. exécute les tests Worker et la génération locale du dépôt ;
2. exécute un test d’intégration APT dans Debian 13 via le gateway ;
3. déploie le Worker avec les secrets Cloudflare existants.

Cette étape n’est pas nécessaire pour une publication de paquets, car le Worker
sert le même contrat et lit les métadonnées Pages mises à jour.

---

## 5. Publication d’un nouveau miroir LordOS

Le mode `--mode mirror` cible **uniquement** un nouveau miroir amont. Il est
volontairement distinct du mode par défaut car le transfert est très lourd.

```mermaid
flowchart TD
    A["--mode mirror<br/>--mirror-tag apt-mirror-AAAA.MM.JJ-N"] --> B{"Tag déjà publié ?"}
    B -->|oui| STOP["Refus : release immuable"]
    B -->|non / brouillon| C["publish-mirror.yml<br/>vérifie signature LordOS"]
    C --> D["Télécharge + vérifie SHA-256<br/>~13,8 Gio hors Qwen"]
    D --> E["Release apt-mirror-* publiée"]
    E --> F["publish-pages.yml<br/>miroir + toutes les releases locales"]
    F --> G["Vérifications Pages + GPG + Worker"]
```

Caractéristiques :

- les deux paquets Qwen sont exclus par `config/upstream-exceptions.json` ;
- le workflow peut reprendre un brouillon existant ;
- le transfert peut durer plusieurs heures ;
- le timeout par défaut du script pour cette étape est de **25 200 s (7 h)** ;
- une release miroir publiée n’est jamais modifiée.

Commande type :

```bash
tools/release/soryos-apt-publish.sh \
  --mode mirror \
  --mirror-tag apt-mirror-2026.12.21-1 \
  --yes
```

---

## 6. Utilisation du script

### Prérequis

```bash
gh auth status    # connecté au compte autorisé
node --version    # Node.js disponible
gpg --version     # vérification des signatures
curl --version
```

Avant de publier, construire les applications et les paquets cœur exactement comme le Build Manager, sans ISO :

```bash
./build-manager packages      # sources, natif, bureau et six .deb cœur (sans ISO ni QEMU)
./build-manager packages-status   # contrôle des 4 étapes paquets
```

Le script peut aussi lancer cette étape lui-même avec
`--build-manager packages`, ou ses alias `--build-manager run` et
`--build-manager resume` : dans tous les cas il exécute
`./build-manager packages`, jamais `run`/`resume` ni `tools/iso/build.sh`. Il
vérifie ensuite automatiquement `./build-manager packages-status` (4/4 étapes
paquets à jour : `sources`, `native`, `frontend`, `packages`) et que les six
`.deb` cœur de `iso/out/` sont présents et valides, sans aucun paquet de modèle
IA. `--skip-build-check` désactive ce contrôle pour un cas exceptionnel
seulement. Aucune ISO live n’est jamais construite ni publiée par ce script.

`./build-manager` ne construit **aucun modèle IA** (ni en mode `packages`, ni en
mode `run`/`resume`) : Whisper, Real-ESRGAN, Qwen et les voix s’installent à la
demande depuis **Réglages → IA**.

### Aide

```bash
tools/release/soryos-apt-publish.sh --help
```

### Options

| Option | Description | Défaut |
| --- | --- | --- |
| `--mode soryos\|mirror\|all` | Nature de la publication | `soryos` |
| `--source-release TAG` | Release `soryos-pkgs-*` source | Dernière publiée |
| `--release-tag TAG` | Tag cible `soryos-local-*` | Calculé automatiquement |
| `--mirror-tag TAG` | Miroir de base ou nouveau miroir | `apt-mirror-2026.12.17-1` en mode `soryos` ; calculé en mode `mirror`/`all` |
| `--pages-upstream-base-url URL` | Base https des index signés reconstruits par Pages. Par défaut l’index LordOS live ; `https://soryos-org.github.io/soryos-apt-pages/` reconstruit depuis le snapshot Pages déjà publié, identique au miroir immuable (utile quand LordOS publie de nouveaux fichiers avant un refresh explicite du miroir) | `https://lordos.org/apt/` (live) |
| `--build-manager packages\|run\|resume` | Exécute `./build-manager packages` (paquets cœur, sans ISO ; alias `run`/`resume` acceptés) avant le contrôle local et la publication (modes `soryos`/`all`) | Désactivé |
| `--skip-build-check` | Ignore le contrôle `./build-manager packages-status` 4/4 et la vérification des six `.deb` cœur | Désactivé (contrôle actif en modes `soryos`/`all`) |
| `--deploy-gateway` | Redéploie le Worker | Désactivé |
| `--dry-run` | Affiche le plan et vérifie sans rien modifier | Désactivé |
| `--yes` | Supprime la confirmation interactive | Désactivé |
| `--resume` | Réutilise un `--release-tag` existant si ses SHA-256 correspondent à la source, puis reprend à l’étape Pages | Désactivé |
| `--allow-same-version` | Autorise une nouvelle release pour une version dpkg déjà publiée | Désactivé |
| `--skip-verify` | Ignore les contrôles post-publication | Désactivé |
| `--timeout SECONDS` | Timeout par étape | 1800 s (miroir : 25200 s) |
| `-h`, `--help` | Affiche l’aide | — |

### Exemples

```bash
# 1. Vérifier le plan sans aucun effet de bord
tools/release/soryos-apt-publish.sh --dry-run

# 1b. Afficher le plan avec exécution prévue du Build Manager
#     (le dry-run affiche l'action mais n'exécute ni build ni workflow)
tools/release/soryos-apt-publish.sh \
  --source-release soryos-pkgs-50460195689-1 \
  --build-manager packages \
  --dry-run

# 1c. Construire les applications et les .deb cœur (sans ISO), contrôler puis publier
tools/release/soryos-apt-publish.sh \
  --source-release soryos-pkgs-50460195689-1 \
  --build-manager packages \
  --yes

# 1d. Reprendre un build de paquets interrompu, contrôler puis publier
#     (les alias --build-manager run|resume exécutent aussi ./build-manager packages)
tools/release/soryos-apt-publish.sh \
  --source-release soryos-pkgs-50460195689-1 \
  --build-manager resume \
  --yes

# 2. Publier la dernière release source détectée (build local déjà à jour)
tools/release/soryos-apt-publish.sh --yes

# 3. Publier explicitement un build et autoriser le même numéro de version
tools/release/soryos-apt-publish.sh \
  --source-release soryos-pkgs-50460195689-1 \
  --release-tag soryos-local-0.8.10.2-2 \
  --allow-same-version \
  --dry-run

# 4. Publier puis redéployer le Worker
tools/release/soryos-apt-publish.sh --deploy-gateway --yes

# 5. Reprendre une publication dont l'étape Pages a échoué
#    (la release locale existante est réutilisée uniquement si tous les SHA-256 correspondent)
tools/release/soryos-apt-publish.sh \
  --source-release soryos-pkgs-50460195689-1 \
  --release-tag soryos-local-0.8.10.2-2 \
  --resume \
  --yes

# 6. Nouveau miroir LordOS complet
tools/release/soryos-apt-publish.sh --mode mirror --yes
```

### Déroulement interne

```mermaid
stateDiagram-v2
    [*] --> Preflight
    Preflight --> Validation
    Validation --> Plan : dry-run
    Plan --> [*]
    Validation --> Confirmation
    Confirmation --> Annule : non
    Confirmation --> BuildLocal : oui
    BuildLocal --> ExecuterBuild : --build-manager packages (ou run/resume)
    BuildLocal --> ControleLocal : deja construit
    ExecuterBuild --> ControleLocal
    ControleLocal --> PublicationPaquets : packages-status 4/4 + six .deb cœur valides ou --skip-build-check
    ControleLocal --> Refus : build absent, perime ou divergent
    PublicationPaquets --> PublicationPages
    PublicationPages --> Verification
    Verification --> Resume
    Resume --> [*]
    Refus --> [*]
    Annule --> [*]
```

Le script :

- utilise un verrou local pour empêcher deux publications simultanées ;
- exécute optionnellement `./build-manager packages` (jamais `run`/`resume` ni
  l’ISO live) avant de publier ;
- refuse la publication si le build local des paquets n’est pas à jour, si un
  des six `.deb` cœur manque ou est invalide, ou si un paquet de modèle IA est
  présent (sauf `--skip-build-check`) ;
- vérifie les SHA-256 avant toute reprise avec `--resume` ;
- affiche l’ID et l’URL de chaque run GitHub Actions ;
- s’arrête immédiatement au premier échec ;
- nettoie ses fichiers temporaires et son verrou à la sortie ;
- ne lit, n’écrit et n’affiche aucun secret ou jeton.

### Sortie type d’un `--dry-run`

```text
==> Preflight: outils, authentification GitHub et acces aux depots
   OK Preflight OK

==> Resolution de la release source SoryOS
   - Derniere release source detectee: soryos-pkgs-50460195689-1
   OK Release source valide: soryos-pkgs-50460195689-1 (version 0.8.10.2, 6 paquets, 6 artefacts)

==> Resolution du tag de release APT soryos-local-*
   - Tag calcule automatiquement: soryos-local-0.8.10.2-2
   OK Release APT cible: soryos-local-0.8.10.2-2

PLAN DE PUBLICATION SORYOS APT
  ...
  Build local avant          non execute (--build-manager packages pour le lancer)
  Controle build local       packages-status 4/4 + six .deb coeur valides (aucun modele IA)
  ISO live                   jamais construite ni publiee par ce script

Etapes prevues:
  [1/2] Publier publish-soryos-packages.yml (...) -> SoryOS-org/soryos-apt
  [2/2] Mettre a jour et signer les metadonnees + deployer GitHub Pages (...) -> SoryOS-org/soryos-apt-pages

[DRY-RUN] Aucun workflow declenche, aucune modification effectuee.
```

En `--dry-run` sans `--build-manager`, le contrôle du build local est exécuté en
lecture seule ; s’il échoue, un avertissement est affiché et le code de sortie
reste `0` car aucune publication réelle n’a lieu. Avec `--skip-build-check`, ce
contrôle est sauté.

---

## 7. Vérifications post-publication

Après le workflow Pages, le script exécute automatiquement les contrôles
suivants :

| Contrôle | Méthode | Échec si |
| --- | --- | --- |
| Release paquets publiée | API GitHub | Brouillon, absence d’assets, différence avec les assets source |
| Release miroir publiée | API GitHub | Brouillon ou absence d’assets |
| `asset-map.json` à jour | Téléchargement HTTP + validation JSON | Pas d’entrée vers le nouveau tag local, `releaseTag` incohérent, Qwen présent |
| Exclusions Qwen | Validation JSON | Un paquet Qwen apparaît dans `assets` ou n’est plus dans `excludedPackages` |
| Signature `InRelease` | `gpg --verify` avec le keyring SoryOS publié | Signature absente ou invalide |
| Signature `Release.gpg` | `gpg --verify` | Signature absente ou invalide |
| Métadonnées via Worker | Téléchargement + `gpg --verify` | Le Worker ne sert pas l’index signé |
| Redirection paquet SoryOS | Requête Worker | Pas de `302` vers l’asset GitHub attendu |
| Redirection paquet Qwen | Requête Worker | Pas de `302` vers `lordos.org/apt/pool/...` |

En cas de propagation Pages légèrement retardée, la vérification de
`asset-map.json` réessaie automatiquement pendant environ deux minutes.

---

## 8. Sécurité et immutabilité

### Secrets

- Le script n’accède jamais aux fichiers d’identifiants ni aux valeurs des
  secrets.
- L’authentification locale repose uniquement sur `gh auth` déjà configuré.
- Les secrets Cloudflare et de signature restent stockés dans GitHub Actions.

### Releases immuables

- Un tag `soryos-local-*` ou `apt-mirror-*` déjà publié est refusé.
- Un brouillon de miroir peut être repris par le workflow de miroir.
- Une release publiée n’est jamais modifiée ni supprimée.
- Si une version dpkg existe déjà dans une release locale antérieure,
  le script avertit et exige `--allow-same-version` pour continuer en
  connaissance de cause.

### Bonnes pratiques

- Toujours lancer `--dry-run` avant une première publication ou un nouveau type
  de release.
- Ne jamais coller de jeton dans une variable d’environnement ou un log.
- Utiliser `--yes` uniquement dans un contexte automatisé maîtrisé.

---

## 9. Dépannage

| Symptôme | Cause probable | Solution |
| --- | --- | --- |
| `gh n'est pas authentifie` | Session `gh` expirée | `gh auth status`, puis se reconnecter |
| `Acces GitHub impossible au depot ...` | Permission ou réseau | Vérifier le compte et l’accès aux trois dépôts |
| `Paquet requis absent de la release source` | Build incomplet | Relancer le build SoryOS ou choisir une autre release |
| `Build local incomplet ou obsolete` | `./build-manager packages-status` n’affiche pas 4/4 étapes paquets terminées | Lancer `./build-manager packages`, ou utiliser `--build-manager packages` |
| `Build local obsolete: ... 4 etapes paquets « à jour »` | Une étape paquets est périmée (empreinte ou sortie modifiée) | Reconstruire avec `./build-manager packages` |
| `Sortie des paquets coeur du build local introuvable: .../iso/out` | Build Manager `packages` jamais terminé sur ce dépôt | Exécuter `./build-manager packages` avant de publier |
| `Paquet local absent` / `Paquet local vide` / `Paquet Debian invalide` | Un des six `.deb` cœur manque ou est corrompu | Refaire le build avec `./build-manager packages` |
| `Paquet de modele IA interdit` | Un paquet `lordos-ai-*`, `lordos-llm-*` ou `lordos-voice-*` traîne dans `iso/out/` | Le supprimer de `iso/out/` ; les modèles viennent uniquement de Réglages → IA |
| `--build-manager n'est utilisable qu'avec --mode soryos ou --mode all` | Option utilisée en mode miroir | Retirer `--build-manager` pour `--mode mirror` |
| `Tag ... existe deja` | Tag immuable déjà publié | Utiliser le prochain numéro ou laisser le calcul automatique |
| `Version ... deja publiee` | Même version dpkg dans une ancienne release locale | Vérifier le build puis ajouter `--allow-same-version` |
| Run paquets en échec | Validation amont ou téléversement | `gh run view <id> --repo SoryOS-org/soryos-apt --log-failed` |
| Run Pages en échec (`release contains N assets; expected M`) | LordOS a publié de nouveaux fichiers après le snapshot du miroir immuable | Reconstruire depuis le snapshot Pages déjà publié avec `--pages-upstream-base-url https://soryos-org.github.io/soryos-apt-pages/`, ou faire un refresh explicite du miroir |
| Run Pages en échec (autre) | Signature, fusion ou déploiement Pages | `gh run view <id> --repo SoryOS-org/soryos-apt-pages --log-failed`, puis relancer avec `--resume --release-tag <tag>` |
| `asset-map.json ne reflete pas encore...` | Propagation Pages en cours | Attendre puis relancer le contrôle ou vérifier le run Pages |
| Redirection Qwen incorrecte | Configuration Worker modifiée | Vérifier `worker/index.mjs` et redéployer le Worker |
| Timeout miroir | Transfert volumineux toujours en cours | Relancer avec un timeout adapté ou reprendre le brouillon |

---

## 10. Checklist de publication

### Avant

- [ ] `gh auth status` valide
- [ ] Build local des applications et paquets cœur terminé via `./build-manager packages` (ou lancé par `--build-manager packages|run|resume`) — sans ISO live
- [ ] Contrôle local OK : `./build-manager packages-status` affiche 4/4 étapes paquets à jour et les six `.deb` cœur de `iso/out/` sont présents, valides et sans paquet de modèle IA
- [ ] Aucune ISO live construite (`tools/iso/build.sh` non exécuté) et aucun modèle IA téléchargé ou construit pendant le build (ils viennent de Réglages → IA)
- [ ] Release source `soryos-pkgs-*` publiée et complète
- [ ] `--dry-run` relu et validé
- [ ] Confirmation qu’aucun tag immuable n’est réutilisé
- [ ] Rappel : les deux paquets Qwen restent sur LordOS

### Pendant

- [ ] Workflow `Publish SoryOS-built Debian packages` en succès
- [ ] Workflow `Publish SoryOS APT metadata to GitHub Pages` en succès
- [ ] (Optionnel) Workflow `Test and deploy SoryOS APT gateway` en succès

### Après

- [ ] Release `soryos-local-*` publiée avec tous ses `.deb`
- [ ] `InRelease` et `Release.gpg` vérifiés par GPG
- [ ] `asset-map.json` pointe vers la nouvelle release locale
- [ ] Aucun paquet Qwen dans `asset-map.json`
- [ ] Le Worker redirige un paquet SoryOS vers GitHub Releases
- [ ] Le Worker redirige `lordos-llm-qwen3-1.7b` vers LordOS
- [ ] Le site Pages et le gateway répondent en HTTP 200

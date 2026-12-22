# Construire LordOS progressivement sur cette machine

Depuis Debian 13, lance `./build-manager run`. Le manager vérifie les prérequis, construit les étapes une par une, conserve leur état et leurs journaux, puis propose un démarrage QEMU facultatif. Il n’installe pas de paquets, ne crée pas de swap et ne modifie pas les paramètres du système.

Pour ne construire que les applications et les paquets `.deb` cœur sans jamais assembler l’ISO live — le chemin utilisé par la publication APT — lance `./build-manager packages`. Il suit les étapes sources, natif et bureau, puis exécute uniquement les scripts `tools/iso/mkdeb*.sh` pour produire les six paquets cœur dans `iso/out/`. Il n’appelle jamais `tools/iso/build.sh`, ne demande pas root, ne construit aucune ISO et ne propose pas QEMU. Son contrôle des prérequis n’exige pas les outils ISO/GRUB (`debootstrap`, `mksquashfs`, `xorriso`, `grub-mkrescue`, `mformat`, `lintian`). Les modèles IA ne sont construits ni par `run`/`resume` ni par `packages`.

L’assemblage ISO est la seule étape qui nécessite root : `tools/iso/build.sh` crée un chroot, monte des systèmes de fichiers et fabrique l’image. Cette étape reste attachée au terminal afin que sudo puisse demander son mot de passe au moment de lancer la construction. Le compte doit être autorisé à exécuter le shell de construction en root ; un droit sudo limité à `apt`/`apt-get` ne suffit pas. Après avoir corrigé les droits, `./build-manager resume` reprend directement à l’ISO puisque les étapes précédentes restent validées.

Debian est installé dans `/opt/sory-runtime/rootfs`; le dépôt de `/home/SoryOS` y est partagé. Le lanceur `./build-manager` détecte SliTaz et transmet automatiquement les commandes autorisées au chroot Debian, en demandant le mot de passe SliTaz. Le manager s’exécute sous `SoryOS`, pas en root. Il reste possible d’ouvrir un terminal Debian avec le profil TazTerm `lordos-debian-shell`.

Le pont root `tools/build-manager-enter-debian` est installé ici dans `/usr/local/sbin/lordos-build-manager-enter`. Sur une autre installation SliTaz, installe-le une fois avec `sudo install -o root -g root -m 755 tools/build-manager-enter-debian /usr/local/sbin/lordos-build-manager-enter`. Le shell Debian configuré est également ajusté pour inclure `/usr/sbin` et `/sbin` dans son `PATH`, nécessaires à `debootstrap`.

Le DNS du chroot est lié à `/etc/resolv.conf` de SliTaz au démarrage du pont. Ce poste n’a pas de route IPv6 ; `/etc/apt/apt.conf.d/99force-ipv4` force donc APT à utiliser IPv4 dans Debian.

## Le déroulement

`run` et `resume` exécutent le flux complet jusqu’à l’ISO :

```mermaid
flowchart TD
    P[Contrôle Debian, dépendances et mémoire]
    S[1. Sources épinglées<br/>audio.cpp, NCNN, whisper.cpp]
    N[2. Binaires natifs<br/>make -C server -j1]
    F[3. Bundles modifiés du bureau<br/>thèmes, hôtes, apps isolées]
    I[4. Assemblage ISO<br/>tools/iso/build.sh]
    Q[Test QEMU interactif facultatif]
    P --> S --> N --> F --> I --> Q
    N --> T[lord-tts<br/>audio.cpp]
    N --> U[lord-upscale<br/>NCNN]
    N --> W[lord-stt<br/>whisper.cpp]
```

`packages` (utilisé par `soryos-apt-publish.sh`) s’arrête avant l’ISO :

```mermaid
flowchart TD
    P[Contrôle Debian, dépendances et mémoire]
    S[1. Sources épinglées]
    N[2. Binaires natifs]
    F[3. Bundles du bureau]
    K[4. Paquets cœur .deb<br/>mkdeb.sh, hwdata, themes, machines, databases, rclone]
    P --> S --> N --> F --> K
```

Le projet possède déjà un graphe natif complet dans `server/Makefile` et `server/mk/*.mk`. Le manager le laisse faire son travail au lieu de recopier ses dépendances dans un second système.

| Étape | Ce qu’elle produit | Reprise |
|---|---|---|
| Sources épinglées | Versions vérifiées d’audio.cpp, NCNN et whisper.cpp | Les fetchers locaux ne téléchargent rien si la bonne version est déjà présente |
| Compilation native | `lord-server`, services et assistants requis par les paquets | Make réutilise les objets terminés et reprend les cibles manquantes |
| Bundles du bureau | Bundles de chaque thème, hôtes d’applications/thèmes et apps système isolées | Chaque cible a sa propre empreinte d’entrées et de sorties ; seuls les bundles touchés sont reconstruits |
| Paquets cœur (`packages`) | Les six `.deb` cœur dans `iso/out/` : `lordos`, `lordos-hwdata`, `lordos-themes`, `lordos-machines`, `lordos-databases`, `lordos-rclone` — sans ISO, sans QEMU, sans modèle IA | Chaque `.deb` est comparé à l’artefact enregistré (nom, taille, date, SHA-256) ; les étapes sources/natif/bureau déjà valides sont sautées |
| ISO (`run`/`resume`) | ISO amd64, paquets `.deb`, manifeste des sources et checksum | Une ISO identique et vérifiée est ignorée |

### Pourquoi la compilation est séquentielle

Les dépendances les plus lourdes sont audio.cpp, NCNN et whisper.cpp. Leurs règles CMake demandent directement `nproc`, ce qui dépasserait la limite de `make -j1`. Le manager ajoute donc un `nproc` privé qui renvoie 1 et définit `MAKEFLAGS=-j1` ainsi que `CMAKE_BUILD_PARALLEL_LEVEL=1`. Le générateur déjà enregistré dans chaque dossier CMake est conservé. Il n’y a qu’un seul builder lourd actif.

Le backend Vulkan de TTS génère un très gros fichier C++ (`mul_mm.comp.cpp`) : le noyau a déjà tué `cc1plus` après qu’il a consommé environ 3,4 Gio sur cette machine de 4 Gio. Le Build Manager désactive maintenant ce backend audio automatiquement si la machine a moins de 8 Gio au total ou moins de 6 Gio disponibles ; le moteur TTS reste compilé avec son backend CPU. Sur une machine plus grande, Vulkan s’active automatiquement. On peut forcer le réglage avec `TTS_VULKAN=0` ou `TTS_VULKAN=1 ./build-manager resume`. Forcer Vulkan sur cette machine de 4 Gio peut reproduire l’OOM.

Le terminal Debian ajoute aussi `~/.local/bin` et `~/.opencode/bin` au `PATH`. Les commandes `codex` et `opencode` sont déjà installées dans le dossier personnel de `SoryOS` et deviennent disponibles dans les nouveaux shells Debian.

Les dossiers CMake `server/build/audiocpp`, `server/build/ncnn` et `server/build/whispercpp` gardent les objets partiels. Les journaux déjà présents indiquaient NCNN à 56 %, whisper.cpp à 95 % et audio.cpp à 25 % : Make/CMake peut reprendre ces objets si les sources et options n’ont pas changé.

`doctor` vérifie aussi les dépendances réelles exigées par les scripts de paquetage : Wayland, GBM/EGL/GLES, OpenSSL, libsrtp2, usrsctp, FreeRDP 3, FFmpeg/VA, Poppler, libarchive, Cairo/FreeType, Tesseract, PipeWire, clang/BPF, systemd et MinGW. Vulkan/glslc n’est requis que lorsque le backend audio Vulkan est actif (plus de 8 Gio de RAM totale et 6 Gio disponibles) ; sur une machine de 4 Gio, le backend CPU est utilisé et ces outils ne bloquent pas. Il affiche les commandes manquantes et les paquets Debian correspondants. WPE WebKit reste optionnel et séparé du live ISO.

## Commandes

Depuis la racine du dépôt, dans Debian 13 :

```sh
cd ~/Desktop/SoryOS
./build-manager plan       # étapes et mémoire disponible (flux ISO complet)
./build-manager plan packages  # plan du build des paquets cœur seuls
./build-manager doctor     # prérequis manquants
./build-manager run        # construire et proposer QEMU à la fin
./build-manager packages   # sources, natif, bureau et six .deb cœur (sans ISO ni QEMU)
./build-manager packages-status  # progression des 4 étapes paquets
./build-manager status     # progression et prochaine étape du flux ISO
./build-manager resume     # reprendre après un échec du flux ISO
./build-manager logs native
./build-manager logs packages
./build-manager qemu       # démarrer l’ISO la plus récente
./build-manager clean      # effacer uniquement état et journaux du manager
```

Le mode `packages` reprend automatiquement les étapes déjà valides : après un échec, corrige la cause puis relance `./build-manager packages`. Le script de publication APT appelle ce mode (ou ses alias `--build-manager run|resume`, qui exécutent aussi `./build-manager packages`) et vérifie ensuite `./build-manager packages-status`. Il ne lance jamais `run`/`resume` ni l’ISO.

Pendant le build, l’affichage indique le numéro de l’étape, une barre de progression, sa description, sa durée et le chemin du journal. Make/CMake continuent d’afficher leurs propres pourcentages dans le journal natif. En cas d’échec, les étapes suivantes ne démarrent pas ; corrige la cause puis exécute `./build-manager resume` pour le flux ISO complet, ou `./build-manager packages` pour le flux des paquets cœur seuls.

### Progression détaillée

Le Build Manager affiche aussi les sous-étapes en cours. Le bureau annonce le nombre de bundles terminés ; les sources lourdes avancent par 3 fetchers. Dans l’ISO, APT publie les pourcentages de téléchargement et d’installation, et mksquashfs affiche le pourcentage de compression. debootstrap, la configuration, l’initramfs et GRUB ne fournissent pas tous un pourcentage : le manager affiche alors l’activité du journal ou la phase et son temps écoulé, sans fabriquer un pourcentage. La commande ./build-manager status affiche également la sous-étape ISO active.

## État et ressources

L’état et les journaux sont enregistrés dans `~/.cache/lordos-build-manager/<id-du-dépôt>/`. Une étape est sautée seulement si son empreinte d’entrée correspond et si ses fichiers de sortie sont valides. Le bureau est suivi par cible : une modification d’un thème ne reconstruit que ce thème ; une modification d’une app intégrée reconstruit les thèmes qui l’embarquent ; une modification d’une app isolée reconstruit son paquet système. Les manifestes de code sont contrôlés après ces bundles. `status` et `plan` recalculent les empreintes et signalent les composants périmés. `packages-status` et `plan packages` font le même contrôle sur le flux `sources`, `natif`, `bureau`, `paquets`. `resume` et `packages` refont cette vérification depuis le début, gardent les composants validés, puis reprennent la première cible ou étape nécessaire dans l’ordre des dépendances. Les empreintes tiennent compte des sources, options, versions des outils/paquets et révisions épinglées ; le flux `packages` exclut volontairement `tools/iso/build.sh` de l’empreinte des paquets.

Le flux `packages` partage `iso/out/` avec le flux ISO pour les paquets cœur, mais ne crée ni chroot, ni image SquashFS, ni ISO. L’étape `packages` enregistre les six `.deb` produits (nom, taille, date, SHA-256) ; `packages-status` exige que les quatre étapes `sources`, `native`, `frontend` et `packages` soient `à jour`. La présence d’une ISO n’est pas requise et aucune ISO n’est jamais produite dans ce mode.

La première utilisation de ce suivi par cible ne possède pas d’empreintes individuelles héritées de l’ancien état global : les bundles du bureau existants seront donc reconstruits une fois et enregistrés. Ensuite une modification localisée ne relance que ses cibles dépendantes. Un ISO ancien sans fiche d’artefact vérifiée est aussi reconstruit une fois ; les prochains `status` comparent son nom, sa taille, sa date et le SHA-256 validé à la fin de l’assemblage.

La compilation et l’ISO gardent au moins 768 MiB disponibles. Si cette réserve est franchie pendant trois vérifications consécutives, le manager envoie SIGINT à l’étape et note la cause. La compression SquashFS est limitée à un processeur et 256 MiB de cache pour réduire sa consommation ; pendant cette phase, le manager affiche la taille produite toutes les 30 secondes. Le système Debian configuré est conservé avec une empreinte de ses entrées, donc une interruption pendant SquashFS reprend à cette étape. Pour changer la réserve : `LORDOS_BUILD_MIN_AVAILABLE_MB=900 ./build-manager run` (ou `./build-manager packages`).

Le test QEMU utilise 2 vCPU et 2 Gio de RAM, et ne démarre que si au moins 2,5 Gio sont disponibles pour laisser de la marge au système hôte. Il utilise OVMF si disponible, puis KVM si accessible, sinon TCG. Le test ouvre une fenêtre graphique à fermer manuellement.

`clean` supprime seulement les journaux et l’état du manager. Il garde `server/build`, `node_modules`, les sources téléchargées, les bundles générés, les paquets et l’ISO afin de ne pas effacer les résultats intermédiaires.

## Réseau et limites de reprise

La compilation locale peut fonctionner hors ligne si les paquets Debian requis, `node_modules` et les sources épinglées sont déjà présents. Le manager ne lance jamais `npm install` et ne modifie ni `package.json` ni `package-lock.json`.

Le mode `packages` n’exécute ni `debootstrap` ni `apt` dans un chroot. Il peut encore télécharger les sources épinglées manquantes à l’étape 1 ou le paquet rclone signé à l’étape 4 s’il n’existe pas déjà ; une fois présents, il réutilise le paquet rclone existant dans `iso/out/`.

Une ISO nouvelle ou modifiée nécessite encore les miroirs Debian : `tools/iso/build.sh` télécharge les paquets via `debootstrap` et `apt`. Le paquet rclone signé peut également nécessiter un téléchargement. Le manager réutilise une ISO inchangée et le paquet rclone déjà créé.

Le constructeur ISO conserve les archives `.deb` d’APT dans `~/.cache/lordos-build-manager/<id-du-dépôt>/iso/apt-cache/archives` et celles de debootstrap dans `iso/debootstrap-cache`, même après une construction réussie. `run` et `resume` réutilisent une archive si son paquet, sa version et son architecture correspondent exactement à la demande ; un nouveau paquet ou une nouvelle version doit être téléchargé. Ce cache reste hors du système SquashFS distribué. Le constructeur réutilise aussi le système Debian configuré après une interruption pendant la compression ou l’assemblage. L’empreinte vérifie le script de configuration, la liste des paquets et les paquets LordOS produits ; si ces entrées changent, le système live est reconstruit. Les index APT peuvent être rafraîchis séparément des archives de paquets.

## Vérifications déjà faites

Les commandes `plan`, `status` et `doctor` ont été testées depuis SliTaz et exécutées dans Debian 13.8. L’ancien DNS du chroot ne répondait plus ; le pont partage maintenant le résolveur de SliTaz. Comme le réseau n’a pas de route IPv6, APT est réglé sur IPv4. Les six paquets MinGW sont installés et `./build-manager doctor` passe toutes les vérifications. La compilation audio Vulkan a provoqué un OOM confirmé dans le journal noyau ; le Build Manager sélectionne maintenant le backend CPU pour éviter ce cas sur 4 Gio. Aucun nouveau build complet ni démarrage QEMU n’a été lancé.

# Alma — lenteur des réponses : analyse, causes et plan d'action

> Document d'étude technique (français), fondé sur le code présent dans ce dépôt au 2026-12-21.
> Objectif : comprendre pourquoi Alma répond lentement **en local comme avec une API cloud**, vérifier ce qui est réellement partagé entre les deux modes, lister les points faibles, et proposer un plan pour rendre Alma rapide, moderne, fiable et conforme aux garanties de sécurité existantes.
>
> **Portée / limites de l'étude** : lecture statique du code uniquement. Aucune mesure d'exécution, aucun test réseau, aucun build n'a été lancé. Les causes décrites ci-dessous sont donc des causes **vérifiées dans le code** ou des **hypothèses à confirmer par télémétrie** ; elles ne remplacent pas un profilage sur la machine concernée.

---

## 1. Résumé exécutif

Alma n'est pas lente « parce que le modèle est petit » ni « parce que le cloud serait branché à côté du moteur ». Le code montre que **le local et le cloud partagent le même moteur d'agent, la même boucle, le même prompt, le même schéma JSON, les mêmes outils, les mêmes cartes d'approbation et le même audit**. Seule **l'inférence** change : `llama.cpp` sandboxé en local, ou requête HTTPS vers un fournisseur cloud. C'est bien la bonne architecture et il faut la conserver.

La lenteur vient surtout de **six familles de coûts qui s'additionnent** :

1. **Une boucle agent séquentielle** : une commande = plusieurs appels complets au modèle, sans streaming. Chaque clic, texte ou valeur est d'abord proposé par le modèle, attend l'approbation humaine, s'exécute, puis redemande un nouvel appel modèle pour la suite ou la fin. Le cloud ne supprime donc pas les allers-retours : il les subit aussi, avec le réseau en plus.
2. **Un seul worker C sérialise tous les jobs LLM** : Alma local, Alma cloud, Sentinela, Writing, catalogue cloud, lecture `dpkg`, etc. passent dans une **file FIFO unique** (`engine.c`, `QUEUE = 8`). Un appel cloud « rapide » peut attendre derrière un chargement de modèle local, une génération locale, un scan de faits ou une récupération de catalogue.
3. **Le moteur local est arrêté après seulement 120 s d'inactivité** (`LLM_IDLE_MS`). Le prochain appel paie alors le démarrage de `llama-server` et le chargement de 1,3 Go (Qwen3 1.7B) ou 2,5 Go (Qwen3 4B). Or une carte d'approbation vit 2 minutes : une pause humaine naturelle peut tuer le moteur **au milieu d'une commande**.
4. **Le cache de prompt est désactivé en local** (`cache_prompt: false` dans `agent.c`/`engine.c`, `-cram 0` dans `llmjail.c`, `--no-warmup`). Chaque étape réévalue donc intégralement le même long texte système (règles, exemples, liste d'apps, schéma) sur CPU. En plus, le contexte est limité à 4096 tokens alors que les plafonds d'entrée (4 échanges, résultats 2400/900 car., 12 notes de skills, 64 apps) peuvent le dépasser.
5. **Le transport cloud repart de zéro à chaque étape** : DNS + TCP + TLS + lecture du coffre à clés + requête HTTP complète à chaque appel (`cloud.c`), sans `keep-alive`, sans cache de clé en mémoire, sans streaming, avec un délai HTTP de 30 s. Et pour beaucoup de fournisseurs, **le « raisonnement » du modèle cloud n'est pas désactivé** (seul Gemini reçoit `reasoning_effort: "low"`). Un modèle cloud lent ou « reasoning » peut donc être plus lent que le modèle local.
6. **Les inspections du bureau restent proposées au modèle, même quand le pré-pas automatique est désactivé** : `prestep: false` empêche le SDK de lire `windows` avant le premier appel, mais `windows`, `read_window` et `find` restent dans le schéma d'outils. La règle du prompt qui demande de répondre directement à un salut est une consigne au modèle, pas une interdiction appliquée par le code. Un modèle qui l'ignore peut donc réellement demander ces lectures avant de répondre.

S'y ajoutent deux problèmes plus spécifiques :

- **Les raccourcis déterministes d'Alma ne parlent que anglais / espagnol / portugais** (`openHint`, `isQuestion`, `chromeAsked`, `hasNumber` dans `sdk/almahandsmodel.js`). En français, « ouvre Notes » ou « ferme la fenêtre » ne bénéficient pas des raccourcis : appels modèle supplémentaires, et parfois garde-fou ou fermeture non reconnus.
- **Arrêter ou fermer une commande n'annule pas le job LLM en cours d'exécution** (`stopAlma` ne fait que poser des drapeaux et `hands.stop()` ; `llm_cancel` ne coupe pas un job `J_AGENT` déjà en cours). Le job fantôme continue d'occuper l'unique worker, et la commande suivante attend derrière lui.
- **L'état global du moteur local peut être faussé par une requête cloud ou un chargement de catalogue** : ces chemins écrivent `E.state = "off"` sans arrêter le processus local. Or l'arrêt après inactivité ne s'applique que si l'état vaut `ready`. Si un modèle local était déjà chargé, il peut donc rester en mémoire après une requête cloud ou catalogue; sous 4 Go de RAM, cette mémoire résidente peut aggraver la pression mémoire et ralentir l'ensemble du bureau.

### Ce qu'il faut faire en premier (impact fort, risque faible)

1. **Annulation réelle** des jobs Alma (local et cloud) sur Stop / fermeture / nouvel ordre.
2. **Séparer les files** : interactive Alma (priorité), moteur local (1 slot), cloud (pool borné), arrière-plan (catalogue, `facts`, `dpkg`). Le catalogue et les faits ne doivent plus jamais bloquer une réponse.
3. **Prolonger la durée de vie du moteur local** (10–15 min ou « garder le cerveau prêt ») et **ne jamais l'arrêter pendant une commande active ou une carte en attente** ; préchauffer à l'ouverture d'Alma.
4. **Optimiser le cloud** : réutilisation de connexion TLS, cache mémoire de la clé (effacé au verrouillage), désactivation du raisonnement là où c'est supporté, modèles rapides recommandés dans le catalogue, délais et erreurs plus clairs.
5. **Réactiver le cache de prompt local** (après tests de non-régression) et **tenir un budget de tokens strict** (quitte à passer le contexte à 8192 si la RAM le permet).
6. **Raccourcir le parcours** : pour un ordre « ouvre X » pur, ne pas refaire un appel modèle après que `open_app` a réussi ; en français, ajouter les verbes/wmots manquants aux heuristiques.
7. **Ajouter une télémétrie par étape** (attente file, démarrage moteur, prefill, génération, réseau) pour mesurer avant/après et montrer une progression moderne dans l'UI (« démarrage du moteur », « étape 2/12 », « en attente d'approbation »).

---

## 2. Un seul moteur, deux backends d'inférence (ce qui est réellement partagé)

Le constat est confirmé dans le code : **local et cloud ne sont pas deux assistants différents**. Ils partagent tout le pipeline, jusqu'à l'inférence près.

| Étage | Local | Cloud | Partagé ? |
|---|---|---|---|
| Boucle agent, bornes, garde-fous | `sdk/almahandsmodel.js` `runAlmaHands` | identique | **Oui** |
| Pont shell / natifs | `sdk/almahands.js` + `server/src/ui/js_hands.c` | identique | **Oui** |
| Prompt système fixe, exemples, schéma JSON, fence des données | `server/src/llm/agent.c` / `agent.h` | identique | **Oui** |
| Outils fermés et permissions | `hands.c` (`alma` client réservé, niveau max `approve`, cartes, marque, audit) | identique | **Oui** |
| File de jobs et worker | `engine.c` `worker()` | **le même worker unique** | **Oui** |
| Sélection du modèle | `settings.sentinela.model` (`qwen3-1.7b` / `qwen3-4b`) | `settings.sentinela.model` (`cloud.<provider>.<model>`) | **Oui** (choix global partagé avec Sentinela/Writing) |
| Inférence | `lord-llm` → `llama-server` sandboxé (socket Unix) | `cloud.c` → HTTPS fixe + clé keyring | **Non** |
| Contrôle du « raisonnement » | `chat_template_kwargs.enable_thinking=false` + `--reasoning off` | Gemini : `reasoning_effort:"low"` ; **les autres : non contrôlé** | **Non** |
| Cache de prompt | explicitement désactivé (`cache_prompt:false`, `-cram 0`) | dépend du fournisseur, aucun contrôle ici | **Non** |
| Délai | HTTP local 180 s (`LLM_REPLY_MS`) + démarrage jusqu'à 120 s | HTTP cloud 30 s, DNS/TLS/connexion en plus | **Non** |
| Confidentialité | tout reste local | prompt, ordre, résultats d'outils, contexte envoyés au fournisseur | **Non** |
| Fenêtre de contexte | 4096 tokens (`-c 4096`) | dépend du modèle cloud | **Non** |

**Conséquence importante** : « le cloud est plus rapide » n'est vrai que si (a) le fournisseur répond vite, (b) le job ne fait pas la queue derrière un job local/arrière-plan, (c) le modèle cloud choisi ne « réfléchit » pas longuement, et (d) le nombre d'allers-retours agent est faible. Aucune de ces conditions n'est garantie par le code actuel.

**Principe à préserver dans toutes les évolutions** : ne pas dupliquer la logique Alma pour le cloud. Les optimisations doivent porter sur :

- l'**ordonnancement** des jobs (commun),
- la **boucle** (moins d'étapes, annulation, télémétrie),
- les **adaptateurs d'inférence** (cache local, connexions/reasoning cloud),
- l'**UI** (progression, modèle actif, mode local/cloud).

Les outils fermés, le parseur strict, les cartes d'approbation, la fraîcheur de l'entrée humaine, l'audit et le sandbox ne doivent pas être déplacés côté JS ou relâchés pour gagner en vitesse.

---

## 3. Pourquoi c'est lent : analyse détaillée

### 3.1 La boucle agent multiplie les appels au modèle (cause n°1, valable local et cloud)

`runAlmaHands` (`sdk/almahandsmodel.js`) est une boucle strictement séquentielle : un appel modèle → éventuellement un outil → nouvel appel modèle → … jusqu'à `done`, avec un maximum de 12 étapes et 4 échanges conservés.

Coût réel par type d'ordre (sans erreur ni garde-fou) :

| Ordre | Appels modèle | Détail |
|---|---:|---|
| « Bonjour » / question générale | **1 si le modèle suit le prompt** | `almaAsk` → `done`; le modèle peut choisir un outil de lecture avant `done`, car le schéma les autorise encore |
| « open Notes » (anglais/espagnol/portugais, app reconnue par `openHint`) | **1** | `openHint` propose directement `open_app`, carte, exécution, puis un appel pour `done` ; `prestep: false` évite le tour d'inspection initial |
| « ouvre Notes » (français, non reconnu par `openHint`) | **2** | 1er appel pour proposer `open_app` (ou pire : `windows`/`read_window` d'abord), carte, exécution + relecture fraîche, 2e appel pour `done` |
| Une écriture (`click`, `type`, `set_value`) | **2 minimum** | appel de proposition → carte → approbation → exécution → appel suivant |
| N actions enchaînées | **≈ N + 1** | chaque action ajoute un aller-retour modèle complet, plus la relecture fraîche de la fenêtre (`read_window` automatique côté shell, rapide en local) |
| Question sur l'écran | 1 à 2+ | selon que le modèle sait répondre directement ou demande d'abord `windows`/`read_window` |
| Erreur / garde-fou (`unrelated`, `not-said`, mauvais JSON…) | +1 par rejet | jusqu'à `ALMA_BAD_MAX=2`, `ALMA_WANDER_MAX=2`, `ALMA_SAME_MAX=2`, `ALMA_REFUSED_MAX=3` |

Avec un modèle **local froid**, le premier appel peut payer le chargement complet. Avec un modèle **local chaud**, chaque appel repaie le prefill complet du prompt (cache désactivé). Avec le **cloud**, chaque appel repaie DNS/TCP/TLS/clé + upload du prompt + génération complète non streamée. Un ordre de 4 actions peut donc représenter **5 requêtes cloud successives** et **5 handshakes TLS** ; le temps perçu est la somme, pas le temps d'une seule réponse. Les nombres du tableau sont les parcours attendus quand le modèle suit les consignes; les outils de lecture restent des choix possibles du modèle et peuvent ajouter des appels.

**Cas observé : « salut » suivi de `windows` puis `read_window`.** Le SDK lance l'ordre avec `prestep: false`, donc il ne fait pas lui-même ces lectures initiales. Mais le schéma transmis au modèle inclut toujours `windows`, `read_window` et `find`, et la règle « répondre immédiatement à un salut » n'est qu'un texte de prompt. Le parseur valide la forme et les arguments de l'outil, mais n'impose pas qu'une lecture soit nécessaire pour l'ordre. Ces étapes ne sont donc pas causées par une fonction cachée qui inspecte toujours le bureau : ce sont des appels d'outils effectivement choisis par le modèle. Pour empêcher ce comportement, il faut une règle déterministe côté SDK/serveur qui borne ou refuse les lectures non justifiées par l'ordre, tout en conservant les contrôles de sécurité Hands.

De plus :

- `done.ask` (question à la personne) n'est possible que dans un cadre étroit (skills requis, aucun acte déjà fait) ; sinon le modèle peut partir dans des étapes inutiles.
- Chaque écriture déclenche une **relecture fraîche automatique** (`autoread`) et un nouvel appel modèle ; c'est utile pour la fiabilité des petits modèles, mais cela ajoute des appels.
- Le garde-fou `not-said` / `unrelated` / `no-question` peut provoquer des tours supplémentaires (« le modèle est prévenu une fois »).
- Les évaluations existantes (`docs/HANDS.md`) donnent déjà un ordre de grandeur : **médiane 12–14 s par ordre** pour Qwen3 1.7B sur CPU, **≈ 44 s** pour Qwen3 4B (machine chargée, une seule série). Le problème n'est pas marginal : il est structurel.

### 3.2 Un seul worker, une seule file : tout le monde attend tout le monde

Dans `server/src/llm/engine.c` :

- un **unique thread `worker()`** (`l.1127`) dépile les jobs dans l'ordre d'arrivée (`QUEUE = 8`) ;
- tous les types de jobs passent par cette file : `J_ANALYZE`, `J_FACTS`, `J_INVESTIGATE`, `J_TRANSLATE`, `J_WRITE`, `J_AGENT` (Alma), `J_CATALOG` (catalogue cloud) ;
- `J_FACTS` lit les listes `dpkg` (I/O disque) ; `J_CATALOG` fait un **appel réseau HTTPS** (`llm_cloud_catalog`) sur le même worker ; `J_WRITE` peut streamer une réponse longue ; Sentinela peut lancer des analyses en arrière-plan si activé ;
- le job cloud d'Alma ne démarre pas de moteur local, mais **il ne contourne pas la file** : il attend son tour derrière un éventuel chargement local, une génération locale, un scan de faits ou un catalogue.

Scénarios concrets qui donnent l'impression que « même le cloud est lent » :

1. l'utilisateur clique sur « Load » dans Settings → AI → Cloud pour charger le catalogue d'un fournisseur : `J_CATALOG` occupe le worker pendant un aller-retour réseau (jusqu'à ~30 s de délai HTTP + connexion/DNS/TLS) ; la première commande Alma cloud envoyée ensuite attend ;
2. Sentinela ou Writing utilisait le modèle local : le moteur local charge le modèle (jusqu'à 120 s autorisés) ou génère encore ; Alma cloud attend la fin ;
3. l'utilisateur a annulé une commande ou fermé le panneau, mais le job modèle précédent tourne encore (voir 3.6) ; le nouveau job cloud attend derrière lui ;
4. 8 jobs d'affilée → `llm.busy` / `errno = EBUSY`, l'UI affiche un échec générique.

C'est un **défaut d'ordonnancement**, pas un défaut du modèle cloud. C'est probablement la cause la plus frustrante en usage réel, car elle est **non déterministe** : parfois très rapide, parfois plusieurs dizaines de secondes sans explication.

### 3.3 Le moteur local s'éteint trop vite et redémarre trop souvent

- `LLM_IDLE_MS = 120 s` (`engine.h`) : le worker tue `lord-llm`/`llama-server` 120 s après la dernière réponse.
- Au prochain appel local, `ensure_engine()` (`engine.c` `l.792`) relance le processus sandboxé, puis `wait_ready()` interroge `/health` toutes les 250 ms jusqu'à `LLM_START_MS = 120 s` (utile pour un disque lent).
- Chaque redémarrage recharge tout le GGUF : ~1,3 Go pour Qwen3 1.7B, ~2,5 Go pour Qwen3 4B (et la RAM associée ~2,3 / ~4,2 Go).
- Le délai de vie d'une carte d'approbation est `HANDS_ALMA_CARD_MS` (2 min) et la marque d'approbation 10 s. Si l'utilisateur lit la carte, réfléchit ou répond au téléphone ~2 min, le moteur peut être tué **entre deux étapes de la même commande** ; le prochain appel paie le rechargement complet.
- Changer de modèle local (`settings.sentinela.model`), de backend (CPU/GPU) ou de nombre de threads (`mode_gen`) provoque aussi un redémarrage du moteur au job suivant (`ensure_engine` compare `E.model` et `run_gen == mode_gen`).
- Le réglage automatique des threads est **la moitié des cœurs** (`llmjail_threads_auto`, plafonné à 16) ; sur un 4 cœurs, cela fait 2 threads seulement. L'utilisateur peut augmenter dans Settings → AI → Brain (cœurs), mais le défaut peut surprendre.
- Le moteur tourne volontairement en **nice 15, SCHED_BATCH, I/O idle**, dans un cgroup limité à `100 % × threads` de CPU (`launcher.c`). C'est sain pour la réactivité du bureau, mais cela signifie que sous charge ou sur batterie, il cède facilement le CPU ; la latence augmente alors fortement.

Remarque : en mode cloud, le moteur local n'est pas démarré pour le job Alma. Le coût ci-dessus ne concerne donc que le local et les autres fonctions Brain locales, mais il contribue à l'attente des jobs cloud via la file unique (3.2).

### 3.4 Cache de prompt désactivé et contexte serré en local

- Le corps de requête d'Alma impose `"cache_prompt": false` (`agent.c` `l.450`), et `llama-server` est lancé avec `-cram 0`, `--no-warmup` (`llmjail.c` `LJ_COMMON`). Le préfixe système (règles, exemples, liste des apps, schéma) est donc **réévalué à chaque étape**, alors qu'il est quasi identique.
- En CPU, le **prefill** (traitement du prompt) est souvent le poste dominant pour des réponses JSON courtes ; désactiver le cache pénalise surtout les ordres multi-étapes, exactement le cas où Alma est déjà lente.
- `LLM_AGENT_TOKENS = 512` laisse le modèle générer jusqu'à 512 tokens ; la réponse attendue est un petit JSON, mais si le modèle part en longueur (ou si le schéma est mal suivi), le plafond ne protège pas la latence aussi bien qu'un plafond plus serré ; inversement un plafond trop bas couperait le JSON.
- **Contexte `-c 4096`** : le prompt Alma inclut le texte système fixe, les exemples, jusqu'à 64 apps, jusqu'à 12 notes de skills (400 octets chacune), puis jusqu'à 4 échanges (dernier résultat 2400 caractères, anciens 900, `said` jusqu'à 800 octets côté C). Les caps maximaux cumulés peuvent **dépasser 4096 tokens**. Selon le comportement de `llama-server`, cela peut tronquer le contexte, dégrader la cohérence (le modèle oublie la consigne ou répète), ou provoquer des erreurs. C'est à la fois un risque de lenteur et de fiabilité.
- La génération locale désactive bien le raisonnement (`--reasoning off` + `enable_thinking:false`), ce qui est correct.

### 3.5 Le transport cloud ajoute une couche lourde à chaque étape

Dans `server/src/llm/cloud.c` :

- `llm_cloud_http()` est appelée **à chaque étape Alma** ;
- **DNS** : `getaddrinfo()` bloquant à chaque requête (pas de cache DNS applicatif) ;
- **connexion** : `netconn_socket(NC_AI, …)` + `poll` jusqu'à 10 s par adresse ;
- **TLS** : `conn_new(fd, host, 30000)` + `conn_tls()` — nouveau handshake TLS à chaque requête, pas de connexions persistantes ;
- **clé API** : `secvault_keyring("settings", "ai-provider-<provider>", …)` à chaque requête, avec attente max `SECVAULT_MS = 1500 ms` si le coffre est lent/verrouillé ;
- **HTTP** : `http_request(..., 2 Mo, 30000)` → délai total 30 s ; pas de streaming (`"stream":false`), réponse lue en entier ;
- **pas de retry** en cas d'échec réseau transitoire : l'erreur remonte au SDK (`llm.cloudAnswer`, `llm.cloudKey`, …), qui la classe souvent en `model-failed` générique ;
- **état du moteur local écrasé** par le job cloud : `run_analyze` force `E.state = "busy"` puis `"off"` dans la branche cloud, sans arrêter un éventuel processus local; comme l'extinction d'inactivité exige `state == "ready"`, le processus peut rester chargé et consommer de la RAM après le passage au cloud. Cela ne ralentit pas forcément l'appel cloud lui-même, mais peut peser sur une machine à mémoire limitée;
- **catalogue** : `llm_cloud_catalog` utilise la même fonction HTTP (même délai, même worker). L'UI `refreshCloudCatalog` attend jusqu'à 45 s ; le job peut rester bloqué derrière un job local dans la file.

Le contenu de la requête cloud (`cloud_body`, `engine.c` `l.237`) :

- retire les options propres à `llama.cpp` (`cache_prompt`, `chat_template_kwargs`, `top_k`, `top_p`, `min_p`) ;
- ajoute `"model": "<id distant>"` et, **uniquement pour Gemini**, `"reasoning_effort": "low"` ;
- conserve `max_tokens` (512 pour Alma), `temperature: 0.2`, `stream: false` et le `response_format` JSON schema.

Conséquences :

- **Le code ne demande pas de réduire le raisonnement pour les autres fournisseurs** (Groq, OpenRouter, Mistral, OpenCode Zen). Le comportement exact dépend du modèle et de l'API de compatibilité; on ne peut pas conclure par lecture seule qu'ils produisent des milliers de tokens cachés. En revanche, l'appel est non streamé, sa réponse HTTP est plafonnée par le délai transmis et `max_tokens` reste fixé à 512 : un modèle qui raisonne ou répond lentement peut donc retarder ou épuiser sa sortie avant de produire le JSON attendu. OpenRouter avec le routeur « free » peut aussi mettre une requête en attente ou choisir un modèle lourd.
- **Le schéma JSON et les options ne sont pas homogènes** selon les fournisseurs/modèles ; certains peuvent ignorer `response_format`, générer plus long, ou refuser. À vérifier et à encadrer.
- **Le résultat cloud ne remonte aucune télémétrie utile** : `"tokens": 0`, `"startMs": 0`, seul `ms` est renseigné. Impossible de distinguer dans l'UI/les logs un DNS lent, un fournisseur saturé, un modèle qui raisonne, ou un prompt trop long.
- **Sélection du modèle** : le catalogue cloud peut contenir jusqu'à 500 modèles, sans indication de vitesse ni de compatibilité Alma. Sélectionner un modèle gratuit/raisonneur par défaut peut ruiner l'expérience. Le modèle est global (`settings.sentinela.model`) et partagé avec Sentinela/Writing ; le petit avertissement « modèle limité » ne s'applique qu'aux modèles locaux connus (`llmHandsSmall`), pas aux modèles cloud lents.

### 3.6 Annulation incomplète et polling : des jobs fantômes et une UI aveugle

- `sdk/almahands.js` `stopAlma()` pose `stop = true`, résout la carte demandée à `false` et appelle `lord.hands.stop()` (qui met Hands en pause/`hold`). **Il n'appelle pas d'annulation du job LLM en cours.**
- `llm_cancel(id)` (`engine.c` `l.1347`) supprime un job **encore dans la file** ; pour le job en cours, il ne gère que `J_WRITE` (`E.cancel_id`, streaming). Un job `J_AGENT` (Alma) déjà démarré — local ou cloud — **continue donc jusqu'à sa fin ou son timeout** (180 s en local, 30 s côté HTTP cloud), et bloque l'unique worker.
- Pire : l'UI abandonne au bout de `MODEL_MAX_MS = 320 s` (`almahands.js`), mais le job serveur n'est pas annulé pour autant ; le résultat est juste ignoré, et la file reste encombrée. Un utilisateur qui clique Stop puis relance une commande simple attend derrière l'ancien job.
- Le client interroge le serveur toutes les **60 ms** (`TICK_MS = 60`) via un `setInterval` pour préserver l'origine « entrée personnelle » des appels natifs (contrainte de sécurité réelle). Pendant une étape, chaque tick appelle aussi `a.status()` (`hands_status_json()`), ce qui reconstruit le JSON de statut ; c'est du travail mineur comparé au reste, mais ce n'est pas événementiel.
- **Aucune progression** : l'UI affiche seulement « thinking » puis attend la réponse complète. Aucun streaming, aucun phase (« en file », « démarrage du moteur », « génération », « étape 2/12 »), aucun temps écoulé. L'attente paraît donc plus longue qu'elle ne l'est, et il est impossible de savoir où le temps est passé.
- **Deux UI** (`apps/alma/index.jsx` et `sdk/almapanel.jsx`) partagent le SDK mais peuvent diverger sur les notices et l'affichage ; l'avertissement « petit modèle » est par exemple beaucoup plus visible dans le panneau que dans l'app. Ce n'est pas une cause de lenteur, mais un facteur de confusion et de maintenance.

### 3.7 Heuristiques limitées à l'anglais / espagnol / portugais : les ordres français paient un tour de plus

Dans `sdk/almahandsmodel.js`, plusieurs raccourcis déterministes sont explicitement écrits pour **en, es, pt** :

- `OPEN_VERB` (`l.510`) : `abri(r)…`, `abre…`, `open…`, `launch`, `start`, `inicia…`, `lanza…`, `ejecuta…` — **pas** `ouvre`, `ouvrir`, `lance`, `démarre`, `exécute` (français) ;
- `THEN` (`l.512`) : `y|e|and|then|luego|despues|depois|entao` — **pas** `et`, `puis`, `ensuite` ;
- `ASKING` / `isQuestion` (`l.584`) : `what|which|who|where|when|is|are|how many|que|cual…|qual…|quem|onde|ha|tem` — **pas** `quelle`, `quel`, `quelles`, `quels`, `qui`, `où`, `combien`, `est-ce que`, `quand` ;
- `CHROME_ASK` (`l.402`) : `close|cerr…|cierr…|fech…`, `minimi[zs]…`, `maximi[zs]…|restaur…|restore` — **pas** `ferme`, `fermer`, `réduis`, `réduire` (en revanche `maximise` et `restaure` passent par hasard par `maximi…`/`restaur…`) ;
- `NUMBER_WORDS` (`l.606`) : nombres en anglais, espagnol, portugais — **pas** `deux`, `trois`, `quinze`, `midi`, `minuit`, `demie`, etc.

Effets mesurables en français :

- **« ouvre Notes »** ne déclenche pas `openHint` : au lieu de 1 appel modèle, il en faut au moins 2 (proposition `open_app`, puis `done`), avec parfois un `windows`/`read_window` inutile avant de comprendre ;
- **« ferme la fenêtre »** ne déclenche pas `chromeAsked('close')` : le bouton de fermeture reste exclu de la vue compacte, la note `closing` n'est pas ajoutée, Alma risque l'échec ou un détour par le modèle ;
- **« quelle heure est-il ? »** n'est pas reconnu comme question : les outils d'action restent proposés, le modèle peut inspecter le bureau au lieu de répondre directement ;
- les nombres en lettres ne sont pas reconnus (`hasNumber`), ce qui peut déclencher une question de clarification inutile ou un garde-fou `no-question` en boucle.

Comme l'interface et le prompt fixe supportent officiellement le français (et 35 langues), c'est un **écart de performance et de fiabilité très concret pour un utilisateur francophone**.

### 3.8 Tableau récapitulatif des causes

| # | Cause | Local | Cloud | Effet typique | Preuve dans le code |
|---|---|---|---|---|---|
| 1 | Boucle agent : N actions ≈ N+1 appels complets | Oui | Oui | Chaque action ajoute des secondes | `sdk/almahandsmodel.js` `runAlmaHands` |
| 2 | Worker unique FIFO pour tous les jobs LLM | Oui | **Oui** | Attente imprévisible derrière un autre job | `engine.c` `worker()`, `submit()`, `QUEUE 8` |
| 3 | Moteur local tué après 120 s ; rechargement au prochain appel | Oui | Non (mais bloque via file si job local) | 1er appel après pause très long, parfois au milieu d'une commande | `engine.h` `LLM_IDLE_MS`, `engine.c` `ensure_engine` |
| 4 | Cache de prompt désactivé + contexte 4096 | Oui | Partiel (longueur du prompt) | Prefill répété, lenteur multi-étapes, risque de troncature | `agent.c` `cache_prompt:false`, `llmjail.c` `-cram 0 -c 4096` |
| 5 | Threads CPU = moitié des cœurs, nice 15/SCHED_BATCH | Oui | Non | Plus lent sous charge, sur batterie, sur petits CPU | `launcher.c`, `llmjail.h` |
| 6 | Cloud : DNS/TCP/TLS/clé + requête complète à chaque étape, sans keep-alive ni streaming | Non | **Oui** | + latence réseau à chaque étape, jusqu'à 30 s d'attente | `cloud.c` `llm_cloud_http`, `connect_provider`, `http_request(…,30000)` |
| 7 | Raisonnement cloud non désactivé hors Gemini | Non | **Oui** | Modèles « reasoning » très lents, timeout 30 s | `engine.c` `cloud_body` |
| 8 | Catalogue cloud sur le même worker | Oui | **Oui** | `Load` du catalogue bloque les réponses Alma | `engine.c` `J_CATALOG`, `cloud.c` |
| 9 | Stop/fermeture n'annule pas le job en cours | Oui | **Oui** | Job fantôme bloque la commande suivante | `almahands.js` `stopAlma`, `engine.c` `llm_cancel` |
| 10 | Heuristiques en/es/pt uniquement | Oui | Oui | Tours de modèle en plus en français ; fonctions non reconnues | `almahandsmodel.js` `OPEN_VERB`, `ASKING`, `CHROME_ASK`, `NUMBER_WORDS` |
| 11 | Aucune télémétrie par phase, UI sans progression | Oui | Oui | Diagnostic impossible, attente mal perçue | résultats `ms`/`startMs` non exploités, `cloud_content` `tokens:0` |
| 12 | Modèle 4B ≈ 44 s/ordre sur CPU (mesure doc) ; 1.7B limité | Oui | — | Qualité vs vitesse | `sdk/llmcatalog.js`, `docs/HANDS.md` |
| 13 | Outils de lecture autorisés même pour un salut | Oui | Oui | `windows`/`read_window` peuvent s'ajouter avant la réponse | `agent.c` `LOOKS`, `almahandsmodel.js` `prestep:false` sans filtre de pertinence |

---

## 4. Ce que le code partage exactement (à ne pas casser)

Pour éviter toute régression ou duplication, voici le contrat à préserver :

1. **Une seule boucle** `runAlmaHands` et un seul parseur strict `parseStep` (`sdk/almahandsmodel.js`), quel que soit le backend.
2. **Un seul prompt système** et un seul schéma JSON (`server/src/llm/agent.c`), avec fence `<<<DATA nonce>>>`, liste fermée d'outils et argument validé.
3. **Un seul chemin d'action** : `lord.hands.almaAsk` / `almaStep` / `almaApprove` → `hands.c` (client réservé `alma`, niveau plafonné à `approve`, carte, marque à usage unique liée à l'outil/args/raison/cible/ordre/grant, entrée personnelle fraîche < 5 s, audit). Le backend ne doit jamais exécuter un outil ni contourner une carte.
4. **Une seule source de vérité** pour l'état Hands/Alma ; les jobs cloud et locaux doivent produire le même format de résultat `{ ok, content, ms, startMs, tokens }`.
5. **La confidentialité du mode local** : en local, rien ne sort ; en cloud, l'UI doit dire clairement que le prompt, l'ordre et les résultats d'outils sont envoyés au fournisseur. Ne pas cacher cette différence derrière le mot « local par défaut ».
6. **La clé API** reste dans le coffre/keyring, jamais en JS ni dans les logs ; toute mise en cache mémoire devra être effacée au verrouillage, au changement de fournisseur et à la sortie.

---

## 5. Plan d'action proposé

Organisation par impact/effort. Les gains indiqués sont **qualitatifs** : ils devront être validés par la télémétrie du §6.

### Priorité P0 — gains immédiats, faibles risques, à faire d'abord

#### P0.1 Annulation réelle des jobs Alma (local et cloud)

- Ajouter un identifiant/jeton de job Alma courant et une API d'annulation (par exemple `llm_cancel(id)` étendu à `J_AGENT`) :
  - **cloud** : fermer le socket HTTP en cours (ou drapeau `cancel_id` vérifié pendant la lecture) et libérer immédiatement le worker ;
  - **local** : demander l'arrêt de la requête `llama-server` en cours (fermer la connexion socket / `llm_stop` ciblé si nécessaire) sans casser l'état de Hands ;
  - **file** : supprimer les jobs Alma en attente.
- Dans `stopAlma()`, `closeAlmaPanel()`, au démarrage d'un nouvel ordre et sur `hands.stop()`/hold, appeler cette annulation. Attention : `Stop` doit continuer à mettre Hands en pause/`hold` comme aujourd'hui ; on ajoute seulement l'arrêt du calcul modèle.
- Côté SDK, si `MODEL_MAX_MS` expire, annuler aussi le job serveur au lieu de l'abandonner.
- **Gain** : supprime les jobs fantômes qui bloquent la file ; rend Stop instantané et la commande suivante réactive. **Risque** : faible ; tester qu'une annulation ne peut jamais transformer une étape non approuvée en action exécutée.

#### P0.2 Découpler les files et les workers

Séparer au minimum :

- **Worker interactif cloud** (ou pool de 2–4 threads pour les jobs `J_AGENT` cloud / `J_ANALYZE` cloud / `J_TRANSLATE` cloud) : chaque requête cloud est surtout de l'attente réseau ; les paralléliser entre jobs distincts ne casse pas la séquence d'un ordre Alma, puisque le SDK n'envoie qu'une étape à la fois ;
- **Worker du moteur local** (inchangé : un seul `llama-server`, `-np 1`, un seul job à la fois) ;
- **File arrière-plan** pour `J_CATALOG`, `J_FACTS` et lectures `dpkg` : ne doit jamais précéder un job interactif ;
- **File Writing** (streaming) séparée ou au moins priorisée selon l'usage.

Ajouter une **priorité** (interactive > Sentinela à la demande > arrière-plan). Pour les jobs cloud, ne pas toucher à `E.state` du moteur local (bug secondaire : un job cloud écrase l'état `ready/off` du moteur local).

**Gain** : élimine les attentes aléatoires « même le cloud est lent » ; un catalogue ou un scan `dpkg` ne bloque plus une réponse. **Risque** : moyen (concurrence, verrous) ; garder une seule commande Alma active à la fois côté `hands.c`/`runAlmaHands`, et veiller à ce que deux jobs cloud de la même commande ne puissent pas se chevaucher. Tests de charge et de concurrence nécessaires.

#### P0.3 Garder le cerveau local prêt et prévenir l'utilisateur

- Faire passer `LLM_IDLE_MS` de 120 s à **10–15 min** par défaut (ou exposer « Garder le cerveau prêt » / « Mode rapide » dans Settings → AI) ; sur batterie, garder une valeur plus courte ou laisser le choix.
- **Ne jamais arrêter le moteur local pendant une commande Alma active**, une carte en attente d'approbation ou une fenêtre Alma ouverte (compteur d'activité ou `LLM_IDLE_MS` suspendu par le serveur).
- **Préchauffer** le modèle local à l'ouverture de l'app/panneau Alma ou à la première frappe (si un modèle local est sélectionné et Hands/Alma actif) pour que le chargement soit fait avant l'envoi.
- Afficher un état explicite « Démarrage du modèle (x s) » quand `state == "starting"` ; ne pas laisser l'utilisateur devant un indicateur « thinking » figé.
- Éviter les redémarrages inutiles : ne pas recharger le modèle si seuls des réglages sans effet sur le moteur changent ; grouper les changements de threads/backend ; éventuellement conserver le moteur local en veille pendant une session cloud (déjà le cas tant qu'il n'est pas tué).

**Gain** : supprime le pire pic de latence (démarrage à froid) et les rechargements au milieu d'un ordre. **Risque** : RAM occupée plus longtemps (`qwen3-4b` ≈ 4,2 Go) ; à rendre visible/paramétrable et respecter la mémoire disponible.

#### P0.4 Optimiser le chemin cloud

- **Connexions persistantes** : pool/`keep-alive` par fournisseur dans `cloud.c` (réutiliser le TLS pour les étapes successives d'un même ordre, reconnecter proprement sur erreur/fermeture). Vérifier que le certificat et l'hôte fixe restent validés (`NC_AI`, pas de redirection).
- **Cache mémoire de la clé API** dans le worker, chargée une fois par fournisseur/session, effacée au verrouillage du coffre, au changement de fournisseur, à la révocation et à la sortie ; jamais dans les logs ni en JS. Conserver le fallback lecture coffre si le cache est vide.
- **Streaming ou au moins réponse progressive** : le streaming ne réduit pas le temps total de génération mais permet de savoir que le fournisseur répond, d'annuler plus tôt, et d'afficher un état moderne. Pour le JSON strict, on peut streamer vers un buffer et continuer à ne parser qu'à la fin (ou parser seulement quand le JSON est complet).
- **Raisonnement contrôlé** : ajouter les options spécifiques aux fournisseurs compatibles pour désactiver/réduire la réflexion (Gemini déjà en `low` ; voir `reasoning`/`reasoning_effort` selon OpenRouter, Groq, Mistral, OpenCode Zen) et **tester chaque fournisseur**. Au minimum, marquer dans le catalogue les modèles « rapides / compatibles JSON / sans raisonnement » et recommander un modèle par défaut par fournisseur (ex. petit modèle rapide, pas un modèle de raisonnement ni un routeur gratuit par défaut).
- **Délais et erreurs** : distinguer DNS, connexion, TLS, clé, HTTP, timeout ; message clair dans l'UI ; augmenter raisonnablement le délai cloud (par exemple 45–60 s pour les gros modèles) ou le rendre configurable, tout en gardant l'annulation. Ne retenter une requête que si l'échec est survenu avant l'envoi du corps (pour éviter double facturation/double effet de bord).
- **Télémétrie cloud** : renseigner les tokens et, si le fournisseur les fournit, les temps de prompt/génération ; mesurer le temps de chaque phase.

**Gain** : moins de RTT et de handshakes par ordre, suppression des timeouts absurdes sur modèles raisonneurs, choix éclairé du modèle. **Risque** : sécurité de la connexion/clé à revérifier ; compatibilité hétérogène des fournisseurs à tester un par un.

#### P0.5 Réactiver le cache de prompt local et sécuriser le budget de contexte

- Passer `cache_prompt` à `true` pour les jobs Alma (et vérifier les jobs Sentinela/Writing), ou au minimum activer le cache de préfixe pour le prompt système stable ; adapter `-cram`/`--no-warmup` en conséquence.
- **Tester la non-régression** : le nonce et les données d'outils changent à chaque étape ; vérifier que le cache ne mélange jamais deux ordres/états (le préfixe système commun est identique ; les données variables arrivent après). En cas de doute, vider le cache au changement de modèle/redémarrage du moteur.
- **Budget de tokens explicite** avant `llm_agent_body` : compter/estimer les tokens du prompt et tronquer de façon déterministe (garder le système, l'ordre, le dernier résultat, réduire les anciens échanges/notes en priorité) pour rester sous la limite réelle ; envisager `-c 8192` si la RAM le permet (à mesurer : le 4B consomme déjà ~4,2 Go).
- Réduire la verbosité du prompt fixe seulement si les tests d'évaluation montrent zéro régression ; ne pas retirer les règles de sécurité ni les exemples qui aident le petit modèle.
- Éventuellement plafonner `LLM_AGENT_TOKENS` plus près de la taille réelle d'une réponse JSON (après mesure du p95).

**Gain** : forte baisse du prefill répété, surtout pour Qwen3 4B et les ordres multi-étapes ; fiabilité accrue. **Risque** : moyen ; validation par `tests/alma_eval.mjs` (ou équivalent) et tests de contexte.

#### P0.6 Raccourcir les parcours fréquents

- **Salutations et petits échanges** : le prompt dit à Alma de répondre sans inspecter le bureau, mais le code ne retire pas les outils de lecture. Pour une salutation reconnue avec une règle déterministe et testée, répondre directement sans lancer de job LLM. Pour les autres demandes, ne proposer les lectures que si l'ordre demande une information de l'écran; si le besoin est ambigu, conserver le chemin modèle et les contrôles existants. Une simple consigne ajoutée au prompt ne corrige pas ce défaut.
- **Outils de lecture conditionnels** : ne pas inclure `windows`, `read_window` et `find` dans le schéma d'un ordre classé comme conversation hors bureau. Pour une question à propos de l'écran, les garder disponibles et vérifier côté SDK/serveur que leurs appels sont pertinents. Ne jamais laisser cette classification supprimer les cartes ou permissions des outils d'écriture.
- **« Ouvre X » pur** : quand `openHint` (ou une détection fiable) a déjà produit l'étape `open_app` et que le serveur confirme l'ouverture, le SDK peut **terminer sans nouvel appel modèle** pour ce cas précis, en produisant la réponse factuelle via `endSay`/`did` (ex. « Notes est ouvert. »). Il faut vérifier que cela respecte :
  - la carte d'approbation existante et l'audit ;
  - le cas où l'ordre contient autre chose que « ouvre X » (ne pas court-circuiter) ;
  - `priorLine`, `end.did`, `end.opened` et l'affichage de la ligne finale ;
  - les tests de sécurité : aucune action supplémentaire n'est exécutée, on supprime seulement un appel `done` au modèle.
- Généraliser prudemment les **raccourcis déterministes** pour les ordres à une seule action évidente, **uniquement** si le parseur/garde-fous existants garantissent qu'aucune action non demandée n'est ajoutée. En cas de doute, laisser le modèle décider.
- **Français et autres langues** : étendre `OPEN_VERB`, `ARTICLES`, `THEN`, `ASKING`, `CHROME_ASK`, `NUMBER_WORDS` (et idéalement les mots-clés des garde-fous) à toutes les langues de l'UI, en priorité le français :
  - verbes : `ouvre`, `ouvrir`, `lance`, `lancer`, `démarre`, `démarrer`, `exécute`, `exécuter` ; `ferme`, `fermer`, `réduis`, `réduire` ;
  - particules : `et`, `puis`, `ensuite` ;
  - questions : `quelle`, `quel`, `quelles`, `quels`, `qui`, `où`, `combien`, `quand`, `est-ce que` ;
  - nombres : `deux`…`vingt`, `trente`, `quarante`, `demie`, `midi`, `minuit`, etc.
  - Mieux : centraliser ces motifs avec les traductions de l'UI ou ajouter des tests par locale pour éviter que le français (ou l'allemand, l'arabe, etc.) retombe dans le chemin lent.
  - Attention : `openHint` et `isQuestion` sont des **optimisations**, pas des barrières de sécurité ; en cas de doute, un faux négatif coûte un appel de plus, mais un faux positif ne doit jamais exécuter d'action sans carte. Tester les deux sens.

**Gain** : divise par deux le nombre d'appels pour les cas simples en français (« ouvre Notes ») et fait fonctionner les questions/fermetures correctement. **Risque** : faible à moyen (heuristiques à tester, pas de contournement de carte).

### Priorité P1 — qualité, observabilité, robustesse

#### P1.1 Télémétrie de latence par étape (indispensable pour piloter)

Ajouter au résultat des jobs (ou à un journal de diagnostic local, sans fuite de contenu vers les logs) :

- `queuedMs` (temps dans la file avant prise par le worker) ;
- `engineStartMs` (démarrage moteur local / chargement modèle) ;
- `promptTokens`, `promptMs`, `genTokens`, `genMs` (local : timings `llama-server` ; cloud : si le fournisseur les fournit) ;
- `transportMs` (DNS/TCP/TLS/clé/HTTP pour le cloud) ;
- `totalMs`, `step`, `model`, `backend`, nombre d'étapes de l'ordre.

Exposer une petite section « Diagnostic / Performances » dans Settings → AI (et/ou la commande de log) avec les derniers ordres : durée totale, temps d'attente file, démarrage, inférence, réseau. L'UI Alma peut afficher pendant l'exécution : « En file », « Démarrage du modèle », « Étape 2/12 — proposition », « En attente d'approbation », « Envoi au fournisseur », avec temps écoulé. Ne jamais afficher de texte non validé comme réponse finale.

#### P1.2 Mesurer avant/après (protocole simple)

Sur la machine concernée, comparer :

1. ordre « bonjour » (1 appel) local chaud / local froid (> 2 min d'inactivité) / cloud ;
2. « ouvre Notes » en français et en anglais (mesure du surcoût heuristique) ;
3. ordre à 3 actions ;
4. clic Stop pendant une génération puis nouvelle commande immédiate (vérifier qu'il n'y a plus de job fantôme) ;
5. chargement du catalogue cloud puis commande Alma immédiate (vérifier qu'il n'y a plus d'attente) ;
6. commande Alma cloud avec un modèle « reasoning » vs un modèle rapide, pour valider la désactivation du raisonnement ;
7. Sentinela activé / désactivé en parallèle, pour mesurer la contention.

#### P1.3 Modèles et catalogue

- Ajouter dans le catalogue cloud une indication de **latence/fiabilité mesurée** et de **compatibilité JSON schema / Alma**, ou une liste blanche de modèles recommandés par fournisseur.
- Pour le Brain local : garder Qwen3 1.7B comme choix rapide par défaut, Qwen3 4B comme choix « qualité » avec un avertissement clair de vitesse (déjà mentionné dans `llmcatalog.js` mais à rendre visible dans l'UI Alma). Envisager un test de quantifications/tailles plus petites si qualité acceptable.
- Si disponible : activer le GPU (Vulkan/CUDA) quand la machine le permet, avec test de fallback ; vérifier la disponibilité réelle des paquets GPU (la documentation est en retard sur le code, cf. §7).
- Ajuster le nombre de threads par défaut : « moitié des cœurs » est prudent, mais proposer un profil « Réactivité Alma » utilisant davantage de cœurs pendant une commande active (attention à garder la priorité basse pour le bureau).

#### P1.4 UI moderne et unifiée

- Unifier `apps/alma/index.jsx` et `sdk/almapanel.jsx` dans un composant partagé (mêmes notices, mêmes états, même badge « modèle petit »).
- Afficher le modèle actif et le backend (« Local — Qwen3 1.7B » / « Cloud — Mistral »), avec distinction claire de confidentialité et lien vers le réglage.
- Progression par phases, annulation réelle, temps écoulé, éventuellement streaming des réponses conversationnelles (pour les étapes JSON, afficher au moins l'état et la durée).
- Conserver l'accessibilité (clavier, lecteur d'écran, réduction des animations) et les garde-fous d'approbation lisibles.
- Remplacer le polling 60 ms aveugle par un signal événementiel natif tout en respectant la règle d'origine de l'entrée personnelle (`run_origin`) : le tick peut rester pour exécuter les natifs, mais ne devrait pas reconstruire `status()` complet à chaque tick si un événement suffit.

### Priorité P2 — améliorations plus lourdes (si nécessaire après mesures)

- Pool cloud avec `keep-alive` avancé, éventuellement HTTP/2 si disponible chez les fournisseurs (vérifier la compatibilité `http_request`/TLS) ;
- Mise en cache des réponses de catalogue et rafraîchissement en arrière-plan sans jamais bloquer ;
- Optimisation du prompt pour le cloud (réduire les exemples/règles redondants tout en gardant le schéma et les tests d'évaluation) ;
- Streaming réel des réponses conversationnelles et parsing incrémental prudent ;
- Préchargement du modèle local au démarrage de session (si l'utilisateur a choisi un modèle local et Hands/Alma activé) ;
- Étude de modèles locaux plus rapides ou de techniques de décodage spéculatif uniquement si la qualité et la compatibilité sandbox suivent.

---

## 6. Indicateurs et protocole de validation

### Objectifs de latence proposés (à ajuster après mesures)

| Mesure | Cible indicative |
|---|---|
| Réponse texte simple (1 appel), local chaud | ≤ 3–5 s |
| Réponse texte simple, cloud rapide | ≤ 2–4 s selon fournisseur |
| « Ouvre X » pur (1 carte + 1 appel max) | ≤ 5 s local chaud hors temps humain |
| Ordre à 2–3 actions, local chaud | ne pas dépasser ~2–3× un ordre simple |
| Attente dans la file d'un job interactif | ~0 ms hors job Alma déjà en cours |
| Premier appel après ouverture d'Alma (préchauffé) | moteur déjà prêt ou état « démarrage » visible |

### Tests de non-régression à ajouter

1. **Sécurité** : vérifier que les nouveaux chemins d'optimisation (annulation, raccourci `open_app`, workers séparés) n'exécutent jamais une action sans carte/approbation/entrée fraîche ; l'audit reste complet ; le client `alma` reste réservé ; le niveau max reste `approve`.
2. **Annulation** : Stop/fermeture/nouvel ordre libère le worker ; aucune réponse d'un job annulé n'est utilisée ; aucune action n'est exécutée après annulation.
3. **File** : lancer un catalogue cloud / `facts` / Writing long puis une commande Alma cloud : la commande interactive ne doit pas attendre derrière l'arrière-plan (ou attendre seulement un job interactif antérieur).
4. **Cache de prompt** : comparer les réponses et les évaluations `alma_eval` avec/sans cache ; vérifier l'absence de fuite d'état entre deux ordres.
5. **Contexte** : ordre long avec 12 lignes de skills + 4 échanges + liste d'apps : pas de dépassement silencieux de 4096 tokens ; réponse correcte.
6. **Langues** : tests « ouvre Notes », « ferme la fenêtre », « quelle heure est-il ? », « mets une alarme dans deux minutes » en français, en plus des tests en/es/pt existants.
7. **Cloud** : chaque fournisseur (Gemini, Groq, OpenRouter, Mistral, OpenCode Zen) avec clé réelle : connexion, clé invalide, erreur réseau, timeout, annulation, mode JSON, désactivation du raisonnement ; ne pas journaliser la clé.
8. **Moteur** : arrêt/redémarrage, changement de modèle/backend/threads, fermeture/reprise de Hands, verrouillage de session.

---

## 7. Points de vigilance et écarts documentaires connexes

Ces points ne sont pas tous des causes de lenteur, mais ils rendent le diagnostic et la communication difficiles :

- **Documentation en retard sur le code** (déjà constaté lors de l'étude Alma) : `docs/AI.md` dit Ear « coming soon » alors que l'UI et le code savent l'installer ; `docs/AI-CLOUD-PROVIDERS.md` parle d'implémentation en cours alors que `cloud.c`/`engine.c`/`CloudBrain` sont branchés ; le GPU est décrit « en attente d'approbation » alors que le code backend existe (disponibilité des paquets GPU à vérifier) ; la CLI `alma` est décrite « awaiting maintainer's approval » alors que `tools/iso/mkdeb.sh` l'installe ; « One brain, many functions » sous-estime Sentinela/Writing/Hands ; le mot « local » est parfois utilisé alors que le modèle cloud est sélectionnable et envoie le contexte au fournisseur.
- **États incohérents** : un job cloud écrit `E.state = "off"` dans l'état global du moteur local (cf. §3.5) sans arrêter le processus; l'UI peut afficher `off` alors que le modèle local est encore chargé, et le chemin d'extinction par inactivité ne le tue plus.
- **Pas de budget de tokens** côté `llm_agent_body` : les plafonds existent séparément (4 échanges, 12 notes, 64 apps, 4096 contexte) mais aucun composant ne garantit que la somme tient dans le contexte.
- **Modèle partagé** : changer le modèle pour Sentinela/Writing change aussi celui d'Alma ; le choix cloud/local est global. L'UI devrait le rappeler, et les recommandations de rapidité devraient être pensées par usage (Sentinela en arrière-plan vs Alma interactive).
- **Docs d'évaluation** : les chiffres 12–14 s / ≈ 44 s proviennent d'une seule machine et de peu de séries ; ils doivent servir de base de comparaison, pas de garantie. Ajouter p50/p95 de latence dans les évaluations futures.

---

## 8. Conclusion

Alma est **un seul assistant avec un seul moteur d'agent**, que l'inférence soit locale ou cloud. C'est un bon design, et les outils, permissions, approbations et audits ne doivent pas être dupliqués. La lenteur actuelle n'est donc pas à chercher dans une prétendue différence de fonctionnalités entre local et cloud : elle vient de **coûts cumulés** — boucle multi-appels, worker unique saturé par tous les jobs, moteur local arrêté trop tôt, cache de prompt désactivé, transport cloud recréé à chaque étape, raisonnement cloud non maîtrisé, annulation incomplète, heuristiques limitées à trois langues et absence de télémétrie.

En traitant d'abord **l'annulation, la séparation des files, la durée de vie du moteur, le transport cloud et le cache/budget de prompt**, puis en **raccourcissant les parcours usuels** (surtout en français) et en ajoutant une **vraie observabilité**, Alma peut devenir nettement plus rapide et prévisible sans affaiblir d'un iota les garanties de sécurité. Les mesures avant/après sont indispensables pour prioriser les derniers réglages (notamment le choix des modèles cloud et la taille du contexte local).

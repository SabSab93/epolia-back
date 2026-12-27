# Supervision Epolia · Back #255

## Tester hors ligne

Dans ce dossier, avec Node 24, exécuter `node --test monitoring.test.mjs`.
Les tests simulent les décisions de notification. Ils n’appellent ni les hébergeurs ni Teams.

Dans Grafana, importer `dashboard.example.json` avec la source intégrée TestData. Toutes les valeurs sont fictives. Laisser le tableau privé. Une invitation en lecture seule est distincte du lien de connexion.

## Préparer un relevé manuel

```sh
node dashboard.mjs readings.example.json > /tmp/epolia-quotas.json
```

Importer ce second fichier avec TestData pour tester la vue par jour. Pour de vrais relevés après accord, conserver le fichier de travail hors de Git. Remplacer les exemples et conserver une seule ligne par jour, environnement et indicateur. Utiliser la date de Paris, une consommation cumulée sur la période du portail et sa limite dans la même unité. Ne jamais additionner les relevés cumulés. Utiliser null quand une valeur manque. Les valeurs sont visibles aux lecteurs du tableau.

| Portail | Indicateurs | Vérification |
| --- | --- | --- |
| Azure étudiant | azureCredit | Dépenses et crédit initial en USD sur la même période. Compter une seule fois un crédit partagé. |
| Render | renderHours, renderTransfer | Heures et Go. Le Front PP partage l’API DEV. |
| Supabase | database, storage | Taille de base et fichiers en Mo. |
| Vercel | vercelTransfer | Transferts en Go, séparés uniquement si le portail distingue les projets. |

Les relevés restent manuels. Les exports [Render](https://render.com/docs/metrics-streams) et [Vercel](https://vercel.com/docs/drains) exigent des offres supérieures. Ne pas interroger les URL applicatives pour vérifier une veille. Pour une projection, comparer deux relevés de crédit sur la même période et indiquer les dates, le rythme et l’hypothèse de consommation. Le solde du portail fait foi.

## Vérifier Teams

1. Confirmer le canal privé, les deux membres et les droits Workflows sans supplément. Pour un canal privé, vérifier la publication en tant qu’utilisateur selon le [guide Grafana](https://grafana.com/docs/grafana/latest/alerting/configure-notifications/manage-contact-points/integrations/configure-teams/).
2. Après accord, réserver le webhook au point de contact Grafana. Ne jamais l’inscrire dans le dépôt, le tableau, les journaux ou la conversation.
3. Grouper par environnement, service et ressource. Tester 69 %, 70 %, 90 %, répétition, perte de mesure et retour sous 70 %. Vérifier la réception, y compris dans l’historique du flux. Une absence de données ne confirme aucune reprise.
4. Tester une panne fictive, la veille normale, une analyse longue et la désallocation attendue après dix minutes d’inactivité. Aucune sonde active. Ne transmettre que le service, l’environnement, l’alerte, l’action et le lien privé.
5. Pour couper les envois, suspendre le routage puis désactiver le flux. Si le lien fuit, le révoquer et remplacer le secret après accord.

Les règles locales ne sont pas des alertes Grafana actives. Les alertes automatiques nécessitent une source alimentée et un routage validé. Aucun abonnement payant ni carte.

## Tableaux réels

Dans Grafana, ouvrir Epolia pour la synthèse, le Front et le Back. Epolia Admin sépare les deux environnements internes. Pour régénérer les exports, lancer `node boards.mjs`. Choisir le dossier correspondant avant l’import et vérifier le titre et l’UID. La source est grafanacloud-prom.

Avec les CLI Vercel et Supabase connectées, lancer `node collect.mjs` pour prévisualiser. Si nécessaire, définir SUPABASE_BIN avec le chemin du binaire. L’option `--send` envoie uniquement les agrégats à Paris avec le trousseau macOS. Aucune URL applicative interrogée. Les accès locaux ne sont pas transférés dans la CI.

- Lire l’heure du relevé. Après 24 h, élargir la plage du tableau pour retrouver une ancienne mesure. Les compteurs de trafic se basent sur une heure glissante. Une limite de 500 lignes avec pagination ou une période incomplète bloque le calcul.
- Les 3xx peuvent venir de la protection du site. Les 429 signalent une limitation. Les 5xx justifient un contrôle de la dernière livraison et des erreurs serveur. Comparer les taux uniquement à partir de 20 requêtes.
- Un état Supabase sain confirme le projet. La disponibilité du parcours, la latence et ClamAV nécessitent encore des mesures applicatives. Ne jamais réveiller la VM par une sonde.
- Relever les dépenses cumulées et le pourcentage restant dans Azure Education. Conserver la devise affichée. Séparer le budget commun des coûts attribuables à la VM. Dans Supabase Usage, filtrer le projet et distinguer le quota PostgreSQL par projet du stockage mutualisé. Les valeurs sont arrondies. Les relevés des portails restent manuels.
- Teams reçoit uniquement les essais autorisés dans le canal privé Supervision. Vérifier les membres et le cadenas avant tout test. Une vraie résolution se reconnaît au statut RESOLVED. Ne jamais inclure les secrets, les requêtes ou l’identité d’un utilisateur dans les notifications.

## Collecte des livraisons

`node remote.mjs` lit au plus 100 exécutions par dépôt public. Seule la dernière exécution de chaque environnement est prise en compte. Un échec du workflow ne démontre pas une panne. Une livraison en attente ou un historique absent ne renvoie aucune valeur.

Le workflow `.github/workflows/monitoring.yml` démarre uniquement sur la branche par défaut après fusion. Il utilise GRAFANA_METRICS_WRITE, une clé dédiée à metrics:write, et un exécuteur Linux standard sur dépôt public. Quatre passages par jour, deux minutes maximum par passage, sans artefact. Aucun jeton personnel des hébergeurs. Cette étape couvre seulement GitHub Actions. Les métriques des applications doivent rester séparées des résultats de livraison.

Avant toute livraison, exécuter `node --test *.test.mjs`. Conserver les secrets et les relevés réels hors du dépôt.

## Relevés journaliers et budget

Les tableaux réels utilisent les unités du portail. Le CSV de démonstration en dollars est indépendant. Pour un relevé manuel, partir de la structure de `portals.example.json` et saisir uniquement les chiffres vérifiés dans un nouveau fichier privé hors du dépôt. Omettre toute ligne inconnue. Les limites de l’exemple sont fictives.

```sh
node portals.mjs ~/epolia-suivi/portails.json ~/epolia-suivi/historique.json 2027-12-24 2027-02-28
```

La première date est l’expiration du crédit, la seconde est l’horizon à estimer. Les remplacer selon le portail et la date de soutenance. Le script écrit un historique local privé et affiche une prévision. L’option `--send` transfère les seuls relevés à Grafana après autorisation. Aucun envoi de l’historique.

- Pour le crédit, saisir le solde restant et son total dans la même devise ou le pourcentage restant sur 100. Le coût mensuel est en euros. Il peut inclure plusieurs ressources. Le rattachement au Back DEV correspond à l’environnement Azure utilisé au départ. Ne pas dupliquer ce crédit en PROD.
- Pour chaque autre quota, saisir le volume utilisé et sa limite dans la même unité. Conserver une seule ligne par quota commun. Les ressources d’une organisation partagée peuvent inclure des projets extérieurs à Epolia.
- Le dernier relevé du jour à Paris remplace le précédent pour cet indicateur. Un pourcentage sur 24 h et un coût mensuel cumulé ne doivent jamais être additionnés. L’archive est limitée aux jours effectivement relevés.
- La projection prolonge la différence des deux derniers soldes journaliers comparables. Elle suppose une dépense constante, sans recharge ni nouvelle VM. Après un renouvellement, commencer un nouvel historique. Un solde manquant, en hausse ou un horizon après expiration invalide l’estimation. La prévision ne constitue pas un plafond de dépense.

## Intervenir sur une alerte

Dans Teams, vérifier le cadenas de Supervision, puis contrôler le service, l’environnement et la date. Ouvrir la synthèse Grafana et vérifier la source avant toute intervention. À 70 % du quota utilisé, examiner le rythme de consommation. À 90 %, prévenir les responsables et suspendre les essais non essentiels après accord. Pour Azure, les seuils correspondants sont 30 % et 10 % de crédit restant.

Si Teams ne reçoit rien, regarder l’historique Notifications de la règle dans Grafana et l’historique du flux dans Teams. Une acceptation HTTP seule ne confirme pas la publication. Vérifier la connexion du propriétaire et la cible privée. Après correction, contrôler le dernier état avant de rejouer une seule notification autorisée. Un second propriétaire du flux requiert un accord distinct. Être membre du canal ne rend pas propriétaire du flux.

En cas de fuite, suspendre les notifications puis désactiver le flux et révoquer ou remplacer son URL dans Microsoft. Remplacer le lien dans le point de contact et effectuer un test privé autorisé avant reprise. Pour stopper la collecte, désactiver le workflow s’il est installé et révoquer les clés concernées dans Grafana Cloud Access Policies. Le relevé manuel ne crée aucun service permanent.

## Compteurs du Back

Désactivés par défaut. Après accord, utiliser une clé dédiée par environnement dans EPOLIA_METRICS_WRITE avec NODE_ENV=production et DEPLOY_ENV=dev ou prod. Ne réutiliser ni le secret CI ni la clé du Mac. Supprimer la variable et redémarrer pour désactiver. La VM conserve ses trois fichiers et ne reçoit aucune nouvelle clé.

Le serveur transmet au plus une fois par minute les nombres de réponses, d’erreurs, de refus et de scans. Il ignore la route de santé. Aucune sonde. En l’absence de trafic et de relevé de maintenance, aucune requête. Une fenêtre perdue sur redémarrage ou erreur réseau reste manquante. Une minute isolée ne prouve pas une disponibilité continue.

Le p95 indique une borne par tranche pour les minutes avec au moins 20 réponses. Au-delà de 60 s, le compteur latency_overflow signale le dépassement. Le délai de réveil va de la demande acceptée au prochain contrôle réussi de l’application sous trois minutes. Seul Azure peut confirmer l’arrêt réel de la VM. Consulter le journal d’activité et l’état désalloué. Une demande acceptée ou un silence à 21 h ne prouvent pas l’arrêt.

Les alertes de test sont retirées après vérification de FIRING puis RESOLVED dans Supervision. Les alertes permanentes nécessitent une validation distincte. Prévoir un point de contrôle en cas de perte de collecte. Ne pas utiliser un retour à zéro artificiel en l’absence de mesure.

## Distinguer une veille et un incident

Le taux de réponses API sans erreur serveur couvre les cinq dernières minutes. Sur 20 réponses dont 2 erreurs 5xx, il vaut 90 %. Les refus 403 et 429 comptent comme des réponses du serveur. Sans réponse, la valeur reste inconnue. Une panne qui empêche toute remontée nécessite une vérification du portail Render. Ne pas déclencher de notification de rétablissement sur une série absente.

Pour la VM, consulter **Azure > Machines virtuelles > État**. Dans le relevé privé, renseigner `vm_running` avec `used` à 0 uniquement pour « Arrêté (libéré) » et 1 pour « En cours d’exécution ». Omettre la ligne dans les autres cas. Le dernier relevé ne donne ni l'heure exacte de l'arrêt ni la durée facturée. Vérifier la date sous le tableau et les événements de désallocation dans le journal d’activité. Ne jamais déduire une inactivité de dix minutes d’un seul relevé.

## Trafic et notifications

Le workflow Monitoring sur main utilise une autorisation Vercel temporaire limitée à la lecture des requêtes sur epolia-pp, epolia-admin-dev et epolia-admin. La permission Vercel inclut aussi des lectures de métadonnées d’équipe, de projets et de supervision. La commande sélectionne seulement le code HTTP et la date. La clé Grafana est distincte. Ne pas publier de journal brut.

- Toutes les cinq minutes, le job traffic lit la dernière tranche de cinq minutes terminée depuis au moins une minute. Il ignore les fenêtres incomplètes ou paginées et échoue si un site manque, sans bloquer les autres. Une exécution retardée peut sauter une tranche. Ne pas additionner des exécutions répétées. Les courbes montrent les relevés. La dernière date indique la fin de la fenêtre source.
- Les métriques des livraisons restent séparées, quatre fois par jour. Le déclenchement manuel sur main lit uniquement le trafic. Il ne lance aucun appel à l’application.
- La PROD Admin signale un incident à partir de cinq réponses 5xx représentant au moins 10 % des réponses. Le signal vaut 0 uniquement sur un trafic observé sans erreur serveur. Il reste absent en cas de silence, de données manquantes ou de baisse partielle. Pour la règle Grafana, conserver le dernier état en cas d’absence de données ou d’erreur. Le canal privé est Epolia Supervision. Vérifier la dernière livraison et la date des données avant intervention.
- La PP suit les mêmes seuils uniquement sur une plage explicitement déclarée. Pour une recette après accord, définir la variable GitHub EPOLIA_PP_RECIPE avec un début et une fin UTC séparés par une barre oblique, par exemple `2027-01-08T09:00:00Z/2027-01-08T11:00:00Z`. Durée maximale de 24 h. Sans plage valide aucun signal ne part. Clore les incidents avant la fin de recette. Une expiration ne prouve pas une reprise.
- La DEV reste silencieuse. Les relevés Azure, Supabase et quotas ne sont pas automatisés par ce workflow. Le Front DEV, le Front PROD et Render n’y ont pas accès.
- Pour interrompre la collecte, désactiver Monitoring dans Actions et retirer la politique Vercel epolia-monitoring. Vérifier les règles Grafana avant toute coupure volontaire.

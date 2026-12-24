# Déployer le contrôle des justificatifs en DEV puis en PROD

La démonstration scolaire conserve Vercel pour le Front, Render pour l’API et Supabase pour la base et les fichiers privés. Le même code sert dans les deux environnements du Back.

| Front         | API et données                                                                      | Livraison                                                |
| ------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------- |
| DEV et PP     | Back DEV et Supabase DEV, également utilisés en local si l’API DEV est sélectionnée | Automatique après les contrôles du pipeline              |
| PROD scolaire | Back et Supabase dédiés, avec des accès distincts de la DEV                         | Simulation avec approbation manuelle avant Execute Apply |

**Avant toute activation**, faire valider les réglages par Sabrina. Utiliser uniquement des comptes et justificatifs fictifs. L’espace privé seul ne suffit pas. Le dépôt reste bloqué tant que le Back ne peut pas joindre le stockage et obtenir un verdict favorable de l’antivirus. Aucun service payant ni carte bancaire.

## Ce que l’étudiant peut vérifier

- Le PDF reste intact. Pour une photo, l’original est sélectionné par défaut et peut contenir sa localisation. Si une copie plus légère est disponible, la cocher puis l’agrandir pour vérifier le nom, les dates et les codes. Seule la version choisie part à l’envoi.
- L’appareil prépare la copie à partir des pixels, sans recopier les métadonnées de la photo. Le JPEG est limité à 2 400 pixels sur le grand côté, en qualité 85 %. Le PNG conserve ses dimensions. Au-delà de 16 mégapixels, le Front conserve le PNG original pour limiter la mémoire utilisée.
- L’API limite les fichiers à 10 Mo et les images fixes à 50 mégapixels. Elle contrôle la structure du fichier sans le décompresser, avec au plus 4 096 sections par image examinées. Ces contrôles ne garantissent ni la lisibilité ni l’innocuité du document. L’analyse ClamAV reste obligatoire.
- Chaque processus du Back traite au maximum trois dépôts simultanés. Si les trois places sont prises, réessayer un peu plus tard.

## 1. Préparer l’antivirus

Utiliser un serveur privé approuvé et accessible depuis l’API. Prévoir 4 Gio de mémoire, les mises à jour des signatures avec FreshClam et un redémarrage automatique. Vérifier la date des signatures et la reprise après redémarrage. Surveiller la mémoire au rechargement des signatures.

- Laisser ClamAV écouter uniquement sur la boucle locale du serveur. Ne jamais rendre le port 3310 public.
- Accepter les flux de l’API sur une passerelle TLS avec authentification mutuelle. Ne pas journaliser le fichier. Isoler les fichiers temporaires et les exclure des sauvegardes.
- Dédier un certificat client au Back DEV. Le certificat du serveur doit couvrir son nom DNS. Prévoir le renouvellement des deux certificats et surveiller leur expiration.
- Activer les alertes sur les fichiers chiffrés et les limites dépassées. Accepter au moins 10 000 000 octets par flux.

### Installer sur une VM Linux avec Docker

Sur chaque machine, utiliser le [fichier Compose](docker-compose.yml) de la version validée, dans un répertoire dédié, sans fichier `.env` applicatif. Le noyau doit prendre en charge le montage temporaire `noswap` (Linux 6.4 ou plus récent). Ces commandes lancent uniquement le service antivirus.

```sh
docker compose --profile antivirus up -d --wait --wait-timeout 180 clamav
docker compose --profile antivirus port clamav 3310
docker compose --profile antivirus exec -T clamav clamdscan --version
docker update --restart unless-stopped "$(docker compose --profile antivirus ps -q clamav)"
```

Vérifier que le port affiché est `127.0.0.1:3310`. Après toute recréation du conteneur, revérifier sa politique de redémarrage. Vérifier également l'état de FreshClam et les mises à jour de sécurité de l'image. Le stockage persistant de l’antivirus sert aux signatures. Le serveur n’a besoin d’aucune clé Supabase.

### Mode à la demande sur Azure, après accord

En DEV, le dépôt ouvre à 8 h et ferme à 21 h, heure de Paris, y compris pour le Front PP. En PROD, il est accessible à toute heure une fois le service activé. Aucune machine ne démarre à heure fixe.

1. Un étudiant connecté et confirmé ouvre le formulaire de justificatif pendant son inscription, un renouvellement ou un changement d’études. Le Front appelle `POST /api/student-verifications/prepare` sans document. Le Back réveille la machine si nécessaire. Les simples connexions et la consultation du tableau de bord restent sans effet.
2. Une réponse 202 indique un démarrage en cours. Le Front interroge le même chemin en GET toutes les cinq secondes, pendant trois minutes au maximum. Il conserve le fichier sur l’appareil. L’attente réelle reste à mesurer en DEV.
3. Le Back n’annonce la disponibilité qu’après une réponse de ClamAV sur la connexion authentifiée. Le Front revérifie au clic d’envoi. Si la machine s’est endormie entre-temps, attendre le retour du service, puis confirmer à nouveau. Aucun envoi en arrière-plan. Le Back bloque le stockage sans verdict favorable.
4. Le relais de la machine demande la [désallocation Azure](https://learn.microsoft.com/en-us/rest/api/compute/virtual-machines/deallocate?view=rest-compute-2025-04-01) dix minutes après la dernière activité, même si Render s’endort. Chaque préparation active et chaque analyse relancent ce délai. Les sondes et la consultation de l’état ne le prolongent pas. À 21 h en DEV, les analyses déjà engagées se terminent et les nouveaux dépôts sont refusés.

Prévoir une machine distincte par environnement. Vérifier la région, les crédits et le coût du disque et de l’adresse IP, qui peuvent rester facturés après désallocation. Conserver la limite de dépenses du crédit étudiant et faire valider les coûts avant création.

Sur la VM, copier uniquement les trois fichiers JavaScript de `dist/scanner/` produits par `npm run build`. Utiliser Node.js 24 et lancer `node dist/scanner/host.js` sous un compte dédié, supervisé au démarrage par systemd avec redémarrage automatique. Le minuteur doit démarrer même si ClamAV est en panne. Définir seulement `DEPLOY_ENV` (`dev` ou `prod`) et `CLAMAV_AZURE_VM_ID` (identifiant Azure complet de cette VM). Donner à [l’identité managée système de la VM](https://learn.microsoft.com/en-us/entra/identity/managed-identities-azure-resources/how-to-use-vm-token) uniquement le droit `Microsoft.Compute/virtualMachines/deallocate/action` sur elle-même. Autoriser son accès direct aux métadonnées Azure et interdire cet accès aux conteneurs.

Exemple de service [stunnel](https://manpages.ubuntu.com/manpages/noble/man8/stunnel4.8.html) sur la machine de ClamAV, avec une adresse privée à adapter. Le fichier `api-dev.pem` contient uniquement le certificat public du client autorisé. En mode à la demande, le relais sur 3311 reçoit les flux authentifiés et les transmet à ClamAV sur 3310. Garder les deux ports sur la boucle locale. Le branchement direct sur 3310 est réservé au mode permanent sans automatisation Azure.

```ini
[clamav-dev]
accept = 10.0.0.5:443
connect = 127.0.0.1:3311
cert = /etc/stunnel/server-chain.pem
key = /etc/stunnel/server-key.pem
CAfile = /etc/stunnel/api-dev.pem
verifyPeer = yes
sslVersionMin = TLSv1.2
```

Une adresse privée exige un chemin réseau depuis Render. Vérifier la connectivité avant le déploiement. Si le réseau privé ne relie pas les deux hébergeurs, limiter la passerelle TLS aux [plages de sortie du Back](https://render.com/docs/outbound-ip-addresses) via le pare-feu de la VM. Ces adresses sont partagées. L’authentification mutuelle reste obligatoire. Ne pas exposer directement ClamAV. Voir les [précautions de ClamAV](https://docs.clamav.net/manual/Usage/Scanning.html) et les [ressources recommandées](https://docs.clamav.net/Introduction.html).

## 2. Raccorder le Back DEV

Dans Supabase DEV, vérifier l’espace privé existant. Limiter les formats à PDF, JPEG et PNG. Accepter une limite comprise entre 10 000 000 et 10 485 760 octets. L’API garde un plafond de 10 000 000 octets. Vérifier que les utilisateurs du Front ne peuvent ni lire ni écrire directement dans cet espace.

Dans Render, sur le seul service Back DEV, conserver `NODE_ENV=production`. Ne placer aucune de ces valeurs dans le Front, Git, une capture ou un commentaire de PR.

| Variable serveur                      | Valeur à renseigner                                                                     |
| ------------------------------------- | --------------------------------------------------------------------------------------- |
| `SUPABASE_STORAGE_URL`                | Origine HTTPS du projet Supabase DEV du Back, sans chemin                               |
| `SUPABASE_STORAGE_SECRET`             | Clé serveur dédiée à ce projet, jamais la clé publique ni celle de l’Admin              |
| `STUDENT_VERIFICATION_BUCKET`         | Identifiant de l’espace privé des justificatifs                                         |
| `CLAMAV_TLS_HOST` et `CLAMAV_PORT`    | Nom DNS sans préfixe et port de la passerelle TLS                                       |
| `CLAMAV_TLS_CA`                       | Certificat PEM de l’autorité du serveur                                                 |
| `CLAMAV_TLS_CERT` et `CLAMAV_TLS_KEY` | Certificat client PEM du Back et clé privée correspondante, avec les retours à la ligne |

La liste `STUDENT_VERIFICATION_REVIEWER_IDS` reste indépendante. Une liste vide interdit la consultation aux administrateurs. Les droits de l’interface Admin seule ne donnent pas accès aux justificatifs du Back.

Pour le mode à la demande, prévoir sur le Back le même `DEPLOY_ENV` et le même `CLAMAV_AZURE_VM_ID` que sur sa VM. L’identifiant suit la forme `/subscriptions/<guid>/resourceGroups/<groupe>/providers/Microsoft.Compute/virtualMachines/<nom>`. Fournir à Render `CLAMAV_AZURE_TENANT_ID`, `CLAMAV_AZURE_CLIENT_ID` et `CLAMAV_AZURE_CLIENT_SECRET` via les secrets serveur. Limiter l’application Azure au droit [de démarrage](https://learn.microsoft.com/en-us/rest/api/compute/virtual-machines/start?view=rest-compute-2025-04-01) `Microsoft.Compute/virtualMachines/start/action` sur cette seule VM. Prévoir la rotation du secret. Sans variable `CLAMAV_AZURE_*` renseignée, le mode local ou permanent existant reste en place. Une configuration partielle bloque le dépôt.

Livrer la route de préparation du Back avant d’activer ce Front. Un ancien Back sans cette route bloque l’envoi côté Front. L’anti-doublon des démarrages s’applique à une seule instance Render. Prévoir une coordination si le nombre d’instances augmente.

## 3. Vérifier la livraison

Au démarrage, chercher `student_upload_check` dans les journaux du Back. En cas de doute, relancer le contrôle dans l’environnement de l’API compilée.

```sh
node dist/modules/students/verifications/student-verification-readiness.js
```

Ce contrôle lit les paramètres du stockage. Il envoie un texte fictif en mode permanent ou une sonde passive en mode à la demande. Une machine en veille peut donc donner `antivirus: false`. Pour vérifier le service actif, ouvrir le formulaire avec le compte fictif, attendre la disponibilité et relancer ce contrôle. Une sortie 0 et les trois indicateurs à `true` confirment ces deux contrôles. La route `/api/health` vérifie uniquement que l’API répond.

| Indicateur       | En cas de valeur `false`                                                                                        |
| ---------------- | --------------------------------------------------------------------------------------------------------------- |
| `privateStorage` | Vérifier le projet, la clé serveur, le nom de l’espace, sa confidentialité, les formats et la limite.           |
| `antivirus`      | Vérifier la connectivité, les certificats, le port de la passerelle, les signatures et le délai de 15 secondes. |
| `ready`          | Garder la recette ouverte. Les autres fonctions de l’API restent accessibles.                                   |

Ensuite, avec des comptes de test autorisés et un PDF fictif, vérifier le parcours complet.

1. Déposer le PDF depuis le Front DEV. Vérifier une seule demande en attente et l’absence de doublon après un second envoi.
2. Contrôler que seul un relecteur habilité peut ouvrir le fichier. Tester aussi le refus d’un accès non habilité.
3. Enregistrer une décision de test. Vérifier la suppression du fichier après le passage de la maintenance. Elle s’exécute environ chaque minute lorsque l’API tourne. Surveiller `student_document_cleanup_overdue`. Sans décision, le délai de traitement prévu est de 30 jours.
4. Rejouer les pannes sur une instance isolée. Aucun dépôt ne doit réussir si le scanner ou le stockage est indisponible. Après rétablissement, vérifier qu’un nouvel envoi fonctionne.
5. Simuler une perte de réponse du stockage après envoi. Le Back tente une suppression immédiate et garde une seconde tentative prévue après 15 minutes. Vérifier la suppression effective lorsque la maintenance tourne. Si le service Render est en veille, le traitement attend son réveil.

Le workflow **Quality Check** teste sur GitHub le relais et un ClamAV réel avec des certificats temporaires, puis vérifie séparément le parcours sur PostgreSQL avec stockage simulé. Les tests simulent les appels Azure et l’écoulement des dix minutes. Ils ne valident pas les accès des hébergeurs.

Pour la recette Azure, partir de la machine désallouée. Ouvrir deux formulaires simultanément, vérifier un seul démarrage, chronométrer le premier dépôt fictif puis un second. Quitter les formulaires. Vérifier que la demande d’arrêt part après dix minutes et contrôler dans Azure que la machine passe réellement à l’état **Désallouée**. Refaire le test après un redémarrage de Render et à la fermeture DEV. Prévoir une alerte indépendante sur la durée de fonctionnement de la VM dans la [#255](https://github.com/SabSab93/epolia-back/issues/255).

## 4. En cas de panne

Surveiller `scanner_start_failed` côté Render, `scanner_listener_failed` et `scanner_deallocate_failed` côté VM. Les événements `scanner_start_requested` et `scanner_deallocate_requested` indiquent une demande acceptée. Vérifier son résultat dans Azure. La VM redemande sa désallocation chaque minute si elle tourne encore. Si le système ne démarre pas, si le relais plante en boucle ou si Azure refuse l’arrêt, le calcul peut rester facturé. Vérifier les analyses en cours, faire désallouer la machine depuis le portail et contrôler son état avant de rouvrir le service.

Suspendre les nouveaux dépôts en retirant la configuration TLS de l’antivirus après validation. Conserver les accès au stockage pour la suppression des documents existants. Restaurer les réglages précédents ou la version validée de l’API. Ne supprimer ni l’espace privé ni les données. Ne pas annuler de migration. Refaire le contrôle et le dépôt fictif avant réouverture.

## 5. Préparer la démonstration PROD

- Reprendre la version testée sur une machine réservée à la PROD. Séparer l’antivirus, les autorités de confiance, les certificats, les accès de revue et le projet Supabase. Vérifier qu’un certificat DEV est refusé côté PROD avant d’accepter des dépôts.
- Vérifier les quotas gratuits et la disponibilité du serveur antivirus avant la démonstration. Surveiller la mémoire, la date des signatures, l’expiration des certificats et les échecs de suppression. Mesurer le temps de réponse avec plusieurs fichiers fictifs de 10 Mo avant ouverture.
- Rejouer les contrôles de disponibilité, le dépôt fictif, les contrôles d’accès et la suppression. Vérifier aussi la reprise après une interruption et le renouvellement des certificats.
- Garder la simulation tant que les ressources gratuites et l’accès au scanner privé ne sont pas confirmés. Ne jamais utiliser le stockage DEV en secours. Pour une publication réelle, faire valider le projet Vercel, l’URL de l’API Render, les origines CORS et les secrets PROD. Vérifier qu’une origine DEV est refusée par le Back PROD. Conserver la confirmation manuelle.

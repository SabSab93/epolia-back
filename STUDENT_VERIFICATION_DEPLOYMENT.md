# Déployer le contrôle des justificatifs en DEV puis en PROD

Le Front local et le site DEV utilisent la même API Render quand l’API DEV est sélectionnée. L’API vérifie les droits, analyse le fichier avec ClamAV puis enregistre uniquement les fichiers sains dans Supabase Storage. Le Mac peut rester éteint. La PP Front utilise elle aussi cette API.

**Avant toute activation**, Sabrina valide le serveur privé, son coût et les réglages de la DEV. Ne pas utiliser de vrais justificatifs pour la recette. La PROD demande des ressources, des secrets et une validation distincts.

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

Exemple de service [stunnel](https://manpages.ubuntu.com/manpages/noble/man8/stunnel4.8.html) sur la machine de ClamAV, avec une adresse privée à adapter. Le fichier `api-dev.pem` contient uniquement le certificat public du client autorisé.

```ini
[clamav-dev]
accept = 10.0.0.5:443
connect = 127.0.0.1:3310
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

## 3. Vérifier la livraison

Au démarrage, chercher `student_upload_check` dans les journaux du Back. En cas de doute, relancer le contrôle dans l’environnement de l’API compilée.

```sh
node dist/modules/students/verifications/student-verification-readiness.js
```

Ce contrôle lit les paramètres du stockage et envoie un texte fictif à l’antivirus. Une sortie 0 et les trois indicateurs à `true` confirment ces deux contrôles. La route `/api/health` vérifie uniquement que l’API répond.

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

Le workflow **Quality Check** teste sur GitHub un ClamAV réel avec des certificats temporaires, puis vérifie séparément le parcours sur PostgreSQL avec stockage simulé. Il ne valide pas les accès Render et Supabase.

## 4. En cas de panne

Suspendre les nouveaux dépôts en retirant la configuration TLS de l’antivirus après validation. Conserver les accès au stockage pour la suppression des documents existants. Restaurer les réglages précédents ou la version validée de l’API. Ne supprimer ni l’espace privé ni les données. Ne pas annuler de migration. Refaire le contrôle et le dépôt fictif avant réouverture.

## 5. Préparer la PROD

- Reprendre la version testée sur une machine réservée à la PROD. Séparer l’antivirus, les autorités de confiance, les certificats, les accès de revue et le projet Supabase. Vérifier qu’un certificat DEV est refusé côté PROD avant d’accepter des dépôts.
- Valider le budget de fonctionnement continu et les responsabilités de maintenance. Surveiller la mémoire, la date des signatures, l’expiration des certificats et les échecs de suppression. Mesurer le temps de réponse avec plusieurs fichiers fictifs de 10 Mo avant ouverture.
- Rejouer les contrôles de disponibilité, le dépôt fictif, les contrôles d’accès et la suppression. Vérifier aussi la reprise après une interruption et le renouvellement des certificats.
- Conserver la confirmation manuelle de mise en service. Les ressources et frais de l’API, de la base et des sauvegardes se chiffrent séparément de l’antivirus.

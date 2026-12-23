# Epolia Backend

API de la marketplace Epolia, un projet de fin de master mettant en relation des particuliers et des étudiants pour des services de proximité.

Le backend utilise Express, TypeScript, PostgreSQL et Prisma. Swagger documente l'API et Jest couvre les routes.

## Démarrage local

Prérequis : Node.js 22, npm et Docker avec Docker Compose.

```bash
cp .env.example .env
npm ci
docker compose up -d postgres
npm run prisma:generate
npm run prisma:migrate
npm run dev
```

Adapter les variables de `.env`, notamment `JWT_SECRET`. La configuration fournie utilise PostgreSQL sur le port `5433` et l'API sur le port `3000`.

La migration initiale du MLD final est prévue pour une base neuve. Une base utilisant les anciennes migrations nécessite une migration de transition pour conserver ses données.

## Environnements

Le projet utilise les mêmes variables pour les environnements local, développement et production. Les valeurs changent selon l'environnement, pas la structure de configuration.

Variables principales :

- `NODE_ENV` : uniquement `development`, `test` ou `production`. Toute autre valeur explicite bloque le démarrage. Sans cette variable, le lancement local utilise `development` ; l'image Docker utilise `production` par défaut.
- `PORT` : port HTTP du backend, `3000` par défaut.
- `DATABASE_URL` et `DIRECT_URL` : connexions PostgreSQL utilisées par Prisma. Avec Supabase, `DATABASE_URL` peut utiliser une connexion poolée ; `DIRECT_URL` doit utiliser la connexion directe pour les migrations.
- `DATABASE_SSL_CA` : obligatoire en production. Certificat de l'autorité du serveur PostgreSQL (Supabase : *Database Settings → SSL Configuration → Download certificate*), collé en entier. L'API chiffre alors la connexion et vérifie l'identité du serveur ; sans lui, le pilote `pg` de Prisma 7 se connecterait en clair. Vide en local avec la base Docker. Ne pas mettre `sslmode` dans `DATABASE_URL`.
- `CORS_ORIGIN` : origines web autorisées, séparées par des virgules.
- `JWT_SECRET` : obligatoire en production, avec au moins 32 caractères hors espaces de début et de fin. Les valeurs de développement `dev-secret-change-me` et `change-me-in-local-env` sont refusées.
- `REGISTRATION_TERMS_VERSION` : version exacte des CGU présentées à l’inscription. Tant qu’aucune version n’est configurée, la création de compte renvoie `503 REGISTRATION_TERMS_UNAVAILABLE`.
- `STUDENT_VERIFICATION_REVIEWER_IDS` contient les UUID des comptes admins habilités à traiter les justificatifs, séparés par des virgules. Une liste vide refuse l’accès aux routes admin des justificatifs. Modifier la liste dans la configuration serveur, puis redémarrer l’API.

Les connexions applicatives demandent le fuseau UTC pour préserver les horodatages avec l’adaptateur Prisma. Si le pooler filtre les options de connexion, la base doit fournir des sessions en UTC. C’est le réglage par défaut de Supabase.

Pour tester l’inscription, configurer une version de test dans l’API et envoyer cette même version depuis l’interface avec le document provisoire « CGU à compléter ».

Exemple local :

```dotenv
NODE_ENV=development
JWT_SECRET=change-me-in-local-env
CORS_ORIGIN=http://localhost:3000,http://localhost:8081
```

En local, un `CORS_ORIGIN` absent ou égal à `*` autorise toutes les origines. En production, une liste non vide d'origines connues est obligatoire, et `*` est refusé, même dans une liste :

```dotenv
NODE_ENV=production
CORS_ORIGIN=https://epolia.fr,https://admin.epolia.fr
```

Ajouter un `JWT_SECRET` généré avec une source cryptographique sécurisée, par exemple avec `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`, et le fournir hors du dépôt. La longueur minimale seule ne garantit pas la qualité du secret. En déploiement, conserver `NODE_ENV=production` et ne pas injecter le fichier `.env` local dans le conteneur.

Les applications mobiles natives ne sont pas bloquées par CORS de la même façon qu'un navigateur, mais leurs vues web éventuelles le sont.

Le fichier `.env` reste local et ne doit pas être commité.

## API

| Point d'entrée | URL locale                                               |
| -------------- | -------------------------------------------------------- |
| Swagger        | http://localhost:3000/api/docs (désactivé en production) |
| Health check   | http://localhost:3000/api/health                         |

Les routes utilisent le préfixe `/api`. L'authentification locale, les profils utilisateur et étudiant, et l'administration des utilisateurs sont implémentés.

Swagger regroupe les contrats des routes et les exemples d’appels.

### Vérifier l’API commune à DEV et PP

Depuis le Back après `npm ci`, lancer le contrôle DEV. Pour la préproduction, utiliser l’origine HTTPS exacte du site approuvé dans `PP_ORIGIN`, sans chemin ni barre oblique finale.

```sh
node_modules/.bin/ts-node tests/smoke/shared-api.ts dev
node_modules/.bin/ts-node tests/smoke/shared-api.ts pp "$PP_ORIGIN"
```

Le contrôle interroge uniquement l’API DEV de [Front #86](https://github.com/SabSab93/epolia-front/issues/86), sans cookie, clé ni redirection. Il vérifie la santé, les réponses CORS et la lecture du catalogue. Le mode DEV laisse la PP non vérifiée. Le mode PP exige une origine distincte et compare les identifiants des domaines pour les deux origines. L’adresse PP sert uniquement d’en-tête `Origin`.

La [recette partagée](https://github.com/SabSab93/epolia-back/issues/220) reste soumise à trois vérifications complémentaires.

- Depuis chaque site, confirmer dans le navigateur la destination réelle des requêtes. Autoriser les origines exactes du Front. Le navigateur Admin doit passer par le [serveur Admin](https://github.com/SabSab93/epolia/issues/24), qui appellera [l’API métier](https://github.com/SabSab93/epolia-back/issues/229). Aucun accès PostgreSQL depuis un navigateur.
- Vérifier séparément la [cible PostgreSQL DEV](https://github.com/SabSab93/epolia-back/issues/219) côté serveur. Deux catalogues identiques ne prouvent pas l’identité de la base. Pour les essais manuels simultanés, réserver des comptes de test distincts sur cette base persistante. Garder les tests automatisés qui écrivent sur une base isolée.
- Relever côté hébergeur l’[identifiant de l’image](https://github.com/SabSab93/epolia-back/issues/222) avant et après la recette. Une livraison PP ne crée ni serveur ni base, ne redéploie pas l’API et ne lance aucune migration ou remise à zéro. Si l’image change en DEV, recommencer la recette PP. Si une preuve manque, laisser ce point en attente.

### Récupération du mot de passe

Configurer `PASSWORD_RESET_ORIGIN` avec l’origine publique du front, en HTTPS en production. En local, la valeur par défaut est `http://localhost:5173`. Prévoir le routage web de `/nouveau-mot-de-passe` vers l’application. Configurer `RESEND_API_KEY` et `EMAIL_FROM` et désactiver le suivi des clics sur les e-mails de récupération. Ne jamais journaliser le corps des requêtes ni les liens.

`POST /api/auth/password-reset/request` accepte une adresse e-mail et répond 202 avant le traitement de la demande. Ce statut ne confirme ni l’existence du compte ni la livraison. Le lien expire après 30 minutes. Le dernier envoi accepté remplace le précédent. Les limites d’un envoi par minute et de cinq sur 24 h sont distinctes des codes de vérification.

Le front retire le jeton du fragment de l’URL. Il l’envoie uniquement dans le corps JSON de `POST /api/auth/password-reset/inspect` pour récupérer l’adresse du compte, puis de `POST /api/auth/password-reset/confirm` avec le nouveau mot de passe. Seule la confirmation réussie consomme le lien. Elle ferme les sessions et déclenche un e-mail de sécurité. L’utilisateur doit se reconnecter et, si nécessaire, confirmer son adresse par code.

### Sauvegarde automatique du parcours étudiant

Envoyer `If-Student-Draft: true` uniquement pour les sauvegardes automatiques de ces routes.

- `PATCH /api/student-profiles/me` et `PATCH /api/user-profiles/me` pour la présentation, le rayon et la ville.
- `POST /api/student-educations` pour la création d’une formation avec sa clé d’idempotence.
- `PUT /api/student-service-selection/me` et `PUT /api/student-service-prices/me` pour les prestations et les tarifs.

Le serveur vérifie le statut sous le verrou utilisé par la publication. Il répond `409 STUDENT_PROFILE_NOT_DRAFT` si le profil est visible ou suspendu. Conserver alors la saisie et attendre une action volontaire. Une autre valeur de cet en-tête est invalide. Son absence conserve le comportement habituel et les contrôles d’accès de la route. Si le profil étudiant est absent, créer d’abord le brouillon avec `POST /api/student-profiles`.

### Identité publique de l’étudiant

Les routes propriétaires `GET /api/user-profiles/me` et `GET /api/users/:userId/profile` restent réservées au titulaire. Pour un brouillon complet, `GET /api/student-profiles/me` fournit `publicationPreview`. Présenter ces valeurs avant le clic puis renvoyer cet objet sous la clé `publicIdentity` à `POST /api/student-profiles/me/publish`. En cas de conflit, relire les informations et attendre une nouvelle confirmation.

Seul `GET /api/users/:userId/student-profile` peut exposer `publicIdentity` après les contrôles de visibilité. La réponse contient alors le prénom, une initiale, le nom de la commune et le rayon en kilomètres confirmés ensemble. Les routes du portfolio gardent leur projection propre. Une publication antérieure ou sans confirmation conserve le format sans identité. Les changements du compte ne remplacent jamais les valeurs publiées. Un retrait, même automatique, ou la suppression du profil commun efface la copie. Pour la modifier, retirer le profil puis le republier.

Appliquer la migration `20261218110000_confirm_student_public_identity` avant le démarrage de cette version. Elle ne recopie aucune donnée existante. Le contrôle des communes utilise une copie locale du [référentiel de l’API Découpage administratif](https://geo.api.gouv.fr/communes?fields=nom,code,codeDepartement,centre&format=json) récupérée le 21 décembre 2026. La carte utilise le centre officiel des seules communes dont le nom public est unique. Pour l’actualiser, exécuter `node scripts/refresh-french-cities.mjs`, vérifier les changements et mettre à jour la date. Aucune saisie personnelle ne part vers le référentiel.

### Études et justificatif

Le [cadrage des changements de formation en V1](STUDENT_EDUCATION_CHANGES.md) précise quand protéger les études et comment distinguer un changement de cursus d’un renouvellement.

### Suggestions étudiantes

Le [cadrage des suggestions de catalogue](CATALOG_SUGGESTIONS.md) distingue les signalements privés des modifications du catalogue officiel.

Appliquer la migration `20261221100000_student_education_changes` avant de démarrer la nouvelle version du serveur. Elle conserve les formations existantes. Seul un dossier lié à la même formation, au même étudiant et à la même offre, sans modification des études depuis le dépôt, peut reprendre une validation. Vérifier les dossiers historiques ambigus avant la mise en service.

Le champ privé `editLock` de `GET /api/student-educations/me` distingue une formation modifiable (`null`), en examen (`PENDING`) ou validée (`VERIFIED`). Le bloc `education` de `GET /api/student-verifications/me` indique les actions autorisées. Pour préparer un remplacement, envoyer la nouvelle déclaration datée à `PUT /api/student-educations/{activeId}/replacement` et présenter les prestations renvoyées. Envoyer ensuite le justificatif avec le nouvel identifiant `id`. Après un refus, utiliser `education.activeId` pour préparer une correction et `education.id` pour déposer un nouveau fichier sans changer la formation.

## Commandes

Le build et la vérification des types utilisent le compilateur natif TypeScript 7. Jest, ESLint et `ts-node` utilisent l’API JavaScript de TypeScript 6. Les scripts du projet sélectionnent le compilateur natif par son chemin pour éviter de dépendre du binaire `tsc` résolu par npm.

| Commande                  | Usage                                                 |
| ------------------------- | ----------------------------------------------------- |
| `npm run dev`             | Démarrer en développement                             |
| `npm run build`           | Compiler dans `dist/`                                 |
| `npm run start`           | Démarrer la version compilée                          |
| `npm run typecheck`       | Vérifier les types du code et des tests              |
| `npm run lint`            | Vérifier le code hors fichiers de tests               |
| `npm run test`            | Exécuter les tests Jest                               |
| `npm run format`          | Formater les fichiers TypeScript                      |
| `npm run prisma:generate` | Générer le client Prisma                              |
| `npm run prisma:migrate`  | Appliquer les migrations et en créer en développement |
| `npm run prisma:studio`   | Ouvrir Prisma Studio                                  |

Avant une PR :

```bash
npm run typecheck
npm run lint
npm run test
npm run build
```

## CI GitHub Actions

Les pull requests vers `main` et les pushes sur `main` déclenchent deux vérifications. La première installe les dépendances, contrôle les dépendances de production et exécute le typage, le lint, les tests et le build. La seconde applique les migrations sur PostgreSQL et exécute les tests d’intégration.

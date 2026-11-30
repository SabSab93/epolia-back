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

### Tarifs du parcours étudiant

La migration `20261128170000_student_service_pricing` initialise les repères du
classeur du 24 novembre 2026. Elle laisse les unités sans base en attente.
Les repères importés donnent des bornes indicatives. Quand Epolia fixe un plafond
pilote, le plancher vaut 90 % de ce plafond, arrondi au centime. Le montant et
les sources du relevé de marché restent consultables. Les premiers plafonds
pilotes sont de 40 € au forfait pour l’affiche de fête privée (`hors-cesu-159`)
et de 30 €/h pour le conseil en présentation de CV (`hors-cesu-181`).
Les choix du catalogue hors Cesu et leurs tarifs sont enregistrés par référence
de prestation. Les spécialités historiques conservent leurs identifiants, leurs
tarifs et leur API.

- `GET /api/student-service-selection/me` renvoie les choix autorisés et la révision du brouillon.
  `PUT` enregistre la sélection complète avec `{ "revision": "0", "specialtyIds": ["hors-cesu-192"] }`.
- `GET /api/student-service-prices/me` renvoie les tarifs enregistrés, la base, sa provenance et les bornes par unité.
  `PUT` enregistre les modifications avec `{ "prices": [{ "id": "hors-cesu-192", "pricingType": "HOURLY", "priceCents": 2500 }] }`.
- `PUT /api/admin/service-price-guides/hors-cesu-192/FIXED` crée ou actualise le repère au forfait.
  Envoyer `{ "baseCents": 8000, "area": "Grenoble" }` avec un jeton ADMIN.
  Les champs `details` et `sourceUrl` sont facultatifs. Pour définir uniquement
  un plafond pilote sur un repère existant, envoyer `{ "ceilingCents": 4000 }`.
  La valeur `null` restaure la fourchette indicative du repère. Les tarifs déjà
  enregistrés restent consultables.

Une sélection devenue obsolète renvoie `409 SELECTION_CHANGED`. Relire l’état
du compte avant de renvoyer un choix différent. Après une réponse interrompue,
le `GET` indique les montants confirmés sur le compte. Une unité sans repère
renvoie `409 PRICE_GUIDE_MISSING` et un prix hors bornes `400 PRICE_OUT_OF_RANGE`.
Un lot invalide ne sauvegarde aucune ligne.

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

Le schéma Prisma couvre le MLD final, y compris les domaines dont les routes restent à développer.

### Rayon de déplacement étudiant

Le rayon est une préférence facultative du profil étudiant pour les prestations
sur place. Il est accessible au propriétaire du profil, y compris au stade du brouillon.

- `GET /api/student-profiles/me` renvoie `travelRadiusKm`, avec `null` si le
  rayon n'a jamais été renseigné ou a été retiré.
- `PATCH /api/student-profiles/me` enregistre et renvoie la valeur, par exemple
  avec `{ "travelRadiusKm": 8 }`. Envoyer `null` pour la retirer et omettre le
  champ pour garder la valeur existante.
- La valeur est un nombre entier de kilomètres de 1 à 2 147 483 647 (limite
  technique du stockage). Toute autre valeur renvoie `400 VALIDATION_ERROR`.

La réponse du profil public exclut le rayon. Celui-ci n'est pas utilisé pour
filtrer les missions. Le futur calcul utilisera une zone approximative choisie
par l'étudiant. Les prestations à distance sont hors de ce critère.

## Moyens de connexion

Décision de l'équipe (issue #81) :

- **Disponible** : e-mail et mot de passe (`POST /api/auth/register`, `POST /api/auth/login`). C'est le seul moyen de connexion que l'app et la documentation doivent annoncer pour l'instant.
- **Prévu** : la connexion avec Google, suivie dans l'issue #90. Aucune route Google n'existe encore.

Les éléments Google déjà présents en base sont **conservés** pour #90 :

| Élément                                                          | Rôle aujourd'hui                                                             |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Enum `AuthProvider` (`GOOGLE`) et table `auth_accounts`          | Vides : elles stockeront le lien entre un compte Epolia et son compte Google |
| `GET /api/users/auth-accounts/:provider/:providerAccountId`      | Recherche admin d'un utilisateur par compte Google                           |
| Suppression des `auth_accounts` dans `POST /users/:id/anonymize` | Efface les liens Google lors de l'anonymisation RGPD                         |

`User.providerUserId` **ne concerne pas Google** : il suit le nommage des identifiants du prestataire de paiement (`providerWalletId`, `providerRecipientId`) et sera très probablement l'identifiant Mangopay de l'utilisateur. Ne pas le supprimer.

## Confirmation de l'adresse e-mail

Un code à 6 chiffres est envoyé par e-mail et saisi dans l'application (issue #76, puis passage du lien au code) :

- **Envoi** : [Resend](https://resend.com), avec `RESEND_API_KEY` et `EMAIL_FROM` (adresse d'un domaine vérifié chez Resend). Sans ces variables, aucun e-mail n'est envoyé et l'API le signale (`EMAIL_SERVICE_UNAVAILABLE`). Une réponse positive veut dire que Resend a accepté le message, pas qu'il est arrivé. Le code n'apparaît pas dans l'objet du mail, que les téléphones affichent sur l'écran verrouillé.
- **Code** : tiré au hasard (`crypto.randomInt`), valable 10 minutes. Seule une empreinte HMAC-SHA256 est stockée (`email_verification_codes`), calculée avec une clé dérivée de `JWT_SECRET` et l'identifiant du compte : une fuite de la base ne suffit pas à retrouver les codes en essayant le million de valeurs possibles. La comparaison se fait en temps constant. Un seul code est valable à la fois : le nouveau code n'est activé, et l'ancien expiré, qu'une fois le mail accepté par Resend (pendant l'envoi ou s'il échoue, l'ancien code marche toujours). Un code ne confirme que l'adresse à laquelle il a été envoyé.
- **Essais** : 5 par code. Chaque essai est compté en base **avant** la comparaison, par une mise à jour conditionnelle : même des requêtes simultanées ne peuvent pas tester plus de 5 valeurs. Au 5e échec, l'API répond `410 EMAIL_VERIFICATION_TOO_MANY_ATTEMPTS` et il faut demander un nouveau code. **Après 20 échecs au total sur le compte**, plus aucun code n'est envoyé (`403 EMAIL_VERIFICATION_LOCKED`) : la probabilité de deviner un code reste ainsi bornée (20 sur un million) au lieu d'augmenter chaque jour. Le déblocage d'un compte n'est pas encore prévu (décision produit à prendre). Un code mal formé (pas 6 chiffres) n'est pas compté.
- **Routes** (connecté) : `POST /api/auth/email-verification` envoie un code ; `POST /api/auth/email-verification/verify` avec `{ "code": "123456" }` le vérifie. L'application relit ensuite `GET /api/auth/me` (`emailVerified`).
- **Inscription** : la réponse contient un `accessToken` et `emailVerificationSent`. Le compte est créé même si l'envoi échoue (`false`) ; l'application propose alors le renvoi.
- **Limites d'envoi** : un par minute et cinq par 24 h par compte, comptés en base. Au plus 5 codes × 5 essais par jour, et 20 échecs au total.
- **Anciens liens** : `GET /api/auth/verify-email` affiche une page fixe (410) qui explique que les liens sont remplacés par un code. Elle ne lit pas le jeton et pourra être supprimée plus tard.
- **Avant confirmation** : la connexion et la création du profil restent possibles. Les futures routes de contact, de mission, de paiement et de publication du profil devront exiger `emailVerified` (disponible dans `response.locals.authUser`).
- Adresse confirmée, compte actif (`status`) et étudiant approuvé (`StudentVerification`) restent trois états distincts.

## Vérification étudiante

- Configurer une URL de projet Supabase, une clé serveur et un bucket privé dédié dans les trois variables de `.env.example`. Dans le bucket, autoriser PDF, JPEG et PNG, limiter la taille à 10 Mo et réserver l’accès à l’API.
- L’étudiant envoie le fichier à `POST /api/student-verifications?educationId=<uuid>&validFrom=2026-09-01&validUntil=2027-08-31` avec le `Content-Type` du fichier. Le suivi est disponible dans `GET /api/student-verifications/me`. L’admin peut corriger `validUntil` lors de l’approbation.
- Le fichier est disponible aux admins pendant l’examen. La décision, l’anonymisation du compte ou 30 jours sans décision déclenchent sa suppression dans le bucket. Après échéance ou refus, l’étudiant peut déposer un nouveau fichier. La décision et son motif restent visibles dans l’historique du compte.
- Le renouvellement ouvre un mois calendaire avant la date de fin. Une relance est envoyée à l’adresse confirmée via Resend et l’échéance apparaît dans `GET /api/admin/student-verifications/renewals`.
- Un profil déjà publié reste accessible jusqu’à un mois calendaire après la date de fin, jour limite inclus. Un renouvellement déposé à temps prolonge la visibilité pendant son examen. Après un dépôt tardif, le profil revient en brouillon et doit être republié volontairement. La publication volontaire est suivie dans l’issue #70.
- Une ancienne approbation sans dates reste consultable dans l’historique. Un nouveau justificatif daté est requis pour la visibilité publique.

## Où ajouter du code ?

Dans `src/modules/`, chaque domaine regroupe ses routes Express, ses règles métier et ses chemins OpenAPI. Par exemple, les formations se trouvent dans `students/educations/`. Monter les nouveaux routeurs dans `src/app.ts`. Les validations communes sont dans `src/validation/`.

Les types partagés restent dans le domaine qui les définit, comme `auth/auth-user.ts` pour l’utilisateur connecté. Un type utilisé dans un seul fichier reste près de sa fonction. Pour une requête Prisma, réutiliser les types générés.

Les suites Jest suivent les mêmes domaines dans `tests/`. Les scénarios qui utilisent PostgreSQL et leurs données de départ se trouvent dans `tests/integration/`.

## Imports internes

Utiliser des alias pour les imports locaux, y compris dans les tests :

- `@/...` référence le dossier `src/`.
- `@root/...` référence la racine du dépôt, notamment `@root/prisma/catalog`.

Les alias sont configurés dans TypeScript et Jest. Les scripts TypeScript
chargent `tsconfig-paths/register` ; le build utilise `tsc-alias`.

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

La CI se déclenche sur les pushes vers `main` et sur les Pull Requests vers `main`, ouvertes, mises à jour ou rouvertes. Cela évite de vérifier deux fois un même push sur une branche avec une PR ouverte.

Elle exécute un seul job qui vérifie :

1. `npm ci`
2. `npm run prisma:generate`
3. `npm run typecheck`
4. `npm run lint`
5. `npm run test`
6. `npm run build`

La CI ne déploie pas l'application et ne crée aucune ressource externe.

La protection de `main` doit exiger le check `Install, lint, test and build` avant fusion.

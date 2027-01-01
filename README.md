# Epolia Back

Epolia Back est l’API de l’application Epolia. Elle gère notamment les comptes, les profils et le catalogue des prestations proposées par les étudiants.

Ce dépôt contient le serveur développé avec Node.js, Express et TypeScript. Il utilise Prisma pour accéder à la base de données PostgreSQL.

Le [parcours d’inscription](REGISTRATION.md) précise les étapes de confirmation, la conservation temporaire et la compatibilité des versions web et mobile.

## Prérequis

Avant de commencer, assurez-vous de disposer des éléments suivants.

- [Git](https://git-scm.com/)
- [Node.js](https://nodejs.org/) 22.22.2 ou une version compatible
- npm, inclus avec Node.js
- [Docker Desktop](https://www.docker.com/products/docker-desktop/) avec Docker Compose

## Installation

Clonez le dépôt et accédez au dossier du projet.

```bash
git clone https://github.com/SabSab93/epolia-back.git
cd epolia-back
```

Installez les dépendances.

```bash
npm ci
```

Créez le fichier de configuration locale.

```bash
cp -n .env.example .env
```

Avant de préparer la base de données, vérifiez que `DATABASE_URL` et `DIRECT_URL` pointent vers la base locale sur `127.0.0.1:5433` dans `.env` et dans votre terminal si ces variables y sont définies.

Ouvrez Docker Desktop, démarrez PostgreSQL et initialisez la base locale.

```bash
docker compose up -d --wait postgres
npm run prisma:generate
npx prisma migrate deploy
```

## Lancement de l’API en local

Si PostgreSQL est arrêté, redémarrez-le avec `docker compose up -d --wait postgres`. Lancez ensuite l’API depuis la racine du projet.

```bash
npm run dev
```

Vérifiez que l’API répond sur [http://localhost:3000/api/health](http://localhost:3000/api/health).

## Documentation technique

Pour plus d’informations sur le projet, sa configuration et les conventions de développement, référez-vous à la [documentation technique d’Epolia](https://github.com/SabSab93/epolia-doc).

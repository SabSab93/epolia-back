# Inscription avec confirmation préalable

Ce contrat va avec [Front #270](https://github.com/SabSab93/epolia-front/issues/270) et [Back #285](https://github.com/SabSab93/epolia-back/issues/285). Les chemins complets et les réponses sont décrits dans OpenAPI.

## Parcours et données

1. Après le choix du rôle, le client envoie uniquement l’adresse à `POST /api/auth/registration/request`. L’API traite les demandes de la même façon sans consulter les comptes. Une réponse 202 vide permet de saisir le dernier code reçu. Une nouvelle demande dans la minute peut réutiliser le code actif sans envoyer un deuxième e-mail. La réponse ne garantit pas la livraison. Seul l’envoi demandé est prévu, sans relance ni usage commercial.
2. Sur le même appareil ou un autre, saisir l’adresse et le code dans l’écran de vérification. La correction recommence pour l’adresse corrigée. Une demande pour une autre adresse ne donne aucun droit sur la première. Le code à six chiffres reste valable dix minutes, comme pour la confirmation historique. Le renvoi remplace le code après acceptation de l’e-mail. Ne jamais journaliser les corps de ces échanges.
3. `POST /api/auth/registration/verify` reçoit `email` et `code`. Seule la confirmation permet de consulter l’existence du compte. Pour `LOGIN`, proposer la connexion et la récupération habituelles. L’API conserve les données, le mot de passe, les rôles et le statut des comptes existants. Un compte historique non confirmé doit encore suivre la vérification authentifiée. Aucune session n’est ouverte à cette étape.
4. Pour `REGISTER`, le client garde `registrationToken` uniquement en mémoire. La preuve vaut trente minutes, le temps de renseigner le formulaire et de lire les conditions. La dernière confirmation réussie remplace la précédente. En cas de fermeture du formulaire après confirmation, demander un nouveau code. Avant confirmation, la reprise avec le dernier code valide reste possible.
5. Le formulaire transmet la preuve et l’adresse confirmée à `POST /api/auth/register` avec le rôle, l’identité, la date de naissance, le mot de passe et l’acceptation des conditions à jour. La transaction consomme la preuve, crée le compte confirmé, le rôle, le profil et le consentement, puis prépare la session. En cas d’échec de la transaction, aucune création partielle ne subsiste. Le client retrouve sa destination à partir de son propre contexte de navigation.

La table temporaire ne contient ni adresse en clair, ni identité, ni mot de passe. Elle associe des empreintes aux dates et aux compteurs utiles. La fenêtre glissante de 24 h limite les envois répétés, y compris si le prestataire est indisponible. Les refus pendant le délai d’attente et les erreurs de saisie ne rallongent pas cette fenêtre. L’API vérifie la validité à chaque usage, indépendamment du nettoyage. Au démarrage, puis toutes les minutes, elle efface les empreintes des codes et preuves expirés et supprime les lignes arrivées à 24 h de la dernière demande d’envoi admise. Une interruption reporte la suppression au prochain passage. Pour surveiller la purge, vérifier que ce nombre revient à zéro après un passage réussi.

```sql
SELECT count(*) FROM public.registration_challenges WHERE purge_at <= now();
```

## Préparer la bascule web et mobile

- Vérifier sur une base isolée la migration additive, les accès du rôle API, le démarrage, la configuration d’envoi et la concordance de la version des conditions. Les conditions de démonstration sont réservées aux essais.
- Préparer les versions web et Capacitor ensemble. L’ancien formulaire est refusé avec `REGISTRATION_VERIFICATION_REQUIRED` si les autres champs sont valides. Une ancienne API ne propose pas les deux premières routes. Prévoir la mise à jour des applications et le renouvellement des pages web déjà ouvertes. Ne pas diriger de nouvelles inscriptions vers un mélange de versions.
- Coordonner la bascule des clients et de l’API avant de rouvrir les inscriptions. Tester les deux rôles et la connexion des anciens comptes. Les sessions existantes et la confirmation authentifiée restent compatibles.
- En cas de retour arrière, suspendre les nouvelles inscriptions. Éviter de remettre en service la création avant vérification. Conserver la migration et la purge dans la version de repli, car le contrôle de démarrage vérifie aussi l’historique Prisma. Les comptes déjà créés restent utilisables. Une éventuelle suppression de la table temporaire requiert une migration compensatoire revue séparément après expiration des demandes. Ne pas effacer l’historique Prisma.

## Recette isolée

Les suites `registration.integration.spec.ts` et `accounts.integration.spec.ts` utilisent le PostgreSQL de test et un envoi simulé. Elles couvrent notamment les courses, la reprise historique, l’expiration, la purge et l’annulation de la transaction en cas d’échec du consentement. Les essais de migration utilisent le service temporaire du dépôt. Aucun test ne doit viser une base partagée.

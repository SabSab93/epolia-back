# Changer de formation en V1

[Décisions Back #199](https://github.com/SabSab93/epolia-back/issues/199) pour le [serveur Back #200](https://github.com/SabSab93/epolia-back/issues/200) et le [parcours étudiant Front #179](https://github.com/SabSab93/epolia-front/issues/179). Cette note décrit le comportement attendu. Les deux tickets de développement suivent sa mise en œuvre.

Un étudiant a **une seule formation active**. La validation porte sur la formation présentée avec le justificatif. Elle ne s’étend jamais à un autre cursus. Le taux de complétude du profil ne décide ni de la protection des études, ni de leur validation.

## Corriger une erreur

- **Avant l’envoi**, l’étudiant peut corriger sa formation tant qu’elle n’a jamais été validée.
- **Pendant l’examen**, il peut consulter le dossier et suivre son état. S’il repère une erreur, il attend la décision. Il ne peut pas modifier la formation, la supprimer ou remplacer le document.
- **Après un refus**, il peut lire le motif, corriger la demande et envoyer un nouveau justificatif. Le refus d’un renouvellement ne déverrouille pas une formation déjà acceptée.
- **Dès l’acceptation**, la formation devient consultable en lecture seule. Même s’il manque encore les tarifs, l’étudiant ne peut plus la modifier ni la supprimer. Toute correction de cette formation passe par une nouvelle demande. L’expiration du justificatif ne rend pas la formation modifiable.

L’étudiant garde la main sur ses informations personnelles, sa présentation, sa photo, ses compétences, ses tarifs et ses disponibilités selon les règles de chaque rubrique.

## Passer de photographie à informatique

L’étudiant a déjà une mission de photographie en cours. Son engagement et son historique sont préservés à chaque étape.

1. **Préparation privée.** Il renseigne le nouveau cursus et son justificatif dans une demande de remplacement. Le cursus en préparation n’ouvre aucun droit. Avant l’envoi, l’application indique les prestations et tarifs concernés et avertit de la suspension du profil. La préparation, l’abandon ou un échec d’envoi laissent le profil et les prestations inchangés.
2. **Envoi réussi.** Dès que le serveur accepte le dossier pour examen, il masque le profil, y compris dans la recherche et par lien direct. Il bloque la republication, les nouveaux contacts et les nouvelles missions. L’ancien justificatif ne permet pas de contourner cette suspension.
3. **Refus.** Le profil reste masqué. L’étudiant peut corriger sa demande et renvoyer un justificatif. L’ancienne formation reste intacte. Aucune validation ne passe au nouveau cursus.
4. **Acceptation.** La nouvelle formation remplace l’ancienne, conservée dans l’historique. Seules les prestations compatibles restent sélectionnées avec leurs tarifs. Celles qui ne sont plus autorisées restent privées, sans être supprimées. Aucune prestation n’est ajoutée automatiquement.
5. **Republication volontaire.** L’étudiant vérifie ses prestations et ses tarifs. Il peut republier une fois la nouvelle formation et le justificatif acceptés et en vigueur, si toutes les conditions habituelles sont remplies. Une acceptation anticipée ne donne aucune visibilité avant la date de début. Aucune décision ne publie automatiquement le profil.

Un changement est possible à tout moment. Par exemple, en janvier, un nouveau justificatif peut se terminer le même 31 août que le précédent. Sa validité est appréciée pour le nouveau cursus, sans exigence de prolongation de l’ancien.

## Renouveler le justificatif du même cursus

Le renouvellement conserve la formation. Les délais actuels s’appliquent uniquement à ce renouvellement. Le dépôt ouvre un mois avant l’échéance et le nouveau justificatif doit prolonger la validité. Pour une fin au 31 août, la période de grâce va jusqu’au 30 septembre inclus. Sans renouvellement, le profil n’est plus visible le 1er octobre. Un renouvellement reçu à temps conserve la couverture pendant l’examen dans les limites existantes. Une demande pour un autre cursus ne la prolonge jamais.

## Contrôles à vérifier

- **Serveur.** Vérifier ensemble le dossier, la formation concernée et les droits de modification au moment de chaque écriture. Si deux appareils tentent une modification et une décision en même temps, aucune validation ne doit être transférée. Appliquer les mêmes contrôles à la publication, à la fiche publique et à la liste. Conserver les règles de suppression du fichier et de la trace de décision.
- **Interface.** Afficher la formation concernée et les actions autorisées par le serveur, y compris depuis le récapitulatif et les liens directs. Si une décision arrive entre l’ouverture et l’enregistrement, relire l’état sans écraser la décision. Distinguer une correction, un remplacement et un renouvellement.
- **Historique.** Ne pas additionner les droits de plusieurs cursus. Pour les anciens dossiers, ne supprimer aucune formation et ne transférer aucune validation en cas de rattachement ambigu.
- **Missions.** La règle de continuité s’appliquera au [service de missions Back #39](https://github.com/SabSab93/epolia-back/issues/39). Le contrôle des études ne crée ni n’annule de mission.

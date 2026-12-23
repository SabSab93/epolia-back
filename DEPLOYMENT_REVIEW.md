# Revue des déploiements DEV

Utiliser cette grille pour le [relevé initial Back #218](https://github.com/SabSab93/epolia-back/issues/218), puis avant tout changement du mode de livraison. Les choix d’environnement relèvent de [Back #65](https://github.com/SabSab93/epolia-back/issues/65) et les déclenchements de [Back #66](https://github.com/SabSab93/epolia-back/issues/66).

Faire une copie dans un espace privé pour chaque revue. Conserver cette grille vierge dans Git. Dans la copie, dater les observations et distinguer ce qui est constaté, documenté antérieurement ou encore inconnu. Ne jamais noter de valeur de secret.

## Relever les faits

Remplir une ligne par composant concerné. Pour chaque événement, distinguer les contrôles du code et la publication effective. Indiquer « inconnu » si l’accès manque.

| Composant | Cible vérifiée | Push de branche | Fusion sur main | Tag | Preuve datée |
| --- | --- | --- | --- | --- | --- |
| Application | | | | | |
| API | | | | | |
| Administration | | | | | |
| Base de données | | | | | |

Pour chaque cible, relever les noms des paramètres nécessaires, les droits à confirmer et la version réellement servie. Une révision sur GitHub ou une compilation réussie ne suffit pas à établir la version en ligne.

## Vérifier la faisabilité

- [ ] Distinguer les limites publiques du forfait de la capacité encore disponible dans le compte.
- [ ] Additionner les consommations qui partagent un quota. Vérifier séparément les interfaces, les serveurs, la base, le stockage, les tests et les images.
- [ ] Prévoir un essai local si une dépense ou une carte bancaire est nécessaire.
- [ ] Identifier les déclencheurs concurrents, le réglage de départ et une procédure de repli testable pour chaque composant.
- [ ] Décrire comment vérifier qu’une seule publication a lieu et que les autres composants restent inchangés.

## Présenter la décision

Récapituler dans le relevé privé le changement proposé, son impact, les vérifications manquantes et la marche à suivre pour revenir à l’état précédent. Faire valider la proposition avant de modifier une configuration. À ce stade, le DEV reste disponible et la PROD reste inactive.

Lors d’une future répétition autorisée, vérifier d’abord la voie de repli sur une cible de test isolée. Si un contrôle échoue, interrompre la livraison et vérifier la compatibilité de la version précédente avant de la rétablir. Traiter toute restauration des données séparément.

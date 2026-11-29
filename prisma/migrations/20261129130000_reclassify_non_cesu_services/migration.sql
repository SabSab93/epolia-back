BEGIN;

UPDATE non_cesu_service_candidates AS service
SET family = groups.family, family_key = groups.family_key
FROM (VALUES
    (ARRAY[101, 102, 103, 104], 'Décoration intérieure', 'decoration-interieure'),
    (ARRAY[105, 106, 107, 108, 109], 'Style vestimentaire', 'style-vestimentaire'),
    (ARRAY[110], 'Beauté et maquillage', 'beaute-maquillage'),
    (ARRAY[161, 162, 163, 164, 165, 166, 167, 168], 'Sites web et publication en ligne', 'Web et projets numériques personnels'),
    (ARRAY[169, 170], 'Classement et inventaires numériques', 'classement-numerique'),
    (ARRAY[179], 'Écriture, lecture et langues', 'Écriture, lecture et langues'),
    (ARRAY[191, 192], 'Photographie et souvenirs', 'Photographie et souvenirs'),
    (ARRAY[193, 194, 195, 198, 204, 205], 'Vidéo et audio', 'Vidéo et audio'),
    (ARRAY[196, 201, 206], 'Graphisme et édition personnelle', 'Graphisme et édition personnelle'),
    (ARRAY[197, 199, 200], 'Création numérique et 3D', 'creation-numerique-3d'),
    (ARRAY[202], 'Couture et personnalisation textile', 'Couture et personnalisation textile')
) AS groups(refs, family, family_key)
WHERE service.reference = ANY(groups.refs);

COMMIT;

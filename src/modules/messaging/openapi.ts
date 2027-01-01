const tags = ['Conversations'];
const security = [{ bearerAuth: [] }];
const errors = {
  400: {
    description:
      'Si la page suivante ne charge pas, actualisez la messagerie. Sinon, sélectionnez à nouveau votre espace, la fiche ou la conversation.',
  },
  401: { description: 'Connectez-vous pour accéder à vos conversations.' },
  403: {
    description: [
      '- ACCOUNT_NOT_ACTIVE · Ce compte est indisponible. Contactez l’équipe Epolia pour vérifier votre accès.',
      '- EMAIL_NOT_VERIFIED · Confirmez votre adresse e-mail pour continuer.',
      '- FORBIDDEN · Sélectionnez un espace disponible sur votre compte.',
      '- BIRTH_DATE_REQUIRED · Renseignez votre date de naissance.',
      '- ADULT_REQUIRED · La messagerie est réservée aux personnes majeures.',
    ].join('\n'),
  },
};
const roles = ['CUSTOMER', 'STUDENT'];
const role = {
  name: 'role',
  in: 'query',
  required: true,
  description:
    'Espace du compte connecté. CUSTOMER pour le particulier, STUDENT pour l’étudiant.',
  schema: { type: 'string', enum: roles },
};
const uuid = { type: 'string', format: 'uuid' };
const conversation = { $ref: '#/components/schemas/Conversation' };
const detail = {
  description: 'Conversation vue par le participant connecté',
  content: { 'application/json': { schema: conversation } },
};

export const conversationSchemas = {
  Conversation: {
    type: 'object',
    required: ['id', 'createdAt', 'updatedAt', 'status', 'counterpart'],
    properties: {
      id: uuid,
      createdAt: { type: 'string', format: 'date-time' },
      updatedAt: { type: 'string', format: 'date-time' },
      status: {
        type: 'string',
        enum: [
          'OPEN',
          'ACCOUNT_SUSPENDED',
          'EXCHANGES_SUSPENDED',
          'UNAVAILABLE',
        ],
        description:
          'OPEN indique un fil sans suspension connue. Le premier envoi nécessite un nouveau contrôle de visibilité. Les autres états indiquent respectivement un compte suspendu, des échanges suspendus sur la fiche ou un compte indisponible. Le motif reste privé.',
      },
      counterpart: {
        type: 'object',
        required: ['role', 'firstName'],
        properties: {
          role: { type: 'string', enum: roles },
          firstName: {
            type: 'string',
            nullable: true,
            description:
              'À défaut de prénom, utiliser le rôle ou le libellé de suspension.',
          },
        },
      },
    },
  },
};

export const conversationPaths = {
  '/api/conversations': {
    post: {
      tags,
      security,
      summary: 'Ouvrir ou retrouver un fil en tant que particulier',
      description:
        'Seule une fiche visible permet de créer un fil. Dès sa création, l’étudiant peut voir le fil et le prénom disponible du particulier, même sans message. Attendre une action explicite du particulier avant cet appel. Ne jamais le lancer au chargement de la fiche. Retrouver un fil ne modifie pas sa date d’activité.',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              additionalProperties: false,
              required: ['studentId'],
              properties: { studentId: uuid },
            },
          },
        },
      },
      responses: {
        200: detail,
        ...errors,
        404: {
          description:
            'Cette fiche est indisponible. Revenez à l’annuaire pour choisir un autre étudiant.',
        },
      },
    },
    get: {
      tags,
      security,
      summary: 'Lister les conversations d’un espace par activité décroissante',
      parameters: [
        role,
        {
          name: 'limit',
          in: 'query',
          schema: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
        },
        {
          name: 'cursor',
          in: 'query',
          description: 'Reprendre nextCursor dans le même espace.',
          schema: { type: 'string' },
        },
      ],
      responses: {
        200: {
          description:
            'Page de conversations. nextCursor vaut null sur la dernière page.',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['items', 'nextCursor'],
                properties: {
                  items: { type: 'array', items: conversation },
                  nextCursor: { type: 'string', nullable: true },
                },
              },
            },
          },
        },
        ...errors,
      },
    },
  },
  '/api/conversations/{id}': {
    get: {
      tags,
      security,
      summary: 'Consulter une conversation de son espace',
      parameters: [
        role,
        { name: 'id', in: 'path', required: true, schema: uuid },
      ],
      responses: {
        200: detail,
        ...errors,
        404: {
          description:
            'Cette conversation est indisponible. Revenez à votre messagerie.',
        },
      },
    },
  },
};

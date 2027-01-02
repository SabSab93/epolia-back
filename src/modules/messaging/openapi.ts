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
const retryDelay = { type: 'integer', minimum: 1 };
const rateLimited = {
  headers: {
    'Retry-After': {
      description: 'Délai avant un nouvel essai, en secondes.',
      schema: retryDelay,
    },
  },
  content: {
    'application/json': {
      schema: {
        type: 'object',
        required: ['status', 'code', 'message'],
        properties: {
          status: { type: 'integer', enum: [429] },
          code: { type: 'string', enum: ['RATE_LIMITED'] },
          message: { type: 'string' },
          retryAfterSeconds: retryDelay,
        },
      },
    },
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
const inboxConversation = { $ref: '#/components/schemas/InboxConversation' };
const detail = {
  description: 'Conversation vue par le participant connecté',
  content: { 'application/json': { schema: conversation } },
};

const dateTime = { type: 'string', format: 'date-time' };
export const conversationSchemas = {
  Message: {
    type: 'object',
    required: [
      'id',
      'mine',
      'createdAt',
      'content',
      'deletedAt',
      'withdrawUntil',
    ],
    properties: {
      id: uuid,
      mine: {
        type: 'boolean',
        description: 'Le message appartient au compte connecté.',
      },
      createdAt: dateTime,
      content: {
        type: 'string',
        nullable: true,
        description: 'Afficher en texte brut. Valeur nulle après retrait.',
      },
      deletedAt: { ...dateTime, nullable: true },
      withdrawUntil: {
        ...dateTime,
        nullable: true,
        description:
          'Échéance exclusive du retrait, visible uniquement par l’auteur avant retrait. Masquer l’action dès cette échéance.',
      },
    },
  },
  InboxConversation: {
    allOf: [
      conversation,
      {
        type: 'object',
        properties: {
          preview: {
            description:
              'Dernier message par date puis identifiant décroissants. Aucun aperçu si le fil est vide, si le prénom est masqué ou si les échanges sont indisponibles. Consulter la liste ne marque aucun message comme lu.',
            oneOf: [
              {
                type: 'object',
                additionalProperties: false,
                required: ['withdrawn'],
                properties: {
                  withdrawn: {
                    type: 'boolean',
                    enum: [true],
                    description: 'Afficher « Message retiré ».',
                  },
                },
              },
              {
                type: 'object',
                additionalProperties: false,
                required: ['withdrawn', 'mine', 'text'],
                properties: {
                  withdrawn: { type: 'boolean', enum: [false] },
                  mine: {
                    type: 'boolean',
                    description:
                      'Envoi du compte connecté. Ne confirme ni la distribution ni la lecture.',
                  },
                  text: {
                    type: 'string',
                    minLength: 1,
                    maxLength: 121,
                    description:
                      'Texte brut limité à 120 caractères, suivi de … en cas de coupure.',
                  },
                },
              },
            ],
          },
        },
      },
    ],
  },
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

const message = { $ref: '#/components/schemas/Message' };
const threadParams = [
  role,
  { name: 'id', in: 'path', required: true, schema: uuid },
];
const itemParams = [
  ...threadParams,
  { name: 'messageId', in: 'path', required: true, schema: uuid },
];
const messageDetail = {
  description:
    'Message vu par le participant connecté. Si deletedAt est renseigné, afficher « Message retiré ».',
  content: { 'application/json': { schema: message } },
};
const messageErrors = {
  ...errors,
  400: {
    description:
      'Vérifiez votre espace et actualisez le fil. Conservez votre brouillon si l’envoi échoue.',
  },
  404: {
    description:
      'Message ou conversation indisponible. Revenez à votre messagerie.',
  },
};
export const conversationPaths = {
  '/api/conversations/{id}/messages': {
    post: {
      tags,
      security,
      summary: 'Envoyer un message texte',
      description:
        'Seul le particulier peut écrire le premier message si la fiche reste visible. Si tous les messages sont retirés, cette règle s’applique à nouveau. Une suspension bloque l’envoi.',
      parameters: [
        ...threadParams,
        {
          name: 'Idempotency-Key',
          in: 'header',
          required: true,
          schema: uuid,
          description:
            'Créer un UUID v4 pour chaque nouvel envoi. En cas de coupure, renvoyer le même texte avec la même clé. Elle devient l’identifiant du message. Après retrait, la même clé renvoie le message retiré, même si le texte a changé. Garder le nouveau brouillon et créer une nouvelle clé pour tout nouvel envoi.',
        },
      ],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              additionalProperties: false,
              required: ['content'],
              properties: {
                content: {
                  type: 'string',
                  minLength: 1,
                  maxLength: 2000,
                  description:
                    'Texte brut contenant au moins un caractère visible. Les blancs en début et fin sont retirés. La limite compte les points de code Unicode avant cette opération, espaces compris.',
                },
              },
            },
          },
        },
      },
      responses: {
        200: messageDetail,
        ...messageErrors,
        429: {
          ...rateLimited,
          description:
            'Gardez le brouillon dans le fil du compte connecté. Réessayez le même texte avec la même clé après le délai indiqué. Si aucun délai n’est disponible, proposez de réessayer plus tard. Un compte peut envoyer 30 messages sur les 60 dernières secondes, tous espaces confondus. Un retrait ne libère aucune place. Renvoyer le même message avec sa clé ne compte pas deux fois.',
        },
        400: {
          description:
            'INVALID_MESSAGE · Saisissez un texte. MESSAGE_TOO_LONG · Limitez le message à 2 000 caractères. INVALID_MESSAGE_KEY · Gardez votre brouillon et réessayez. Vérifiez aussi l’espace et le fil sélectionnés.',
        },
        403: {
          description:
            errors[403].description +
            '\n- FIRST_MESSAGE_REQUIRED · Attendez le premier message du particulier.\n- MESSAGING_UNAVAILABLE · Envoi indisponible. Revenez à votre messagerie.',
        },
        404: {
          description:
            'Conversation indisponible. Si la fiche est inaccessible au premier contact, revenez à l’annuaire.',
        },
        409: {
          description:
            'MESSAGE_RETRY · Actualisez puis réessayez le même envoi. MESSAGE_CONFLICT · Vérifiez le fil avant de créer un nouvel envoi.',
        },
      },
    },
    get: {
      tags,
      security,
      summary: 'Lire les messages les plus récents, puis remonter dans le fil',
      parameters: [
        ...threadParams,
        {
          name: 'limit',
          in: 'query',
          schema: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
        },
        {
          name: 'cursor',
          in: 'query',
          schema: uuid,
          description:
            'Reprendre nextCursor dans ce fil pour charger la page précédente.',
        },
      ],
      responses: {
        200: {
          description:
            'Sans curseur, la réponse inclut la conversation et son aperçu éventuel calculé sur les mêmes messages. Le fil reste accessible avant le premier envoi. Avec un curseur, la réponse contient uniquement la page précédente et son curseur. Chaque page va du plus ancien au plus récent. Insérer la page avant les messages déjà affichés. nextCursor vaut null au début du fil. Une page de messages retirés ne suffit pas pour conclure que tout le fil est retiré.',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['items', 'nextCursor'],
                properties: {
                  conversation: inboxConversation,
                  items: { type: 'array', items: message },
                  nextCursor: { ...uuid, nullable: true },
                },
              },
            },
          },
        },
        ...messageErrors,
      },
    },
  },
  '/api/conversations/{id}/messages/{messageId}': {
    get: {
      tags,
      security,
      summary: 'Consulter un message du fil',
      parameters: itemParams,
      responses: { 200: messageDetail, ...messageErrors },
    },
    delete: {
      tags,
      security,
      summary: 'Retirer son message pour les deux participants',
      parameters: itemParams,
      description:
        'Pendant les 15 minutes suivant l’envoi, l’auteur peut masquer le texte pour les deux participants. Le texte reste en base. Un nouveau retrait du même message est sans effet.',
      responses: {
        204: { description: 'Message retiré.' },
        ...messageErrors,
        409: {
          description:
            'WITHDRAWAL_EXPIRED · Le délai de retrait est écoulé. MESSAGE_RETRY · Actualisez le fil et réessayez le retrait.',
        },
      },
    },
  },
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
        409: {
          description:
            'CONVERSATION_RETRY · Réessayez d’ouvrir la conversation.',
        },
        429: {
          ...rateLimited,
          description:
            'Un particulier peut ouvrir 10 nouveaux fils sur les 60 dernières minutes. Rouvrir un fil existant ne compte pas. Réessayez après le délai indiqué. Si aucun délai n’est disponible, proposez de réessayer plus tard.',
        },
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
            'Seuls les fils avec au moins un message, même retiré, figurent dans la liste. Le filtre précède la pagination. nextCursor vaut null sur la dernière page.',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['items', 'nextCursor'],
                properties: {
                  items: {
                    type: 'array',
                    items: inboxConversation,
                  },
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

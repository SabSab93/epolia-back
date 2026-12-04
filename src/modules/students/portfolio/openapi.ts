import {
  maxLength,
  maxPortfolioItemsPerStudent,
  maxStepsPerPortfolioItem,
} from '@/validation/input-limits';

const tags = ['StudentPortfolio'];
const security = [{ bearerAuth: [] }];
const savedItem = {
  description: 'Saved portfolio item',
  content: {
    'application/json': {
      schema: { $ref: '#/components/schemas/StudentPortfolioItem' },
    },
  },
};
const authenticationErrors = {
  401: { description: 'Authentication required' },
  403: { description: 'Student role required' },
};
const specialtyRule =
  'specialtyId must be one of the specialties the student offers (SPECIALTY_NOT_OFFERED otherwise).';

const specialtyProperty = {
  type: 'object',
  required: ['id', 'label'],
  properties: {
    id: { type: 'string', format: 'uuid' },
    label: { type: 'string' },
  },
};
const stepsProperty = {
  type: 'array',
  description: 'Ordered by position, from 1.',
  items: {
    type: 'object',
    required: ['position', 'title', 'content'],
    properties: {
      position: { type: 'integer', minimum: 1 },
      title: { type: 'string' },
      content: { type: 'string' },
    },
  },
};

export const studentPortfolioSchemas = {
  StudentPortfolioItemInput: {
    type: 'object',
    properties: {
      specialtyId: {
        type: 'string',
        format: 'uuid',
        description: specialtyRule,
      },
      title: {
        type: 'string',
        maxLength: maxLength.portfolioTitle,
        example: 'Réparation et optimisation d’un iMac 27 pouces',
      },
      description: {
        type: 'string',
        nullable: true,
        maxLength: maxLength.portfolioDescription,
        description: 'Null or blank clears it.',
      },
      isVisible: {
        type: 'boolean',
        description: 'False hides the item from the public profile.',
      },
    },
  },
  StudentPortfolioStepInput: {
    type: 'object',
    required: ['title', 'content'],
    properties: {
      title: {
        type: 'string',
        maxLength: maxLength.portfolioStepTitle,
        example: 'Trouver la panne',
      },
      content: {
        type: 'string',
        maxLength: maxLength.portfolioStepContent,
        description: 'Each line is shown as a bullet point.',
        example:
          'Test du disque dur : il était en train de lâcher.\nRemplacement par un SSD.',
      },
    },
  },
  PublicStudentPortfolioItem: {
    type: 'object',
    description:
      'Same as StudentPortfolioItem, without isVisible and updatedAt.',
    required: ['id', 'title', 'description', 'specialty', 'steps', 'createdAt'],
    properties: {
      id: { type: 'string', format: 'uuid' },
      title: { type: 'string' },
      description: { type: 'string', nullable: true },
      specialty: specialtyProperty,
      steps: stepsProperty,
      createdAt: { type: 'string', format: 'date-time' },
    },
  },
  StudentPortfolioItem: {
    type: 'object',
    required: [
      'id',
      'title',
      'description',
      'isVisible',
      'specialty',
      'steps',
      'createdAt',
      'updatedAt',
    ],
    properties: {
      id: { type: 'string', format: 'uuid' },
      title: { type: 'string' },
      description: { type: 'string', nullable: true },
      isVisible: { type: 'boolean' },
      specialty: specialtyProperty,
      steps: stepsProperty,
      createdAt: { type: 'string', format: 'date-time' },
      updatedAt: { type: 'string', format: 'date-time' },
    },
  },
};

export const studentPortfolioPaths = {
  '/api/users/{userId}/student-portfolio-items': {
    get: {
      summary: 'List the visible portfolio items of a public student profile',
      description:
        'No authentication. Answers 404 unless the student profile is public (see GET /api/users/{userId}/student-profile). Hidden items are never listed. Newest first.',
      tags,
      parameters: [{ $ref: '#/components/parameters/UserId' }],
      responses: {
        200: {
          description: 'Visible portfolio items',
          content: {
            'application/json': {
              schema: {
                type: 'array',
                items: {
                  $ref: '#/components/schemas/PublicStudentPortfolioItem',
                },
              },
            },
          },
        },
        400: { description: 'Invalid userId' },
        404: { description: 'Student profile not public' },
      },
    },
  },
  '/api/student-portfolio-items/me': {
    get: {
      summary: 'List owned portfolio items, hidden ones included',
      description: 'Newest first. Works while the profile is a draft.',
      tags,
      security,
      responses: {
        200: {
          description: 'Owned portfolio items',
          content: {
            'application/json': {
              schema: {
                type: 'array',
                items: { $ref: '#/components/schemas/StudentPortfolioItem' },
              },
            },
          },
        },
        ...authenticationErrors,
        404: { description: 'Student profile not found' },
      },
    },
    post: {
      summary: 'Add an owned portfolio item',
      description: `${specialtyRule} At most ${maxPortfolioItemsPerStudent} items per student. Visible by default.`,
      tags,
      security,
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              allOf: [
                { $ref: '#/components/schemas/StudentPortfolioItemInput' },
                { type: 'object', required: ['specialtyId', 'title'] },
              ],
            },
          },
        },
      },
      responses: {
        201: savedItem,
        400: {
          description:
            'Invalid specialty or text, or SPECIALTY_NOT_OFFERED: specialty not offered',
        },
        ...authenticationErrors,
        404: { description: 'Student profile not found' },
        409: { description: 'PORTFOLIO_LIMIT_REACHED: too many items' },
      },
    },
  },
  '/api/student-portfolio-items/{portfolioItemId}': {
    parameters: [
      {
        name: 'portfolioItemId',
        in: 'path',
        required: true,
        schema: { type: 'string', format: 'uuid' },
      },
    ],
    patch: {
      summary: 'Change, hide or show an owned portfolio item',
      description: 'Send at least one field. isVisible hides or shows it.',
      tags,
      security,
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/StudentPortfolioItemInput' },
          },
        },
      },
      responses: {
        200: savedItem,
        400: {
          description:
            'Invalid field or identifier, empty body, or SPECIALTY_NOT_OFFERED',
        },
        ...authenticationErrors,
        404: { description: 'Owned portfolio item not found' },
      },
    },
    delete: {
      summary: 'Remove an owned portfolio item',
      tags,
      security,
      responses: {
        204: { description: 'Item removed' },
        400: { description: 'Invalid identifier' },
        ...authenticationErrors,
        404: { description: 'Owned portfolio item not found' },
      },
    },
  },
  '/api/student-portfolio-items/{portfolioItemId}/steps': {
    parameters: [
      {
        name: 'portfolioItemId',
        in: 'path',
        required: true,
        schema: { type: 'string', format: 'uuid' },
      },
    ],
    put: {
      summary: 'Replace the steps of an owned portfolio item',
      description: `Sends the whole list: its order gives the positions. An empty list removes the steps. At most ${maxStepsPerPortfolioItem} steps.`,
      tags,
      security,
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['steps'],
              properties: {
                steps: {
                  type: 'array',
                  maxItems: maxStepsPerPortfolioItem,
                  items: {
                    $ref: '#/components/schemas/StudentPortfolioStepInput',
                  },
                },
              },
            },
          },
        },
      },
      responses: {
        200: savedItem,
        400: { description: 'Invalid steps or identifier' },
        ...authenticationErrors,
        404: { description: 'Owned portfolio item not found' },
      },
    },
  },
};

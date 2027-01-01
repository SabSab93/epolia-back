import { authPaths } from '@/modules/auth/openapi';
import {
  conversationPaths,
  conversationSchemas,
} from '@/modules/messaging/openapi';
import { profilesPaths } from '@/modules/profiles/openapi';
import { catalogPaths } from '@/modules/catalog/openapi';
import { studentsPaths } from '@/modules/students/openapi';
import {
  studentAvailabilityPaths,
  studentAvailabilitySchemas,
} from '@/modules/students/availabilities/openapi';
import {
  studentPortfolioPaths,
  studentPortfolioSchemas,
} from '@/modules/students/portfolio/openapi';
import {
  studentVerificationPaths,
  studentVerificationSchemas,
} from '@/modules/students/verifications/openapi';
import { adminUsersPaths } from '@/modules/admin-users/openapi';

export const swaggerDocument = {
  openapi: '3.0.0',
  info: {
    title: 'Epolia API',
    version: '1.0.0',
  },
  paths: {
    '/api/health': {
      get: {
        summary: 'Check API health',
        tags: ['Health'],
        responses: {
          200: { description: 'API is running' },
        },
      },
    },
    ...authPaths,
    ...conversationPaths,
    ...profilesPaths,
    ...catalogPaths,
    ...studentsPaths,
    ...studentAvailabilityPaths,
    ...studentPortfolioPaths,
    ...studentVerificationPaths,
    ...adminUsersPaths,
  },
  components: {
    parameters: {
      UserId: {
        name: 'userId',
        in: 'path',
        required: true,
        schema: { type: 'string', format: 'uuid' },
      },
      DomainId: {
        name: 'domainId',
        in: 'path',
        required: true,
        schema: { type: 'string', format: 'uuid' },
      },
      SpecialtyId: {
        name: 'specialtyId',
        in: 'path',
        required: true,
        schema: { type: 'string', format: 'uuid' },
      },
      EducationId: {
        name: 'educationId',
        in: 'path',
        required: true,
        schema: { type: 'string', format: 'uuid' },
      },
    },
    schemas: {
      ...conversationSchemas,
      ...studentAvailabilitySchemas,
      ...studentPortfolioSchemas,
      ...studentVerificationSchemas,
      EducationCampus: {
        type: 'object',
        required: ['id', 'label', 'city', 'address'],
        properties: {
          id: { type: 'string' },
          label: { type: 'string' },
          city: { type: 'string' },
          address: {
            type: 'string',
            nullable: true,
            description: 'Campus street address from the education directory',
          },
        },
      },
      EducationOffer: {
        type: 'object',
        required: [
          'id',
          'campusId',
          'campusLabel',
          'label',
          'detail',
          'level',
          'studyFieldId',
        ],
        properties: {
          id: { type: 'string' },
          campusId: { type: 'string' },
          campusLabel: { type: 'string' },
          detail: {
            type: 'string',
            nullable: true,
            description:
              'Duration and attendance mode where known; includes the source reference for otherwise identical options',
          },
          label: { type: 'string' },
          level: { type: 'string', nullable: true },
          studyFieldId: { type: 'string', format: 'uuid', nullable: true },
        },
      },
      EducationServicePreview: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'label', 'description'],
        properties: {
          id: { type: 'string' },
          label: { type: 'string' },
          description: { type: 'string' },
        },
      },
      EducationServiceCandidate: {
        additionalProperties: false,
        type: 'object',
        required: [
          'id',
          'reference',
          'label',
          'description',
          'family',
          'domainId',
          'studyDomain',
          'otherStudyDomain',
          'trainingExamples',
        ],
        properties: {
          id: { type: 'string' },
          reference: { type: 'integer' },
          family: { type: 'string' },
          domainId: { type: 'string', description: 'Stable catalog group ID' },
          studyDomain: { type: 'string' },
          otherStudyDomain: { type: 'string', nullable: true },
          trainingExamples: { type: 'string' },
          label: { type: 'string' },
          description: { type: 'string' },
        },
      },
      StudyField: {
        type: 'object',
        required: ['id', 'label'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          label: { type: 'string', example: 'Mathematiques et statistiques' },
        },
      },
      EligibleSpecialty: {
        type: 'object',
        required: ['id', 'label', 'domainId', 'domain'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          label: { type: 'string', example: 'Site vitrine' },
          domainId: { type: 'string', format: 'uuid' },
          domain: { $ref: '#/components/schemas/StudyField' },
        },
      },
      StudentEducationInput: {
        allOf: [
          { $ref: '#/components/schemas/StudentEducationUpdate' },
          {
            anyOf: [
              { type: 'object', required: ['title'] },
              {
                type: 'object',
                required: ['catalogOfferId'],
                properties: {
                  catalogOfferId: { type: 'string', minLength: 1 },
                },
              },
            ],
          },
        ],
      },
      StudentEducationUpdate: {
        type: 'object',
        properties: {
          catalogOfferId: {
            type: 'string',
            nullable: true,
            maxLength: 255,
            description:
              'Opaque offer ID for a catalog selection. Send null and a title for a free declaration. For a catalog offer send only the ID and personal dates. Omitting this property on a PATCH preserves the current entry mode.',
          },
          title: {
            type: 'string',
            minLength: 1,
            maxLength: 150,
            example: 'Licence informatique',
          },
          school: {
            type: 'string',
            nullable: true,
            maxLength: 150,
            example: 'Universite Paris Cite',
          },
          level: {
            type: 'string',
            nullable: true,
            maxLength: 150,
            example: 'BAC+3',
          },
          startDate: {
            type: 'string',
            format: 'date',
            nullable: true,
            example: '2025-09-01',
          },
          endDate: {
            type: 'string',
            format: 'date',
            nullable: true,
            example: '2028-06-30',
          },
          studyFieldId: {
            type: 'string',
            format: 'uuid',
            nullable: true,
            description: 'Official study field; null grants no specialty',
          },
        },
      },
      StudentEducation: {
        allOf: [
          { $ref: '#/components/schemas/StudentEducationInput' },
          {
            type: 'object',
            required: [
              'id',
              'studentId',
              'studyFieldId',
              'source',
              'catalogCampusId',
              'catalogOfferId',
            ],
            properties: {
              id: { type: 'string', format: 'uuid' },
              studentId: { type: 'string', format: 'uuid' },
              editLock: {
                type: 'string',
                nullable: true,
                enum: ['VERIFIED', 'PENDING'],
              },
              source: { type: 'string', enum: ['LEGACY', 'MANUAL', 'CATALOG'] },
              catalogCampusId: { type: 'string', nullable: true },
              studyField: {
                allOf: [{ $ref: '#/components/schemas/StudyField' }],
                nullable: true,
              },
              createdAt: { type: 'string', format: 'date-time' },
              updatedAt: { type: 'string', format: 'date-time' },
            },
          },
        ],
      },
      StudentSpecialtyUpdate: {
        type: 'object',
        properties: {
          pricingType: { type: 'string', enum: ['HOURLY', 'FIXED'] },
          priceCents: { type: 'integer', minimum: 1, maximum: 2147483647 },
          pricingDetails: { type: 'string', nullable: true, maxLength: 500 },
        },
      },
      UserProfileInput: {
        type: 'object',
        required: ['firstName'],
        properties: {
          firstName: { type: 'string', maxLength: 100, example: 'Sabrina' },
          lastName: { type: 'string', maxLength: 100, example: 'Hammadi' },
          photoUrl: {
            type: 'string',
            maxLength: 2048,
            example: 'https://example.com/photo.jpg',
          },
          city: { type: 'string', maxLength: 100, example: 'Paris' },
          latitude: { type: 'number', example: 48.8566 },
          longitude: { type: 'number', example: 2.3522 },
        },
      },
      StudentProfileInput: {
        type: 'object',
        properties: {
          domainId: {
            type: 'string',
            format: 'uuid',
            description:
              'Omit to start a draft or to keep the currently selected domain.',
            example: '9324c24d-a476-41db-a0e3-12479bd81ed7',
          },
          title: {
            type: 'string',
            maxLength: 100,
            example: 'Developpeuse web',
          },
          description: {
            type: 'string',
            maxLength: 2000,
            example: 'Creation de sites vitrines et applications web.',
          },
          status: {
            type: 'string',
            enum: ['DRAFT'],
            description:
              'Only DRAFT is accepted here. Use the publish endpoint to confirm public values. Only moderation can lift a suspension.',
            example: 'DRAFT',
          },
        },
      },
      StudentTravelRadiusKm: {
        type: 'integer',
        format: 'int32',
        nullable: true,
        minimum: 1,
        maximum: 2147483647,
        description:
          'Private current preference in kilometers. Only a confirmed snapshot can be public. Null means unset.',
        example: 8,
      },
      StudentProfileUpdate: {
        allOf: [
          { $ref: '#/components/schemas/StudentProfileInput' },
          {
            type: 'object',
            properties: {
              travelRadiusKm: {
                $ref: '#/components/schemas/StudentTravelRadiusKm',
              },
            },
          },
        ],
      },
      StudentPublicIdentity: {
        type: 'object',
        additionalProperties: false,
        required: ['firstName', 'lastNameInitial', 'city', 'travelRadiusKm'],
        properties: {
          firstName: { type: 'string', example: 'Camille' },
          lastNameInitial: {
            type: 'string',
            minLength: 1,
            maxLength: 1,
            example: 'L',
          },
          city: {
            type: 'string',
            example: 'Grenoble',
            description:
              'Canonical French municipality name, without postcode or street address.',
          },
          travelRadiusKm: {
            type: 'integer',
            format: 'int32',
            minimum: 1,
            maximum: 2147483647,
            example: 10,
          },
        },
      },
      StudentProfileSummary: {
        type: 'object',
        required: [
          'userId',
          'domainId',
          'title',
          'description',
          'status',
          'serviceSelectionRevision',
          'createdAt',
          'updatedAt',
        ],
        properties: {
          userId: { type: 'string', format: 'uuid' },
          domainId: { type: 'string', format: 'uuid', nullable: true },
          title: { type: 'string', nullable: true },
          description: { type: 'string', nullable: true },
          status: { type: 'string', enum: ['DRAFT', 'VISIBLE', 'SUSPENDED'] },
          serviceSelectionRevision: { type: 'integer' },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
        },
      },
      PublicStudentServices: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'label', 'pricingType', 'priceCents'],
          properties: {
            id: { type: 'string', pattern: '^hors-cesu-[1-9][0-9]*$' },
            label: { type: 'string' },
            pricingType: { type: 'string', enum: ['HOURLY', 'FIXED'] },
            priceCents: { type: 'integer', minimum: 1 },
          },
        },
      },
      StudentDirectoryPage: {
        type: 'object',
        additionalProperties: false,
        required: ['items', 'nextCursor'],
        properties: {
          items: {
            type: 'array',
            maxItems: 20,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['userId', 'publicIdentity', 'cityCenter', 'services'],
              properties: {
                userId: { type: 'string', format: 'uuid' },
                publicIdentity: {
                  $ref: '#/components/schemas/StudentPublicIdentity',
                },
                cityCenter: {
                  type: 'object',
                  nullable: true,
                  additionalProperties: false,
                  description:
                    'Official public municipality center, null for unknown or ambiguous names. Never a person’s position.',
                  required: ['latitude', 'longitude'],
                  properties: {
                    latitude: { type: 'number', minimum: -90, maximum: 90 },
                    longitude: { type: 'number', minimum: -180, maximum: 180 },
                  },
                },
                education: {
                  type: 'string',
                  minLength: 1,
                  description:
                    'Catalog title linked to the approved certificate covering the public profile, including renewal coverage. Omitted without a reliable link.',
                },
                services: {
                  $ref: '#/components/schemas/PublicStudentServices',
                },
              },
            },
          },
          nextCursor: {
            type: 'string',
            nullable: true,
            description:
              'Opaque continuation, null at the end. An empty page may still have a continuation.',
          },
        },
      },
      PublicStudentProfile: {
        allOf: [
          { $ref: '#/components/schemas/StudentProfileSummary' },
          {
            type: 'object',
            properties: {
              services: { $ref: '#/components/schemas/PublicStudentServices' },
              publicIdentity: {
                $ref: '#/components/schemas/StudentPublicIdentity',
              },
            },
          },
        ],
      },
      OwnStudentProfile: {
        allOf: [
          { $ref: '#/components/schemas/StudentProfileSummary' },
          {
            type: 'object',
            required: ['travelRadiusKm'],
            properties: {
              travelRadiusKm: {
                $ref: '#/components/schemas/StudentTravelRadiusKm',
              },
            },
          },
        ],
      },
      StudentSpecialtyInput: {
        type: 'object',
        required: ['specialtyId', 'pricingType', 'priceCents'],
        properties: {
          specialtyId: {
            type: 'string',
            format: 'uuid',
            example: '472e5d8d-e7bf-4513-a812-7970ecb65e9c',
          },
          pricingType: {
            type: 'string',
            enum: ['HOURLY', 'FIXED'],
            example: 'HOURLY',
          },
          priceCents: {
            type: 'integer',
            minimum: 1,
            maximum: 2147483647,
            example: 2500,
          },
          pricingDetails: {
            type: 'string',
            nullable: true,
            maxLength: 500,
            example: 'Cours de 60 minutes',
          },
        },
      },
    },
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      },
    },
  },
};

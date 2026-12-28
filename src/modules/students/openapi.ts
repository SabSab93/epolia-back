import { draftHeader } from '@/modules/students/student-draft';
import { maxLength } from '@/validation/input-limits';

export const draftParameter = {
  name: draftHeader,
  in: 'header',
  required: false,
  schema: { type: 'string', enum: ['true'] },
  description:
    'Send true for automatic onboarding saves. The write requires a locked student profile in DRAFT status. Omit for deliberate edits.',
};

export const draftConflict = {
  description: 'STUDENT_PROFILE_NOT_DRAFT when the draft precondition fails',
};

const publicationGaps = {
  type: 'array',
  items: {
    type: 'string',
    enum: [
      'firstName',
      'lastName',
      'city',
      'citySelection',
      'travelRadiusKm',
      'description',
      'specialty',
      'specialtyEligibility',
      'verification',
    ],
  },
};

export const studentsPaths = {
  '/api/admin/student-specialty-suggestions': {
    get: {
      summary:
        'List suggestions for review or decisions with an e-mail pending',
      description:
        'Hosted access requires a signed SERVICES request from the Admin server. A public ADMIN session is supported only in local legacy mode without a signing key.',
      tags: ['StudentSpecialty'],
      security: [{ bearerAuth: [] }],
      parameters: [
        {
          in: 'query',
          name: 'after',
          description: 'Last suggestion id from the previous page',
          schema: { type: 'string', format: 'uuid' },
        },
        {
          in: 'query',
          name: 'email',
          schema: { type: 'string', enum: ['pending'] },
        },
      ],
      responses: {
        200: {
          description:
            'Up to 50 suggestions with catalog domain and decision details. Only local legacy responses include the student identifier.',
        },
        400: { description: 'Invalid e-mail filter or cursor' },
        401: { description: 'Authentication required' },
        403: {
          description:
            'Unsupported operation or missing local administrator role',
        },
        503: { description: 'Moderation disabled' },
        404: { description: 'Cursor suggestion no longer exists' },
      },
    },
  },
  '/api/admin/student-specialty-suggestions/{suggestionId}/decision': {
    post: {
      summary: 'Record an addition or refusal and send the student an e-mail',
      description:
        'Use a fresh signed SERVICES request for every attempt. APPROVED requires an existing catalog service in the same domain with the proposed name. REJECTED requires a student-facing reason included in the e-mail. Repeat the same decision to retry a pending e-mail. SENT means acceptance by the mail provider.',
      tags: ['StudentSpecialty'],
      security: [{ bearerAuth: [] }],
      parameters: [
        {
          in: 'path',
          name: 'suggestionId',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        },
      ],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              oneOf: [
                {
                  type: 'object',
                  required: ['status', 'serviceId'],
                  properties: {
                    status: { type: 'string', enum: ['APPROVED'] },
                    serviceId: { type: 'string', example: 'hors-cesu-166' },
                  },
                },
                {
                  type: 'object',
                  required: ['status', 'reason'],
                  properties: {
                    status: { type: 'string', enum: ['REJECTED'] },
                    reason: {
                      type: 'string',
                      maxLength: maxLength.specialtySuggestionRejectionReason,
                    },
                  },
                },
              ],
            },
          },
        },
      },
      responses: {
        200: {
          description:
            'Decision recorded with current e-mail status. Only local legacy responses include reviewedById.',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  id: { type: 'string', format: 'uuid' },
                  status: { type: 'string', enum: ['APPROVED', 'REJECTED'] },
                  reviewedAt: { type: 'string', format: 'date-time' },
                  reviewedById: { type: 'string', format: 'uuid' },
                  emailStatus: {
                    type: 'string',
                    enum: ['SENT', 'PENDING', 'AWAITING_VERIFIED_EMAIL'],
                  },
                },
              },
            },
          },
        },
        400: { description: 'Invalid identifier, status, service or reason' },
        401: { description: 'Authentication required' },
        403: {
          description: 'Unsupported operation or inactive local administrator',
        },
        503: { description: 'Moderation disabled' },
        404: { description: 'Suggestion not found' },
        409: {
          description:
            'Conflicting decision, missing matching service or reused Admin authorization',
        },
      },
    },
  },
  '/api/student-profiles': {
    get: {
      summary: 'List public students and their priced services',
      description:
        'Up to 20 currently eligible students with confirmed identities, ordered by published first name then user id. Each call checks up to 40 candidates. Pass nextCursor unchanged, even after an empty page. Stop when it is null.',
      tags: ['StudentProfile'],
      security: [],
      parameters: [
        {
          in: 'query',
          name: 'q',
          required: false,
          description:
            'Part of a priced service label, at least 3 characters, ignoring case, accents and extra whitespace. Blank returns the full list. Only matching services appear on filtered cards. Keep the same query when continuing.',
          schema: { type: 'string', maxLength: maxLength.directorySearch },
        },
        {
          in: 'query',
          name: 'bbox',
          required: false,
          description:
            'Visible map bounds (west,south,east,north in degrees, inclusive). Filters by public municipality center before pagination. Keep the same bounds for continuation. Omit for the full list including ambiguous cities.',
          schema: { type: 'string', example: '5.6,45.1,5.9,45.3' },
        },
        {
          in: 'query',
          name: 'cursor',
          required: false,
          schema: { type: 'string', minLength: 1, maxLength: 2048 },
        },
      ],
      responses: {
        200: {
          description: 'Public results',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/StudentDirectoryPage' },
            },
          },
        },
        400: {
          description:
            'Invalid or repeated query or cursor. Restart without a cursor when changing the search.',
        },
      },
    },
    post: {
      summary: 'Create the authenticated student profile',
      description:
        'Omit domainId to create a private draft before recording educations. If a draft already exists, resume it with GET /api/student-profiles/me.',
      tags: ['StudentProfile'],
      security: [{ bearerAuth: [] }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/StudentProfileInput' },
          },
        },
      },
      responses: {
        201: {
          description:
            'Student profile created. domainId is null when omitted. The travel radius is unset.',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/OwnStudentProfile' },
            },
          },
        },
        400: { description: 'Validation error' },
        401: { description: 'Authentication required' },
        403: { description: 'Forbidden or status not allowed' },
        409: { description: 'Student profile already exists' },
      },
    },
  },
  '/api/student-profiles/me': {
    get: {
      summary: 'Get the authenticated student profile',
      description:
        'Only complete drafts return publicationPreview for explicit confirmation. citySelection means the stored city is not a recognized municipality. missing lists what keeps the profile from being public (same values as the 409 of POST /api/student-profiles/me/publish). A VISIBLE profile with missing items is hidden until they are fixed.',
      tags: ['StudentProfile'],
      security: [{ bearerAuth: [] }],
      responses: {
        200: {
          description: 'Authenticated student profile found.',
          content: {
            'application/json': {
              schema: {
                allOf: [
                  { $ref: '#/components/schemas/OwnStudentProfile' },
                  {
                    type: 'object',
                    required: ['missing', 'hasPastAvailability'],
                    properties: {
                      hasPastAvailability: {
                        type: 'boolean',
                        description:
                          'At least one saved time slot has ended. Used only when resuming onboarding.',
                      },
                      missing: publicationGaps,
                      publicationPreview: {
                        $ref: '#/components/schemas/StudentPublicIdentity',
                      },
                    },
                  },
                ],
              },
            },
          },
        },
        401: { description: 'Authentication required' },
        403: { description: 'Forbidden' },
        404: { description: 'Student profile not found' },
      },
    },
    patch: {
      summary: 'Update the authenticated student profile',
      parameters: [draftParameter],
      description:
        'Omit travelRadiusKm to keep the current value or set it to null to clear it.',
      tags: ['StudentProfile'],
      security: [{ bearerAuth: [] }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/StudentProfileUpdate' },
          },
        },
      },
      responses: {
        200: {
          description: 'Student profile updated',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/OwnStudentProfile' },
            },
          },
        },
        400: { description: 'Validation error' },
        401: { description: 'Authentication required' },
        403: {
          description:
            'Forbidden, status not allowed, or status change on a suspended profile',
        },
        404: { description: 'Student profile not found' },
        409: draftConflict,
      },
    },
  },
  '/api/student-profiles/me/publish': {
    post: {
      summary: 'Publish the authenticated student profile',
      description:
        'Makes the profile public (VISIBLE). Required: first name, last name, city, travel radius, description, at least one priced service chosen in the onboarding and allowed by a current education, and a valid school certificate. A profile that loses one later stays VISIBLE but is hidden until it is met again. Publishing a VISIBLE profile changes nothing. A draft requires a known French municipality. Send the exact publicationPreview as publicIdentity to confirm. Without it, no public identity is stored.',
      requestBody: {
        required: false,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                publicIdentity: {
                  $ref: '#/components/schemas/StudentPublicIdentity',
                },
              },
            },
          },
        },
      },
      tags: ['StudentProfile'],
      security: [{ bearerAuth: [] }],
      responses: {
        200: {
          description: 'Profile published',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/OwnStudentProfile' },
            },
          },
        },
        401: { description: 'Authentication required' },
        403: {
          description:
            'Student role or confirmed e-mail required, or PROFILE_SUSPENDED',
        },
        404: { description: 'Student profile not found' },
        409: {
          description:
            'PROFILE_NOT_PUBLISHABLE lists missing fields. PUBLIC_IDENTITY_CHANGED requires reviewing a fresh preview before confirming again.',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  status: { type: 'integer', example: 409 },
                  code: { type: 'string', example: 'PROFILE_NOT_PUBLISHABLE' },
                  message: { type: 'string' },
                  missing: publicationGaps,
                },
              },
            },
          },
        },
      },
    },
  },
  '/api/student-profiles/me/unpublish': {
    post: {
      summary: 'Take the authenticated student profile back to draft',
      description: 'The profile is no longer public. A draft stays a draft.',
      tags: ['StudentProfile'],
      security: [{ bearerAuth: [] }],
      responses: {
        200: {
          description: 'Profile back to draft',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/OwnStudentProfile' },
            },
          },
        },
        401: { description: 'Authentication required' },
        403: {
          description:
            'Student role or confirmed e-mail required, or PROFILE_SUSPENDED',
        },
        404: { description: 'Student profile not found' },
      },
    },
  },
  '/api/users/{userId}/student-profile': {
    get: {
      summary: 'Get a student profile by user id',
      security: [],
      tags: ['StudentProfile'],
      parameters: [{ $ref: '#/components/parameters/UserId' }],
      responses: {
        200: {
          description:
            'Student profile found. publicIdentity and priced services are included only for a confirmed public identity.',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/PublicStudentProfile' },
            },
          },
        },
        400: { description: 'Invalid userId' },
        404: {
          description:
            'Profile absent, not published, owner inactive or minor, or no longer meeting the publication requirements',
        },
      },
    },
  },
  '/api/student-specialty-suggestions': {
    post: {
      summary: 'Suggest a missing service in a catalog domain',
      description:
        'Use the domainId from GET /api/education-catalog/candidates. The suggestion is private and awaits review. It does not change the catalog or the student’s selection.',
      tags: ['StudentSpecialty'],
      security: [{ bearerAuth: [] }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['domainId', 'name', 'description'],
              properties: {
                domainId: {
                  type: 'string',
                  maxLength: maxLength.specialtySuggestionDomainId,
                  example: 'catalogue:Web et projets numériques personnels',
                },
                name: {
                  type: 'string',
                  maxLength: maxLength.specialtySuggestionName,
                },
                description: {
                  type: 'string',
                  maxLength: maxLength.specialtySuggestionDescription,
                },
              },
            },
          },
        },
      },
      responses: {
        201: {
          description: 'Suggestion recorded and pending review',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: [
                  'id',
                  'domainId',
                  'name',
                  'description',
                  'status',
                  'createdAt',
                ],
                properties: {
                  id: { type: 'string', format: 'uuid' },
                  domainId: { type: 'string' },
                  name: { type: 'string' },
                  description: { type: 'string' },
                  status: { type: 'string', enum: ['PENDING'] },
                  createdAt: { type: 'string', format: 'date-time' },
                },
              },
            },
          },
        },
        400: { description: 'Validation error' },
        401: { description: 'Authentication required' },
        403: { description: 'Active student account required' },
        404: { description: 'Catalog domain or student profile not found' },
        409: {
          description:
            'Service already listed or already suggested by this student',
        },
      },
    },
  },
  '/api/student-specialties/me': {
    get: {
      summary: 'List authenticated student specialties',
      tags: ['StudentSpecialty'],
      security: [{ bearerAuth: [] }],
      responses: {
        200: { description: 'Student specialties' },
        401: { description: 'Authentication required' },
        403: { description: 'Forbidden' },
        404: { description: 'Student profile not found' },
      },
    },
  },
  '/api/student-specialties/eligible': {
    get: {
      summary:
        'List specialties allowed by current educations and principal domain',
      tags: ['StudentSpecialty'],
      security: [{ bearerAuth: [] }],
      responses: {
        200: {
          description:
            'Exact union of linked study field specialties. Before a principal domain is selected, use these results to suggest domains. Once selected, results are filtered by that domain.',
          content: {
            'application/json': {
              schema: {
                type: 'array',
                items: { $ref: '#/components/schemas/EligibleSpecialty' },
              },
            },
          },
        },
        401: { description: 'Authentication required' },
        403: { description: 'Student role required' },
        404: { description: 'Student profile not found' },
      },
    },
  },
  '/api/student-educations/me': {
    get: {
      summary: 'List authenticated student educations',
      description:
        'Active education only. editLock is PENDING during review, VERIFIED after approval, otherwise null. Older accounts may have multiple entries.',
      tags: ['StudentEducation'],
      security: [{ bearerAuth: [] }],
      parameters: [
        {
          name: 'limit',
          in: 'query',
          schema: { type: 'integer', minimum: 1, maximum: 100 },
        },
        {
          name: 'offset',
          in: 'query',
          schema: { type: 'integer', minimum: 0, maximum: 2147483647 },
        },
      ],
      responses: {
        200: {
          description:
            'Educations, including historical rows with a null studyFieldId',
          content: {
            'application/json': {
              schema: {
                type: 'array',
                items: { $ref: '#/components/schemas/StudentEducation' },
              },
            },
          },
        },
        400: { description: 'Invalid pagination parameters' },
        401: { description: 'Authentication required' },
        403: { description: 'Student role required' },
        404: { description: 'Student profile not found' },
      },
    },
  },
  '/api/student-educations': {
    post: {
      summary: 'Declare an education for the authenticated student',
      description:
        'Catalog selections store server-resolved labels and family. A free directory declaration (catalogOfferId: null) grants no specialty. Older clients can still declare an explicit family. Eligibility requires a study field and both dates covering today (UTC civil date, inclusive). Incomplete, past or future educations grant no eligibility. A new education returns a visible profile to DRAFT.',
      tags: ['StudentEducation'],
      security: [{ bearerAuth: [] }],
      parameters: [
        draftParameter,
        {
          name: 'Idempotency-Key',
          in: 'header',
          required: false,
          schema: { type: 'string', format: 'uuid' },
          description:
            'Generate one UUID per new education and reuse it when retrying the same creation. Replays return the existing education without changing it while it exists. Use PATCH to edit an education.',
        },
      ],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/StudentEducationInput' },
          },
        },
      },
      responses: {
        200: {
          description: 'Existing education returned for a replay',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/StudentEducation' },
            },
          },
        },
        201: {
          description: 'Education declared, not verified',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/StudentEducation' },
            },
          },
        },
        400: {
          description: 'Invalid title, studyFieldId, dates or idempotency key',
        },
        401: { description: 'Authentication required' },
        403: { description: 'Student role required' },
        404: {
          description:
            'Student profile, catalog offer or study field not found',
        },
        503: { description: 'Education directory unavailable' },
        409: {
          description:
            'EDUCATION_LIMIT_REACHED for a second active education, or STUDENT_PROFILE_NOT_DRAFT',
        },
      },
    },
  },
  '/api/student-educations/{educationId}/replacement': {
    put: {
      summary: 'Prepare a private replacement of a verified education',
      description:
        'Use the returned id for a new document submission. Only a successful submission hides the profile. Preparing a replacement invalidates earlier drafts.',
      tags: ['StudentEducation'],
      security: [{ bearerAuth: [] }],
      parameters: [{ $ref: '#/components/parameters/EducationId' }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/StudentEducationInput' },
          },
        },
      },
      responses: {
        200: {
          description:
            'Private education id, title, school and current services with prices and compatibility',
        },
        400: { description: 'Invalid education or missing start date' },
        401: { description: 'Authentication required' },
        403: { description: 'Student role required' },
        404: { description: 'Education offer not found' },
        409: { description: 'Education changed, unchanged or pending review' },
      },
    },
  },
  '/api/student-educations/{educationId}': {
    patch: {
      summary:
        'Update an owned education and remove ineligible profile specialties',
      description:
        'Catalog labels and family are server-controlled. Date-only edits work after retirement. To replace the selection send another offer ID, or catalogOfferId: null and a title to switch to a free declaration.',
      tags: ['StudentEducation'],
      security: [{ bearerAuth: [] }],
      parameters: [{ $ref: '#/components/parameters/EducationId' }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/StudentEducationUpdate' },
          },
        },
      },
      responses: {
        200: {
          description:
            'Education updated atomically; mission snapshots unchanged',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/StudentEducation' },
            },
          },
        },
        400: { description: 'Validation error' },
        401: { description: 'Authentication required' },
        403: { description: 'Student role required' },
        404: {
          description:
            'Owned education, student profile, catalog offer or study field not found',
        },
        409: { description: 'Education is under review or verified' },
        503: { description: 'Education directory unavailable' },
      },
    },
    delete: {
      summary:
        'Delete an owned education and remove ineligible profile specialties',
      tags: ['StudentEducation'],
      security: [{ bearerAuth: [] }],
      parameters: [{ $ref: '#/components/parameters/EducationId' }],
      responses: {
        204: {
          description:
            'Education removed atomically; mission snapshots unchanged',
        },
        400: { description: 'Invalid educationId' },
        401: { description: 'Authentication required' },
        403: { description: 'Student role required' },
        404: { description: 'Owned education or student profile not found' },
        409: { description: 'Education is under review or verified' },
      },
    },
  },
  '/api/student-specialties': {
    post: {
      summary: 'Add a specialty to the authenticated student profile',
      description:
        'Requires a compatible principal domain and an explicit study field link from a current owned education (both dates required, inclusive UTC civil dates). New offerings return visible profiles to DRAFT.',
      tags: ['StudentSpecialty'],
      security: [{ bearerAuth: [] }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/StudentSpecialtyInput' },
          },
        },
      },
      responses: {
        201: { description: 'Student specialty created' },
        400: { description: 'Validation error' },
        401: { description: 'Authentication required' },
        403: {
          description: 'Student role or education eligibility required',
        },
        404: { description: 'Student profile or specialty not found' },
        409: { description: 'Student specialty already exists' },
      },
    },
  },
  '/api/student-specialties/{specialtyId}': {
    patch: {
      summary: 'Update authenticated student specialty pricing',
      description:
        'Education eligibility and principal domain compatibility are rechecked on every update.',
      tags: ['StudentSpecialty'],
      security: [{ bearerAuth: [] }],
      parameters: [{ $ref: '#/components/parameters/SpecialtyId' }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/StudentSpecialtyUpdate' },
          },
        },
      },
      responses: {
        200: { description: 'Student specialty updated' },
        400: { description: 'Validation error' },
        401: { description: 'Authentication required' },
        403: {
          description: 'Student role or education eligibility required',
        },
        404: { description: 'Student specialty not found' },
      },
    },
    delete: {
      summary: 'Remove a specialty from the authenticated student profile',
      tags: ['StudentSpecialty'],
      security: [{ bearerAuth: [] }],
      parameters: [{ $ref: '#/components/parameters/SpecialtyId' }],
      responses: {
        204: { description: 'Student specialty removed' },
        400: { description: 'Validation error' },
        401: { description: 'Authentication required' },
        403: { description: 'Forbidden' },
      },
    },
  },
};

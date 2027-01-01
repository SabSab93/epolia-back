import { maxLength } from '@/validation/input-limits';

const statuses = ['PENDING', 'APPROVED', 'REJECTED'];
const statusSchema = { type: 'string', enum: statuses };
const uuidSchema = { type: 'string', format: 'uuid' };
const dateSchema = { type: 'string', format: 'date-time' };
const civilDate = { type: 'string', format: 'date' };
const optionalDate = { ...civilDate, nullable: true };
const currentStatusSchema = {
  ...statusSchema,
  enum: [...statuses, null],
  nullable: true,
};
const coverageSchema = {
  $ref: '#/components/schemas/StudentCertificateCoverage',
};
const rejectionReason = {
  type: 'string',
  minLength: 1,
  maxLength: maxLength.studentVerificationRejectionReason,
};
const ownVerification = { $ref: '#/components/schemas/StudentVerification' };
const adminVerification = {
  $ref: '#/components/schemas/AdminStudentVerification',
};
const reviewableVerification = {
  $ref: '#/components/schemas/ReviewableStudentVerification',
};
const security = [{ bearerAuth: [] }];
const tags = ['StudentVerification'];
const verificationId = {
  name: 'id',
  in: 'path',
  required: true,
  schema: uuidSchema,
};
const reviewableQuery = {
  name: 'reviewable',
  in: 'query',
  schema: { type: 'boolean', default: false },
  description:
    'When true, return only treatable requests with the student’s first and last names.',
};
const binaryDocument = { schema: { type: 'string', format: 'binary' } };
const authenticationErrors = {
  401: { description: 'Authentication required' },
  403: { description: 'Required role or active account missing' },
};
const reviewerErrors = {
  ...authenticationErrors,
  403: { description: 'Active admin account on the reviewer list required' },
};

const verificationSchema = {
  type: 'object',
  required: [
    'id',
    'status',
    'scanStatus',
    'rejectionReason',
    'educationId',
    'validFrom',
    'validUntil',
    'reminderOn',
    'renewalDeadline',
    'createdAt',
    'reviewedAt',
  ],
  properties: {
    id: uuidSchema,
    status: statusSchema,
    scanStatus: {
      type: 'string',
      nullable: true,
      enum: ['CLEAN', null],
      description:
        'Legacy receipt field. CLEAN for a new pending submission, null in history. Use status and rejectionReason to guide the student.',
    },
    rejectionReason: { ...rejectionReason, nullable: true },
    educationId: { ...uuidSchema, nullable: true },
    validFrom: optionalDate,
    validUntil: optionalDate,
    reminderOn: optionalDate,
    renewalDeadline: optionalDate,
    replacedOn: optionalDate,
    createdAt: dateSchema,
    reviewedAt: { ...dateSchema, nullable: true },
  },
};

export const studentVerificationSchemas = {
  StudentCertificateCoverage: {
    type: 'object',
    properties: {
      validityStatus: {
        type: 'string',
        nullable: true,
        enum: [
          'NOT_YET_VALID',
          'VALID',
          'EXPIRING_SOON',
          'GRACE_PERIOD',
          'EXPIRED',
          null,
        ],
      },
      validFrom: optionalDate,
      validUntil: optionalDate,
      reminderOn: optionalDate,
      renewalDeadline: optionalDate,
      allowsPublicProfile: {
        type: 'boolean',
        description:
          'Certificate requirement only. The profile must also be published and meet publication rules.',
      },
    },
  },
  StudentVerification: verificationSchema,
  AdminStudentVerification: {
    allOf: [
      {
        ...verificationSchema,
        properties: {
          ...verificationSchema.properties,
          scanStatus: {
            type: 'string',
            nullable: true,
            enum: ['CLEAN', 'DETECTED', null],
          },
        },
      },
      {
        type: 'object',
        required: ['studentId', 'reviewedByUserId', 'catalogOfferId'],
        properties: {
          studentId: uuidSchema,
          reviewedByUserId: { ...uuidSchema, nullable: true },
          catalogOfferId: { type: 'string', nullable: true },
        },
      },
    ],
  },
  ReviewableStudentVerification: {
    type: 'object',
    required: [
      'id',
      'status',
      'scanStatus',
      'createdAt',
      'validFrom',
      'validUntil',
      'firstName',
      'lastName',
    ],
    properties: {
      id: uuidSchema,
      status: { type: 'string', enum: ['PENDING'] },
      scanStatus: { type: 'string', enum: ['CLEAN'] },
      createdAt: dateSchema,
      validFrom: civilDate,
      validUntil: optionalDate,
      firstName: { type: 'string', nullable: true },
      lastName: { type: 'string', nullable: true },
    },
  },
};

const availability = (status: 'starting' | 'ready') => ({
  description:
    status === 'ready'
      ? 'The student can confirm submission.'
      : 'Wait and check availability again.',
  content: {
    'application/json': {
      schema: {
        type: 'object',
        required: ['status'],
        properties: { status: { type: 'string', enum: [status] } },
      },
    },
  },
});
const prepareDocument = {
  tags,
  security,
  responses: {
    200: availability('ready'),
    202: availability('starting'),
    401: { description: 'Authentication required' },
    403: { description: 'Student access required' },
    429: { description: 'Try again later' },
    503: {
      description:
        'STUDENT_DOCUMENT_CLOSED or STUDENT_DOCUMENT_UNAVAILABLE. Try again later.',
    },
  },
};

export const studentVerificationPaths = {
  '/api/student-verifications/prepare': {
    post: {
      ...prepareDocument,
      summary: 'Prepare a submission without transferring the document',
    },
    get: {
      ...prepareDocument,
      summary: 'Read submission availability without starting a transfer',
    },
  },
  '/api/student-verifications': {
    post: {
      summary: 'Upload a school document and submit a verification request',
      description:
        'Send the original PDF or a static JPEG or PNG of up to 50 million pixels. Send raw bytes, up to 10,000,000 bytes per file. Wait for availability and confirm submission before sending the document.',
      tags,
      security,
      parameters: [
        {
          name: 'educationId',
          in: 'query',
          required: true,
          schema: uuidSchema,
        },
        {
          name: 'validFrom',
          in: 'query',
          required: true,
          schema: { ...civilDate, example: '2026-09-01' },
        },
        {
          name: 'validUntil',
          in: 'query',
          required: true,
          schema: { ...civilDate, example: '2027-08-31' },
        },
      ],
      requestBody: {
        required: true,
        content: {
          'application/pdf': binaryDocument,
          'image/jpeg': binaryDocument,
          'image/png': binaryDocument,
        },
      },
      responses: {
        201: {
          description: 'Pending request created',
          content: { 'application/json': { schema: ownVerification } },
        },
        400: {
          description: 'Document or education information missing or invalid',
        },
        ...authenticationErrors,
        404: { description: 'Education not found in the student profile' },
        409: {
          description:
            'A request is still in its review window, renewal is too early or the new certificate does not extend the end date',
        },
        413: { description: 'Document is larger than 10 MB' },
        415: {
          description:
            'Unsupported type, invalid file structure or unsupported image dimensions',
        },
        422: {
          description:
            'STUDENT_DOCUMENT_REJECTED. Select a different document without reopening this one.',
        },
        429: { description: 'Upload rate limit reached' },
        503: {
          description:
            'STUDENT_DOCUMENT_CLOSED or STUDENT_DOCUMENT_UNAVAILABLE. Try again later.',
        },
      },
    },
  },
  '/api/student-verifications/me': {
    get: {
      summary: 'Read your student verification history',
      description:
        'A request whose review window expired appears as rejected with an expiry reason. The student can submit a replacement while file deletion is processed separately.',
      tags,
      security,
      responses: {
        200: {
          description: 'Verification history, newest first',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['currentStatus', 'coverage', 'history'],
                properties: {
                  currentStatus: currentStatusSchema,
                  coverage: coverageSchema,
                  history: { type: 'array', items: ownVerification },
                },
              },
            },
          },
        },
        ...authenticationErrors,
        404: { description: 'Student profile not found' },
      },
    },
  },
  '/api/admin/student-verifications/renewals': {
    get: {
      summary: 'List student certificates due for renewal (reviewer)',
      tags,
      security,
      parameters: [{ name: 'after', in: 'query', schema: uuidSchema }],
      responses: {
        200: {
          description:
            'Renewals ordered by deadline, including certificates whose grace period ended',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  items: {
                    type: 'array',
                    items: {
                      allOf: [
                        adminVerification,
                        {
                          type: 'object',
                          properties: {
                            currentStatus: currentStatusSchema,
                            coverage: coverageSchema,
                          },
                        },
                      ],
                    },
                  },
                  nextCursor: { ...uuidSchema, nullable: true },
                },
              },
            },
          },
        },
        400: { description: 'Invalid cursor' },
        ...reviewerErrors,
      },
    },
  },
  '/api/admin/student-verifications': {
    get: {
      summary: 'List student verification requests (reviewer)',
      tags,
      security,
      parameters: [
        {
          name: 'status',
          in: 'query',
          schema: { ...statusSchema, default: 'PENDING' },
          description: 'Ignored when reviewable is true.',
        },
        reviewableQuery,
        { name: 'after', in: 'query', schema: uuidSchema },
      ],
      responses: {
        200: {
          description: 'Up to 50 requests, oldest first',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['items', 'nextCursor'],
                properties: {
                  items: {
                    type: 'array',
                    items: {
                      oneOf: [adminVerification, reviewableVerification],
                    },
                  },
                  nextCursor: { ...uuidSchema, nullable: true },
                },
              },
            },
          },
        },
        400: { description: 'Invalid status or cursor' },
        ...reviewerErrors,
      },
    },
  },
  '/api/admin/student-verifications/{id}': {
    get: {
      summary: 'Read a verification request (reviewer)',
      tags,
      security,
      parameters: [verificationId, reviewableQuery],
      responses: {
        200: {
          description: 'Verification metadata',
          content: {
            'application/json': {
              schema: { oneOf: [adminVerification, reviewableVerification] },
            },
          },
        },
        400: { description: 'Invalid verification ID' },
        ...reviewerErrors,
        404: { description: 'Verification request not found' },
      },
    },
  },
  '/api/admin/student-verifications/{id}/review': {
    patch: {
      summary: 'Decide a pending verification request (reviewer)',
      description: 'Approval does not publish the student profile.',
      tags,
      security,
      parameters: [verificationId],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              oneOf: [
                {
                  type: 'object',
                  required: ['status'],
                  properties: {
                    status: { type: 'string', enum: ['APPROVED'] },
                    validFrom: {
                      ...civilDate,
                      description: 'Optional start date correction',
                    },
                    validUntil: {
                      ...civilDate,
                      description: 'Optional end date correction',
                    },
                  },
                  not: { required: ['rejectionReason'] },
                },
                {
                  type: 'object',
                  required: ['status', 'rejectionReason'],
                  not: {
                    anyOf: [
                      { required: ['validFrom'] },
                      { required: ['validUntil'] },
                    ],
                  },
                  properties: {
                    status: { type: 'string', enum: ['REJECTED'] },
                    rejectionReason,
                  },
                },
              ],
            },
          },
        },
      },
      responses: {
        200: {
          description: 'Recorded decision',
          content: { 'application/json': { schema: adminVerification } },
        },
        400: { description: 'Invalid ID, status or refusal reason' },
        ...reviewerErrors,
        404: { description: 'Verification request not found' },
        409: {
          description:
            'The review was completed, its window expired, or approval requires valid dates and a favorable antivirus result',
        },
      },
    },
  },
  '/api/admin/student-verifications/{id}/document': {
    get: {
      summary: 'Download a pending school document (reviewer)',
      description:
        'The API retrieves the private object only after a favorable antivirus result.',
      tags,
      security,
      parameters: [verificationId],
      responses: {
        200: {
          description: 'Private document attachment',
          content: { 'application/octet-stream': binaryDocument },
        },
        400: { description: 'Invalid verification ID' },
        ...reviewerErrors,
        404: { description: 'Pending document not found' },
        503: { description: 'Private storage unavailable' },
      },
    },
  },
};

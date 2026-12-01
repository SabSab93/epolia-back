import {
  maxAvailabilityHours,
  maxAvailabilityRangeDays,
  maxUpcomingAvailabilitiesPerStudent,
} from '@/validation/input-limits';

const slotRules = `A slot lasts at most ${maxAvailabilityHours} hours and must not be over yet. Times need an explicit time zone offset.`;

const tags = ['StudentAvailability'];
const security = [{ bearerAuth: [] }];
const dateTime = { type: 'string', format: 'date-time' };
const savedSlot = {
  description: 'Saved slot with UTC timestamps',
  content: {
    'application/json': {
      schema: { $ref: '#/components/schemas/StudentAvailability' },
    },
  },
};
const authenticationErrors = {
  401: { description: 'Authentication required' },
  403: { description: 'Student role required' },
};

export const studentAvailabilitySchemas = {
  StudentAvailabilityTimes: {
    type: 'object',
    properties: {
      startsAt: { ...dateTime, example: '2026-12-07T14:00:00+01:00' },
      endsAt: { ...dateTime, example: '2026-12-07T18:00:00+01:00' },
    },
  },
  StudentAvailability: {
    type: 'object',
    required: ['id', 'startsAt', 'endsAt'],
    properties: {
      id: { type: 'string', format: 'uuid' },
      startsAt: dateTime,
      endsAt: dateTime,
    },
  },
};

export const studentAvailabilityPaths = {
  '/api/student-availabilities/me': {
    get: {
      summary: 'List owned availability slots overlapping a period',
      description: `Returns slots intersecting [from, to), ordered by start. Both bounds need an explicit time zone offset. The period is at most ${maxAvailabilityRangeDays} days. Works while the profile is a draft.`,
      tags,
      security,
      parameters: [
        { name: 'from', in: 'query', required: true, schema: dateTime },
        { name: 'to', in: 'query', required: true, schema: dateTime },
      ],
      responses: {
        200: {
          description: 'Owned slots',
          content: {
            'application/json': {
              schema: {
                type: 'array',
                items: { $ref: '#/components/schemas/StudentAvailability' },
              },
            },
          },
        },
        400: { description: 'Invalid or too long period' },
        ...authenticationErrors,
        404: { description: 'Student profile not found' },
      },
    },
    post: {
      summary: 'Add an owned availability slot',
      description: `${slotRules} At most ${maxUpcomingAvailabilitiesPerStudent} upcoming slots per student.`,
      tags,
      security,
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              allOf: [
                { $ref: '#/components/schemas/StudentAvailabilityTimes' },
                { type: 'object', required: ['startsAt', 'endsAt'] },
              ],
            },
          },
        },
      },
      responses: {
        201: savedSlot,
        400: { description: 'Invalid, too long or past slot' },
        ...authenticationErrors,
        404: { description: 'Student profile not found' },
        409: {
          description:
            'AVAILABILITY_OVERLAP: the slot overlaps another owned slot (adjacent slots are allowed). AVAILABILITY_LIMIT_REACHED: too many upcoming slots.',
        },
      },
    },
  },
  '/api/student-availabilities/{availabilityId}': {
    parameters: [
      {
        name: 'availabilityId',
        in: 'path',
        required: true,
        schema: { type: 'string', format: 'uuid' },
      },
    ],
    patch: {
      summary: 'Change the start or end of an owned slot',
      description: slotRules,
      tags,
      security,
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              allOf: [
                { $ref: '#/components/schemas/StudentAvailabilityTimes' },
                {
                  anyOf: [{ required: ['startsAt'] }, { required: ['endsAt'] }],
                },
              ],
            },
          },
        },
      },
      responses: {
        200: savedSlot,
        400: { description: 'Invalid slot or identifier' },
        ...authenticationErrors,
        404: { description: 'Owned availability not found' },
        409: {
          description:
            'AVAILABILITY_OVERLAP: the updated slot overlaps another owned slot',
        },
      },
    },
    delete: {
      summary: 'Remove an owned availability slot',
      tags,
      security,
      responses: {
        204: { description: 'Slot removed' },
        400: { description: 'Invalid identifier' },
        ...authenticationErrors,
        404: { description: 'Owned availability not found' },
      },
    },
  },
};

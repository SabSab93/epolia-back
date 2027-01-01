import { minPasswordLength } from '@/modules/auth/password';

const resetToken = {
  type: 'string',
  writeOnly: true,
  minLength: 43,
  maxLength: 43,
};

const registrationEmail = { type: 'string', format: 'email', maxLength: 254 };
const registrationToken = {
  type: 'string',
  minLength: 43,
  maxLength: 43,
  pattern: '^[A-Za-z0-9_-]{43}$',
};
export const authPaths = {
  '/api/auth/password-reset/inspect': {
    post: {
      summary: 'Check the link without consuming it',
      tags: ['Auth'],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['token'],
              properties: { token: resetToken },
            },
          },
        },
      },
      responses: {
        200: {
          description: 'Address associated with the link',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email'],
                properties: { email: { type: 'string', format: 'email' } },
              },
            },
          },
        },
        400: { description: 'INVALID_RESET_LINK' },
      },
    },
  },
  '/api/auth/password-reset/confirm': {
    post: {
      summary:
        'Replace the password and revoke every session without signing in',
      tags: ['Auth'],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['token', 'newPassword'],
              properties: {
                token: resetToken,
                newPassword: {
                  type: 'string',
                  writeOnly: true,
                  minLength: minPasswordLength,
                  maxLength: 128,
                },
              },
            },
          },
        },
      },
      responses: {
        204: { description: 'Password replaced. Log in again.' },
        400: {
          description:
            'INVALID_RESET_LINK, PASSWORD_UNCHANGED or VALIDATION_ERROR',
        },
      },
    },
  },
  '/api/auth/password-reset/request': {
    post: {
      summary: 'Request a password recovery link',
      tags: ['Auth'],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['email'],
              properties: {
                email: { type: 'string', format: 'email', maxLength: 254 },
              },
            },
          },
        },
      },
      responses: {
        202: {
          description: 'Accepted regardless of eligibility or delivery limits',
        },
        400: { description: 'Invalid email format' },
        503: { description: 'EMAIL_SERVICE_UNAVAILABLE: try again later' },
      },
    },
  },
  '/api/auth/registration/request': {
    post: {
      summary: 'Request a code to continue registration',
      tags: ['Auth'],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['email'],
              properties: { email: registrationEmail },
            },
          },
        },
      },
      responses: {
        202: {
          description:
            'Enter the latest code. A recent active code may be reused without sending another email. No account or session is created.',
        },
        400: { description: 'VALIDATION_ERROR: check the email address.' },
        429: { description: 'Please try again later.' },
        503: {
          description: 'EMAIL_SERVICE_UNAVAILABLE: please try again later.',
        },
      },
    },
  },
  '/api/auth/registration/verify': {
    post: {
      summary: 'Confirm the address before entering account details',
      tags: ['Auth'],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['email', 'code'],
              properties: {
                email: registrationEmail,
                code: {
                  type: 'string',
                  pattern: '^[0-9]{6}$',
                  writeOnly: true,
                },
              },
            },
          },
        },
      },
      responses: {
        200: {
          description:
            'Continue with a single-use proof valid for 30 minutes or use sign-in or recovery. Neither response opens a session.',
          content: {
            'application/json': {
              schema: {
                oneOf: [
                  {
                    type: 'object',
                    required: ['next', 'registrationToken'],
                    properties: {
                      next: { type: 'string', enum: ['REGISTER'] },
                      registrationToken,
                    },
                  },
                  {
                    type: 'object',
                    required: ['next'],
                    properties: { next: { type: 'string', enum: ['LOGIN'] } },
                  },
                ],
              },
            },
          },
        },
        400: { description: 'Check the email address or confirmation code.' },
        410: {
          description: 'EMAIL_VERIFICATION_CODE_EXPIRED: request a new code.',
        },
        429: { description: 'Please try again later.' },
      },
    },
  },
  '/api/auth/register': {
    post: {
      summary: 'Register a local user after confirming their address',
      description:
        'Use the email and registrationToken from the confirmation step. Historical accounts keep their existing signed-in verification flow.',
      tags: ['Auth'],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: [
                'email',
                'registrationToken',
                'password',
                'birthDate',
                'firstName',
                'lastName',
                'termsAccepted',
                'termsVersion',
              ],
              properties: {
                email: registrationEmail,
                registrationToken: { ...registrationToken, writeOnly: true },
                password: {
                  type: 'string',
                  minLength: minPasswordLength,
                  maxLength: 128,
                  example: 'password123',
                },
                firstName: { type: 'string', minLength: 1, maxLength: 100 },
                lastName: { type: 'string', minLength: 1, maxLength: 100 },
                termsAccepted: { type: 'boolean', enum: [true] },
                termsVersion: {
                  type: 'string',
                  description:
                    'Version shown to the user, matching the version configured for registration.',
                },
                birthDate: {
                  type: 'string',
                  format: 'date',
                  description:
                    'Required civil date, age at least 18 (UTC). Never returned in user responses.',
                },
                role: {
                  type: 'string',
                  enum: ['STUDENT', 'CUSTOMER'],
                  example: 'CUSTOMER',
                },
              },
            },
          },
        },
      },
      responses: {
        201: {
          description:
            'User, role, profile and acceptance recorded atomically. ' +
            'The session contains `user.emailVerified` set to true.',
        },
        403: { description: 'ADULT_REQUIRED: user must be at least 18' },
        400: {
          description:
            'REGISTRATION_VERIFICATION_REQUIRED: confirm the address again. ' +
            'VALIDATION_ERROR: invalid registration data. ' +
            'TERMS_ACCEPTANCE_REQUIRED: terms must be accepted. ' +
            'TERMS_VERSION_INVALID: submitted terms version does not match the current version.',
        },
        429: { description: 'Please try again later.' },
        503: {
          description: 'REGISTRATION_TERMS_UNAVAILABLE: try again later',
        },
      },
    },
  },
  '/api/auth/login': {
    post: {
      summary: 'Login with email and password',
      tags: ['Auth'],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['email', 'password'],
              properties: {
                email: {
                  type: 'string',
                  maxLength: 254,
                  example: 'user@example.com',
                },
                password: {
                  type: 'string',
                  maxLength: 128,
                  example: 'password123',
                },
              },
            },
          },
        },
      },
      responses: {
        200: {
          description:
            'User logged in. `user.emailVerified` is read from the database.',
        },
        400: { description: 'Validation error' },
        401: {
          description:
            'INVALID_CREDENTIALS: check your login details and try again',
        },
      },
    },
  },
  '/api/auth/password': {
    post: {
      summary:
        'Change the password shared by all profiles of a verified account',
      description:
        'The new password must differ from the current one. On success, replace the current token with the returned accessToken. All previous tokens become invalid.',
      tags: ['Auth'],
      security: [{ bearerAuth: [] }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['currentPassword', 'newPassword'],
              properties: {
                currentPassword: {
                  type: 'string',
                  format: 'password',
                  minLength: 1,
                  maxLength: 128,
                },
                newPassword: {
                  type: 'string',
                  format: 'password',
                  minLength: minPasswordLength,
                  maxLength: 128,
                },
              },
            },
          },
        },
      },
      responses: {
        200: { description: 'Renewed session with user and accessToken' },
        400: {
          description:
            'VALIDATION_ERROR, CURRENT_PASSWORD_INCORRECT or PASSWORD_UNCHANGED. The session remains valid.',
        },
        401: { description: 'Authentication required or session expired' },
        403: { description: 'Inactive, underage or unverified account' },
        429: {
          description: 'RATE_LIMITED: try again later. Login is unaffected.',
        },
      },
    },
  },
  '/api/auth/me': {
    get: {
      summary: 'Return the authenticated user',
      tags: ['Auth'],
      security: [{ bearerAuth: [] }],
      responses: {
        200: {
          description:
            'Authenticated user: id, email, emailVerified (read from the database on every request) and roles. During the one-minute cooldown, verificationRetryAfterSeconds gives the remaining time before a correction or resend.',
        },
        401: { description: 'Authentication required' },
        403: {
          description: 'Account inactive, missing birth date or age below 18',
        },
      },
    },
  },
  '/api/auth/terms-acceptance': {
    get: {
      summary: 'Return the authenticated user’s latest terms of use acceptance',
      tags: ['Auth'],
      security: [{ bearerAuth: [] }],
      responses: {
        200: {
          description:
            'Version and date of acceptance, or null when no acceptance has been recorded',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                nullable: true,
                required: ['version', 'acceptedAt'],
                properties: {
                  version: { type: 'string' },
                  acceptedAt: { type: 'string', format: 'date-time' },
                },
              },
            },
          },
        },
        401: { description: 'Authentication required' },
        403: {
          description:
            'Account inactive, missing birth date, age below 18 or EMAIL_NOT_VERIFIED',
        },
      },
    },
  },
  '/api/auth/roles': {
    post: {
      summary: 'Activate STUDENT or CUSTOMER on the authenticated account',
      description:
        'Idempotently adds a role to the current account and returns its updated roles and a renewed JWT. Never grants ADMIN, creates a second account, changes existing profile data or publishes/verifies a student profile. Permissions are reloaded from the database, including for existing tokens.',
      tags: ['Auth'],
      security: [{ bearerAuth: [] }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['role'],
              properties: {
                role: {
                  type: 'string',
                  enum: ['STUDENT', 'CUSTOMER'],
                  example: 'STUDENT',
                },
              },
            },
          },
        },
      },
      responses: {
        200: {
          description:
            'Role activated or already present; current account and renewed JWT',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['user', 'accessToken'],
                properties: {
                  user: {
                    type: 'object',
                    required: ['id', 'email', 'status', 'roles'],
                    properties: {
                      id: { type: 'string', format: 'uuid' },
                      email: {
                        type: 'string',
                        format: 'email',
                        nullable: true,
                      },
                      emailVerified: { type: 'boolean' },
                      status: { type: 'string', enum: ['ACTIVE'] },
                      roles: {
                        type: 'array',
                        uniqueItems: true,
                        items: {
                          type: 'string',
                          enum: ['STUDENT', 'CUSTOMER', 'ADMIN'],
                        },
                      },
                    },
                  },
                  accessToken: {
                    type: 'string',
                    description: 'JWT containing the updated roles',
                  },
                },
              },
            },
          },
        },
        400: {
          description: 'VALIDATION_ERROR: role must be STUDENT or CUSTOMER',
        },
        401: {
          description:
            'UNAUTHORIZED: missing/invalid token or account no longer exists',
        },
        403: {
          description:
            'ACCOUNT_NOT_ACTIVE, BIRTH_DATE_REQUIRED, ADULT_REQUIRED or EMAIL_NOT_VERIFIED',
        },
        409: {
          description:
            'ADMIN_ROLE_EXCLUSIVE: an admin account cannot have another role. ROLE_ACTIVATION_CONFLICT: concurrent changes prevented completion after three attempts; retry the request',
        },
      },
    },
  },
  '/api/auth/email-verification': {
    patch: {
      summary: 'Correct the unverified address of the signed-in account',
      description:
        'Send the address currently displayed as previousEmail. Changing the address invalidates all previous codes and requests a new one. The same account limits apply to corrections and resends. When delivery fails the corrected address remains the login address.',
      tags: ['Auth'],
      security: [{ bearerAuth: [] }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['previousEmail', 'email'],
              properties: {
                previousEmail: { type: 'string', nullable: true },
                email: { type: 'string', format: 'email', maxLength: 254 },
              },
            },
          },
        },
      },
      responses: {
        200: {
          description:
            'Correction saved. Retry delivery if emailVerificationSent is false.',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'emailVerificationSent'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  emailVerificationSent: { type: 'boolean' },
                },
              },
            },
          },
        },
        400: {
          description:
            'VALIDATION_ERROR: check the email address and try again',
        },
        401: { description: 'UNAUTHORIZED' },
        403: {
          description: 'Account not eligible or EMAIL_VERIFICATION_LOCKED',
        },
        409: {
          description: 'EMAIL_ALREADY_VERIFIED or EMAIL_CHANGED',
        },
        429: {
          description:
            'EMAIL_VERIFICATION_RATE_LIMITED: try again later. Use retryAfterSeconds when provided.',
        },
      },
    },
    post: {
      summary: 'Send a new e-mail confirmation code',
      description:
        'Sends a 6-digit code valid 10 minutes. The new code becomes valid, and the previous one stops working, only once the e-mail is accepted. A 202 means the sending service accepted the e-mail, not that it reached the inbox.',
      tags: ['Auth'],
      security: [{ bearerAuth: [] }],
      responses: {
        202: {
          description: 'E-mail accepted by the sending service',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  emailVerificationSent: { type: 'boolean', enum: [true] },
                },
              },
            },
          },
        },
        401: { description: 'UNAUTHORIZED' },
        403: {
          description:
            'ACCOUNT_NOT_ACTIVE, BIRTH_DATE_REQUIRED, ADULT_REQUIRED, or EMAIL_VERIFICATION_LOCKED',
        },
        409: { description: 'EMAIL_ALREADY_VERIFIED or EMAIL_CHANGED' },
        429: {
          description:
            'EMAIL_VERIFICATION_RATE_LIMITED: try again later. Use retryAfterSeconds when provided.',
        },
        503: { description: 'EMAIL_SERVICE_UNAVAILABLE: try again later' },
      },
    },
  },
  '/api/auth/email-verification/verify': {
    post: {
      summary: 'Confirm the e-mail address with the 6-digit code',
      description:
        'Checks the last code sent to the signed-in account. A code sent to a previous address never confirms the current one. The app then reads the new state from GET /api/auth/me.',
      tags: ['Auth'],
      security: [{ bearerAuth: [] }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['code'],
              properties: {
                code: {
                  type: 'string',
                  pattern: '^\\d{6}$',
                  example: '048213',
                },
              },
            },
          },
        },
      },
      responses: {
        200: {
          description: 'Address confirmed',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  emailVerified: { type: 'boolean', enum: [true] },
                },
              },
            },
          },
        },
        400: {
          description:
            'VALIDATION_ERROR (not 6 digits), EMAIL_REQUIRED, or EMAIL_VERIFICATION_CODE_INVALID',
        },
        401: { description: 'UNAUTHORIZED' },
        403: {
          description:
            'ACCOUNT_NOT_ACTIVE, BIRTH_DATE_REQUIRED or ADULT_REQUIRED',
        },
        409: { description: 'EMAIL_ALREADY_VERIFIED' },
        410: {
          description: 'EMAIL_VERIFICATION_CODE_EXPIRED: request a new code.',
        },
      },
    },
  },
};

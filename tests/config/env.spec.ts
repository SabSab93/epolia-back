// Keep the local .env from supplying values that a test deliberately omits.
jest.mock('dotenv/config', () => ({}));

const originalEnv = process.env;
const validJwtSecret = '0123456789abcdef0123456789abcdef';
const testCa = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----';

function loadConfig() {
  return (require('@/config/env') as typeof import('@/config/env')).config;
}

describe('Environment configuration', () => {
  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv };
    delete process.env.NODE_ENV;
    delete process.env.JWT_SECRET;
    delete process.env.CORS_ORIGIN;
    delete process.env.PORT;
    delete process.env.TRUST_PROXY;
    delete process.env.DATABASE_SSL_CA;
    delete process.env.STUDENT_VERIFICATION_REVIEWER_IDS;
  });

  afterEach(() => {
    process.env = originalEnv;
    jest.resetModules();
  });

  it.each(['', 'prod', 'Production', 'staging'])(
    'rejects an invalid NODE_ENV: %j',
    (value) => {
      process.env.NODE_ENV = value;

      expect(loadConfig).toThrow(
        'NODE_ENV must be development, test or production',
      );
    },
  );

  it.each(['development', 'test', 'production'])(
    'accepts NODE_ENV=%s',
    (value) => {
      process.env.NODE_ENV = value;
      process.env.JWT_SECRET = validJwtSecret;
      process.env.CORS_ORIGIN = 'https://epolia.fr';
      process.env.TRUST_PROXY = '1';
      process.env.DATABASE_SSL_CA = testCa;
      process.env.DATABASE_URL =
        'postgresql://user:pass@db.example.test/epolia';

      expect(loadConfig().nodeEnv).toBe(value);
    },
  );

  it.each([undefined, '', '   '])(
    'requires JWT_SECRET outside tests: %j',
    (value) => {
      if (value !== undefined) process.env.JWT_SECRET = value;

      expect(loadConfig).toThrow('JWT_SECRET is required');
    },
  );

  it('uses a built-in secret in tests only', () => {
    process.env.NODE_ENV = 'test';

    expect(loadConfig().jwtSecret).toBe('test-secret-not-for-real-use');
  });

  it('keeps local defaults when optional variables are absent', () => {
    process.env.JWT_SECRET = 'change-me-in-local-env';

    expect(loadConfig()).toMatchObject({
      nodeEnv: 'development',
      corsOrigin: true,
      trustProxy: 0,
    });
  });

  it.each(['-1', '1.5', 'yes', '11'])(
    'rejects an invalid TRUST_PROXY: %j',
    (value) => {
      process.env.JWT_SECRET = 'change-me-in-local-env';
      process.env.TRUST_PROXY = value;

      expect(loadConfig).toThrow('TRUST_PROXY must be a number of proxies');
    },
  );

  it('reads the number of trusted proxies', () => {
    process.env.JWT_SECRET = 'change-me-in-local-env';
    process.env.TRUST_PROXY = ' 2 ';

    expect(loadConfig().trustProxy).toBe(2);
  });

  it('accepts the usual local development configuration', () => {
    process.env.NODE_ENV = 'development';
    process.env.JWT_SECRET = 'change-me-in-local-env';
    process.env.CORS_ORIGIN = 'http://localhost:3000, http://localhost:8081';

    expect(loadConfig()).toMatchObject({
      nodeEnv: 'development',
      jwtSecret: 'change-me-in-local-env',
      corsOrigin: ['http://localhost:3000', 'http://localhost:8081'],
    });
  });

  it('continues to allow a wildcard in development', () => {
    process.env.NODE_ENV = 'development';
    process.env.JWT_SECRET = 'change-me-in-local-env';
    process.env.CORS_ORIGIN = '*';

    expect(loadConfig().corsOrigin).toBe(true);
  });

  it('uses an empty student verification reviewer list by default', () => {
    process.env.NODE_ENV = 'test';

    expect(loadConfig().studentVerificationReviewerIds.size).toBe(0);
  });

  it('reads a comma-separated list of reviewer UUIDs', () => {
    process.env.NODE_ENV = 'test';
    const first = '2a5a079d-85b3-4ee7-a8c0-8ff4dea0de5a';
    const second = '24ae36d6-79fa-40d1-859f-4e8d6a4ff927';
    process.env.STUDENT_VERIFICATION_REVIEWER_IDS = ` ${first.toUpperCase()}, ${second}, ${first} `;

    expect(loadConfig().studentVerificationReviewerIds).toEqual(
      new Set([first, second]),
    );
  });

  it('rejects invalid reviewer entries', () => {
    process.env.NODE_ENV = 'test';
    process.env.STUDENT_VERIFICATION_REVIEWER_IDS = 'admin@example.test';

    expect(loadConfig).toThrow(
      'STUDENT_VERIFICATION_REVIEWER_IDS must contain only user UUIDs',
    );
  });

  describe('Production', () => {
    beforeEach(() => {
      process.env.NODE_ENV = 'production';
      process.env.JWT_SECRET = validJwtSecret;
      process.env.CORS_ORIGIN = 'https://epolia.fr';
      process.env.TRUST_PROXY = '1';
      process.env.DATABASE_SSL_CA = testCa;
      process.env.DATABASE_URL =
        'postgresql://user:pass@db.example.test/epolia';
    });

    it.each([undefined, '', '  '])('requires DATABASE_URL: %j', (value) => {
      if (value === undefined) {
        delete process.env.DATABASE_URL;
      } else {
        process.env.DATABASE_URL = value;
      }

      expect(loadConfig).toThrow('DATABASE_URL is required in production');
    });

    it.each([undefined, '', 'not-a-certificate'])(
      'requires the database certificate: %j',
      (value) => {
        if (value === undefined) {
          delete process.env.DATABASE_SSL_CA;
        } else {
          process.env.DATABASE_SSL_CA = value;
        }

        expect(loadConfig).toThrow(
          'DATABASE_SSL_CA must contain a PEM certificate in production',
        );
      },
    );

    it('reads the database certificate', () => {
      expect(loadConfig().databaseSslCa).toBe(testCa);
    });

    it.each([undefined, '', '  '])('requires TRUST_PROXY: %j', (value) => {
      if (value === undefined) {
        delete process.env.TRUST_PROXY;
      } else {
        process.env.TRUST_PROXY = value;
      }

      expect(loadConfig).toThrow('TRUST_PROXY must be set in production');
    });

    it('rejects the built-in test secret', () => {
      process.env.JWT_SECRET = 'test-secret-not-for-real-use';

      expect(loadConfig).toThrow(
        'JWT_SECRET must contain at least 32 characters',
      );
    });

    it.each([
      undefined,
      '',
      ' '.repeat(32),
      'secret',
      'a'.repeat(31),
      ` ${'a'.repeat(31)} `,
      'dev-secret-change-me',
      'change-me-in-local-env',
    ])('rejects an invalid JWT_SECRET: %j', (value) => {
      if (value === undefined) {
        delete process.env.JWT_SECRET;
      } else {
        process.env.JWT_SECRET = value;
      }

      expect(loadConfig).toThrow(
        'JWT_SECRET must contain at least 32 characters',
      );
    });

    it('accepts a JWT_SECRET of exactly 32 characters', () => {
      expect(loadConfig().jwtSecret).toBe(validJwtSecret);
    });

    it.each([undefined, '', '   ', ' , , ', '*', 'https://epolia.fr, *'])(
      'rejects an invalid CORS_ORIGIN: %j',
      (value) => {
        if (value === undefined) {
          delete process.env.CORS_ORIGIN;
        } else {
          process.env.CORS_ORIGIN = value;
        }

        expect(loadConfig).toThrow(
          'CORS_ORIGIN must be restricted in production',
        );
      },
    );

    it('accepts a single CORS origin', () => {
      process.env.CORS_ORIGIN = ' https://epolia.fr ';

      expect(loadConfig().corsOrigin).toBe('https://epolia.fr');
    });

    it('accepts multiple CORS origins and cleans empty entries', () => {
      process.env.CORS_ORIGIN =
        ' https://epolia.fr, , https://admin.epolia.fr, ';

      expect(loadConfig().corsOrigin).toEqual([
        'https://epolia.fr',
        'https://admin.epolia.fr',
      ]);
    });
  });
});

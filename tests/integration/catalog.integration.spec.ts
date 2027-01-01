import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import {
  AccountStatus,
  PricingType,
  ProfileStatus,
  UserRole,
  VerificationStatus,
} from '@prisma/client';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { config } from '@/config/env';
import { errorHandler } from '@/middlewares/error.middleware';
import { prisma } from '@/prisma/client';
import {
  chooseOnboardingService,
  fillPublicationTexts,
  confirmedEducation,
  removeOnboardingCatalogs,
} from '@root/tests/integration/publication-requirements';
import { studentEducationsRouter } from '@/modules/students/educations/student-educations.routes';
import { studentProfilesRouter } from '@/modules/students/student-profiles.routes';
import { certificateRenewalDates } from '@/modules/students/verifications/student-verification-validity';
import { studentSpecialtiesRouter } from '@/modules/students/specialties/student-specialties.routes';
import { educationDirectoryRouter } from '@/modules/catalog/education-directory.routes';
import { studyFieldsRouter } from '@/modules/catalog/study-fields.routes';
import {
  lockStudentProfile,
  removeIneligibleSpecialties,
} from '@/modules/students/eligibility';
import {
  importCatalog,
  validateCatalog,
  validateActiveCatalog,
  readActiveCatalog,
} from '@root/prisma/catalog';

jest.mock('@/prisma/client', () =>
  jest.requireActual('@root/tests/integration/test-database'),
);

const databaseTests = process.env.CATALOG_TEST_DATABASE_URL
  ? describe
  : describe.skip;
const catalog = validateCatalog({
  version: 2,
  domains: [
    { label: 'Test Web', specialties: ['Site vitrine', 'Application web'] },
    {
      label: 'Test Soutien',
      specialties: [
        'Maths primaire',
        'Maths college',
        'Physique-chimie',
        'Anglais',
      ],
    },
  ],
  studyFields: [
    {
      label: 'Test Developpement',
      allowedSpecialties: [{ domain: 'Test Web', specialty: 'Site vitrine' }],
    },
    {
      label: 'Test Mathematiques',
      allowedSpecialties: [
        { domain: 'Test Soutien', specialty: 'Maths primaire' },
      ],
    },
    {
      label: 'Test Physique',
      allowedSpecialties: [
        { domain: 'Test Soutien', specialty: 'Physique-chimie' },
      ],
    },
    { label: 'Test Marketing', allowedSpecialties: [] },
    {
      label: 'Test Langues',
      allowedSpecialties: [{ domain: 'Test Soutien', specialty: 'Anglais' }],
    },
    {
      label: 'Test Web secondaire',
      allowedSpecialties: [{ domain: 'Test Web', specialty: 'Site vitrine' }],
    },
  ],
});

databaseTests(
  'Catalog and eligibility with PostgreSQL (isolated test database)',
  () => {
    const app = express();
    app.use(express.json());
    app.use(
      '/api',
      studyFieldsRouter,
      educationDirectoryRouter,
      studentEducationsRouter,
      studentSpecialtiesRouter,
      studentProfilesRouter,
    );
    app.use(errorHandler);
    let studentId: string;
    let token: string;
    const domains = new Map<string, string>();
    const specialties = new Map<string, string>();
    const fields = new Map<string, string>();

    beforeAll(async () => {
      await importCatalog(prisma, catalog);
      for (const row of await prisma.domain.findMany())
        domains.set(row.label, row.id);
      for (const row of await prisma.specialty.findMany({
        where: {
          domainId: {
            in: catalog.domains.map((domain) => domains.get(domain.label)!),
          },
        },
      }))
        specialties.set(row.label, row.id);
      for (const row of await prisma.studyField.findMany())
        fields.set(row.label, row.id);
    });

    beforeEach(async () => {
      studentId = randomUUID();
      await prisma.user.create({
        data: {
          id: studentId,
          emailVerifiedAt: new Date(),
          birthDate: new Date('2000-01-01'),
          roles: {
            create: [{ role: UserRole.STUDENT }, { role: UserRole.CUSTOMER }],
          },
          studentProfile: { create: { domainId: domains.get('Test Web')! } },
        },
      });
      token = jwt.sign(
        { sub: studentId, roles: [UserRole.STUDENT, UserRole.CUSTOMER] },
        config.jwtSecret,
      );
    });

    afterAll(async () => {
      jest.restoreAllMocks();
      await removeOnboardingCatalogs();
      await prisma.$disconnect();
    });

    function today() {
      const now = new Date();
      return new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
      );
    }

    function relativeDay(days: number) {
      const date = today();
      date.setUTCDate(date.getUTCDate() + days);
      return date;
    }

    async function education(
      field?: string,
      dates: { startDate: Date | null; endDate: Date | null } = {
        startDate: relativeDay(-30),
        endDate: relativeDay(30),
      },
    ) {
      return prisma.studentEducation.create({
        data: {
          studentId,
          title: 'Declared education',
          ...dates,
          studyFieldId: field ? fields.get(field) : null,
        },
      });
    }

    function addSpecialty(label: string) {
      return request(app)
        .post('/api/student-specialties')
        .set('Authorization', `Bearer ${token}`)
        .send({
          specialtyId: specialties.get(label),
          pricingType: PricingType.HOURLY,
          priceCents: 2500,
        });
    }

    async function principalDomain(label: string) {
      await prisma.studentProfile.update({
        where: { userId: studentId },
        data: { domainId: domains.get(label)! },
      });
    }

    it('preserves historical data across the additive migration', async () => {
      const legacyId = '10000000-0000-4000-8000-000000000001';
      expect(
        await prisma.studentEducation.findUnique({
          where: { id: '10000000-0000-4000-8000-000000000005' },
        }),
      ).toMatchObject({
        studentId: legacyId,
        title: 'Legacy education',
        school: 'Legacy school',
        studyFieldId: null,
      });
      expect(
        await prisma.studentSpecialty.findFirst({
          where: { studentId: legacyId },
        }),
      ).toMatchObject({ priceCents: 1450, pricingType: PricingType.HOURLY });
      expect(
        await prisma.missionItem.findUnique({
          where: { id: '10000000-0000-4000-8000-000000000007' },
        }),
      ).toMatchObject({
        specialtyLabel: 'Contractual snapshot',
        unitPriceCents: 1450,
      });
    });

    it('replays the seed without duplicates or changed UUIDs, including existing normalized labels', async () => {
      const snapshot = async () => ({
        domains: await prisma.domain.findMany({
          select: { id: true, label: true },
          orderBy: { id: 'asc' },
        }),
        specialties: await prisma.specialty.findMany({
          select: { id: true, label: true, domainId: true },
          orderBy: { id: 'asc' },
        }),
        fields: await prisma.studyField.findMany({ orderBy: { id: 'asc' } }),
        links: await prisma.studyFieldSpecialty.findMany({
          orderBy: [{ studyFieldId: 'asc' }, { specialtyId: 'asc' }],
        }),
      });
      const before = await snapshot();
      await importCatalog(prisma, catalog);
      await importCatalog(
        prisma,
        validateCatalog({
          ...catalog,
          domains: catalog.domains.map((domain) => ({
            label: domain.label.toUpperCase(),
            specialties: domain.specialties.map((label) => label.toLowerCase()),
          })),
          studyFields: catalog.studyFields.map((field) => ({
            ...field,
            label: field.label.toLowerCase(),
          })),
        }),
      );
      expect(await snapshot()).toEqual(before);
    });

    it('lists official study fields publicly', async () => {
      const response = await request(app).get('/api/study-fields');
      expect(response.status).toBe(200);
      expect(response.body).toEqual(
        expect.arrayContaining([
          { id: fields.get('Test Developpement'), label: 'Test Developpement' },
        ]),
      );
    });

    it('allows Site vitrine for a linked developer and rejects an unlinked specialty in the same domain', async () => {
      await education('Test Developpement');
      expect((await addSpecialty('Site vitrine')).status).toBe(201);
      const rejected = await addSpecialty('Application web');
      expect(rejected.status).toBe(403);
      expect(rejected.body.code).toBe('SPECIALTY_NOT_ELIGIBLE');
    });

    it('resumes private studies before choosing a domain and attaching a specialty', async () => {
      await prisma.studentProfile.delete({ where: { userId: studentId } });
      const authorization = `Bearer ${token}`;
      const createDraft = () =>
        request(app)
          .post('/api/student-profiles')
          .set('Authorization', authorization)
          .send({});
      const draft = await createDraft();
      expect(draft.status).toBe(201);
      expect(draft.body).toMatchObject({
        domainId: null,
        status: ProfileStatus.DRAFT,
      });
      expect((await createDraft()).status).toBe(409);

      const education = await request(app)
        .post('/api/student-educations')
        .set('Authorization', authorization)
        .send({
          title: 'BUT Informatique',
          studyFieldId: fields.get('Test Developpement'),
          startDate: relativeDay(-30).toISOString().slice(0, 10),
          endDate: relativeDay(30).toISOString().slice(0, 10),
        });
      expect(education.status).toBe(201);
      const profile = await request(app)
        .get('/api/student-profiles/me')
        .set('Authorization', authorization);
      expect(profile.body).toMatchObject({
        domainId: null,
        status: ProfileStatus.DRAFT,
      });
      const studies = await request(app)
        .get('/api/student-educations/me')
        .set('Authorization', authorization);
      expect(studies.body).toMatchObject([
        { id: education.body.id, title: 'BUT Informatique' },
      ]);
      expect(
        (await request(app).get(`/api/users/${studentId}/student-profile`))
          .status,
      ).toBe(404);
      const suggestions = await request(app)
        .get('/api/student-specialties/eligible')
        .set('Authorization', authorization);
      expect(suggestions.body).toMatchObject([
        {
          id: specialties.get('Site vitrine'),
          domainId: domains.get('Test Web'),
        },
      ]);
      expect((await addSpecialty('Site vitrine')).body.code).toBe(
        'DOMAIN_REQUIRED',
      );

      const completed = await request(app)
        .patch('/api/student-profiles/me')
        .set('Authorization', authorization)
        .send({ domainId: domains.get('Test Web') });
      expect(completed.status).toBe(200);
      expect(completed.body).toMatchObject({
        domainId: domains.get('Test Web'),
        status: ProfileStatus.DRAFT,
      });
      expect((await addSpecialty('Site vitrine')).status).toBe(201);
    });

    it('distinguishes homonymous campuses and every offer, even with identical attendance details', async () => {
      const key = randomUUID().replaceAll('-', '');
      const first = await prisma.educationDirectoryCampus.create({
        data: {
          id: 'a' + key,
          label: 'École test',
          city: 'Grenoble',
          inGrenobleArea: true,
          address: '4 rue des Écoles',
          searchKey: key,
          offers: {
            create: [
              ['AF.1', '1 an · temps plein'],
              ['AF.2', '2 ans · temps plein'],
              ['AF.3', '2 ans · temps plein'],
            ].map(([ref, detail]) => ({
              id: 'a' + key + ':' + ref,
              label: 'Même cursus',
              detail,
            })),
          },
        },
      });
      const second = await prisma.educationDirectoryCampus.create({
        data: {
          id: 'b' + key,
          label: first.label,
          city: first.city,
          inGrenobleArea: true,
          address: '8 rue des Arts',
          searchKey: key,
        },
      });
      try {
        const campuses = await request(app)
          .get('/api/education-catalog/campuses')
          .query({ q: key })
          .expect(200);
        expect(
          campuses.body.map((campus: { address: string }) => campus.address),
        ).toEqual([first.address, second.address]);
        const offers = await request(app)
          .get('/api/education-catalog/campuses/' + first.id + '/offers')
          .expect(200);
        expect(
          offers.body.map((offer: { detail: string }) => offer.detail),
        ).toEqual([
          '1 an · temps plein',
          '2 ans · temps plein · Réf. AF.2',
          '2 ans · temps plein · Réf. AF.3',
        ]);
        const service = await request(app)
          .get('/api/education-catalog/campuses/' + second.id + '/offers')
          .expect(200);
        expect(service.body).toEqual([]);
      } finally {
        await prisma.educationDirectoryCampus.deleteMany({
          where: { id: { in: [first.id, second.id] } },
        });
      }
    });

    it('restricts direct offer IDs to the local area and preserves existing student snapshots', async () => {
      const key = randomUUID().replaceAll('-', '');
      const outside = await prisma.educationDirectoryCampus.create({
        data: {
          id: 'outside' + key,
          label: 'École hors territoire',
          city: 'Fontaine',
          searchKey: key,
          offers: {
            create: { id: 'offsite' + key, label: 'Cursus hors territoire' },
          },
        },
      });
      const offerId = 'offsite' + key;
      const auth = 'Bearer ' + token;
      try {
        await request(app)
          .get('/api/education-catalog/campuses')
          .query({ q: key })
          .expect(200, []);
        await request(app)
          .get('/api/education-catalog/campuses/' + outside.id + '/offers')
          .expect(404);
        await request(app)
          .get('/api/education-catalog/offers/' + offerId + '/candidates')
          .expect(404);
        const create = (body: object) =>
          request(app)
            .post('/api/student-educations')
            .set('Authorization', auth)
            .send(body);
        await create({ catalogOfferId: offerId }).expect(404);
        const manual = await create({
          catalogOfferId: null,
          title: 'Formation hors catalogue',
        }).expect(201);
        expect(manual.body.studyFieldId).toBeNull();
        await request(app)
          .patch('/api/student-educations/' + manual.body.id)
          .set('Authorization', auth)
          .send({ catalogOfferId: offerId })
          .expect(404);

        const past = await prisma.studentEducation.create({
          data: {
            source: 'CATALOG',
            catalogCampusId: outside.id,
            catalogOfferId: offerId,
            studentId,
            title: 'Ancien cursus',
            school: outside.label,
          },
        });
        const resumed = await request(app)
          .get('/api/student-educations/me')
          .set('Authorization', auth)
          .expect(200);
        expect(resumed.body).toContainEqual(
          expect.objectContaining({
            id: past.id,
            title: past.title,
            school: outside.label,
          }),
        );
        await request(app)
          .patch('/api/student-educations/' + past.id)
          .set('Authorization', auth)
          .send({ endDate: '2028-06-30' })
          .expect(200);
      } finally {
        await prisma.educationDirectoryCampus.delete({
          where: { id: outside.id },
        });
      }
    });

    it('lists the 106 non-Cesu candidates and filters them for an interior design course', async () => {
      const base = '/api/education-catalog/';
      const catalog = await request(app)
        .get(base + 'candidates')
        .expect(200);
      const references = catalog.body.map(
        (entry: { reference: number }) => entry.reference,
      );
      expect(references).toEqual(
        Array.from({ length: 106 }, (_, index) => 101 + index),
      );
      for (const entry of catalog.body) {
        expect(Object.keys(entry).sort()).toEqual([
          'description',
          'domainId',
          'family',
          'id',
          'label',
          'otherStudyDomain',
          'reference',
          'studyDomain',
          'trainingExamples',
        ]);
      }
      expect(catalog.body[0]).toMatchObject({
        id: 'hors-cesu-101',
        domainId: 'catalogue:decoration-interieure',
        label: 'Conseil en décoration intérieure',
        studyDomain: 'Architecture et design d’espace',
        otherStudyDomain: null,
        trainingExamples: expect.stringContaining('DN MADE'),
        description: expect.stringContaining('Exclure plans techniques'),
      });
      expect(catalog.body).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: 'hors-cesu-166',
            family: 'Sites web et publication en ligne',
            domainId: 'catalogue:Web et projets numériques personnels',
          }),
          expect.objectContaining({
            id: 'hors-cesu-180',
            family: 'Organisation et événements privés',
            domainId: 'catalogue:Organisation et événements privés',
          }),
          expect.objectContaining({
            id: 'hors-cesu-199',
            family: 'Création numérique et 3D',
            domainId: 'catalogue:creation-numerique-3d',
          }),
        ]),
      );
      const offerId = 'ENS.14777:AF.130823';
      const design = await request(app)
        .get(base + 'offers/' + offerId + '/candidates')
        .expect(200);
      expect(design.body.offerId).toBe(offerId);
      expect(design.body.candidates).toEqual(
        catalog.body
          .filter((entry: { reference: number }) =>
            [101, 102, 103, 104, 174].includes(entry.reference),
          )
          .map(
            ({
              id,
              label,
              description,
            }: {
              id: string;
              label: string;
              description: string;
            }) => ({ id, label, description }),
          ),
      );
    });

    it.each([
      ['ENS.1343:AF.103675', [110]],
      ['ENS.19105:AF.52695', [166, 180]],
      ['ENS.19105:AF.87381', [161, 162, 163, 164, 167]],
      ['ENS.23533:AF.133640:full-stack', [161, 162, 163, 164, 167]],
    ] as const)(
      'preserves candidate references for the catalog offer %s',
      async (offerId, references) => {
        const result = await request(app)
          .get('/api/education-catalog/offers/' + offerId + '/candidates')
          .expect(200);
        expect(
          result.body.candidates.map(({ id }: { id: string }) => id),
        ).toEqual(references.map((reference) => 'hors-cesu-' + reference));
      },
    );

    it('saves a specific catalog offer without opening specialties, including on later PATCHes', async () => {
      const campusId = 'ENS.23533';
      const generalId = campusId + ':AF.133640';
      const offerId = generalId + ':full-stack';
      const campus = await prisma.educationDirectoryCampus.findUniqueOrThrow({
        where: { id: campusId },
      });
      const auth = 'Bearer ' + token;
      const key = randomUUID();
      const create = () =>
        request(app)
          .post('/api/student-educations')
          .set('Authorization', auth)
          .set('Idempotency-Key', key)
          .send({
            catalogOfferId: offerId,
            startDate: relativeDay(-5).toISOString().slice(0, 10),
            endDate: relativeDay(5).toISOString().slice(0, 10),
          });
      const preview = await request(app)
        .get('/api/education-catalog/offers/' + offerId + '/candidates')
        .expect(200);
      expect(
        preview.body.candidates.map(
          (candidate: { id: string }) => candidate.id,
        ),
      ).toEqual([
        'hors-cesu-161',
        'hors-cesu-162',
        'hors-cesu-163',
        'hors-cesu-164',
        'hors-cesu-167',
      ]);
      const general = await request(app)
        .get('/api/education-catalog/offers/' + generalId + '/candidates')
        .expect(200);
      expect(general.body.candidates).toEqual([]);
      const created = await create();
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({
        source: 'CATALOG',
        catalogOfferId: offerId,
        catalogCampusId: campus.id,
        title: 'MBA Développeur Full-stack',
        school: campus.label,
        studyFieldId: null,
      });
      const edit = (fields: object) =>
        request(app)
          .patch('/api/student-educations/' + created.body.id)
          .set('Authorization', auth)
          .send(fields);
      await edit({ studyFieldId: fields.get('Test Developpement') }).expect(
        400,
      );
      await edit({ title: 'Other diploma' }).expect(400);
      await edit({ catalogOfferId: 'unknown-replacement' }).expect(404);
      const eligibility = await request(app)
        .get('/api/student-specialties/eligible')
        .set('Authorization', auth)
        .expect(200);
      expect(eligibility.body).toEqual([]);
      expect((await addSpecialty('Site vitrine')).body.code).toBe(
        'SPECIALTY_NOT_ELIGIBLE',
      );

      expect((await create()).body.id).toBe(created.body.id);
      const resumed = await request(app)
        .get('/api/student-educations/me')
        .set('Authorization', auth)
        .expect(200);
      expect(resumed.body[0]).toMatchObject({
        catalogOfferId: offerId,
        title: created.body.title,
        school: campus.label,
      });
      await edit({ endDate: null }).expect(200);
      await edit({ catalogOfferId: offerId, endDate: null }).expect(200);
      const manual = await edit({
        catalogOfferId: null,
        title: 'Autre formation',
      }).expect(200);
      expect(manual.body).toMatchObject({
        source: 'MANUAL',
        catalogOfferId: null,
        catalogCampusId: null,
        studyFieldId: null,
        school: null,
        level: null,
      });
      await edit({ studyFieldId: fields.get('Test Developpement') }).expect(
        400,
      );
    });

    it('preserves snapshots, date edits and idempotent retries for a retired offer', async () => {
      const offer = await prisma.educationDirectoryOffer.create({
        data: {
          id: 'retired-' + randomUUID(),
          label: 'Formation à retirer',
          campusId: 'ENS.23533',
        },
      });
      const auth = 'Bearer ' + token;
      const key = randomUUID();
      const create = () =>
        request(app)
          .post('/api/student-educations')
          .set('Authorization', auth)
          .set('Idempotency-Key', key)
          .send({ catalogOfferId: offer.id });
      const declaration = await create().expect(201);
      await prisma.educationDirectoryOffer.delete({ where: { id: offer.id } });
      expect((await create().expect(200)).body.id).toBe(declaration.body.id);
      const edit = await request(app)
        .patch('/api/student-educations/' + declaration.body.id)
        .set('Authorization', auth)
        .send({ catalogOfferId: offer.id, endDate: '2028-01-01' })
        .expect(200);
      expect(edit.body).toMatchObject({
        title: offer.label,
        endDate: '2028-01-01',
        catalogOfferId: offer.id,
        studyFieldId: null,
      });
    });

    it('keeps a free declaration unlinked and revokes old offerings on conversion', async () => {
      const auth = 'Bearer ' + token;
      const create = (data: object) =>
        request(app)
          .post('/api/student-educations')
          .set('Authorization', auth)
          .send(data);
      await create({
        catalogOfferId: null,
        title: 'Training',
        studyFieldId: fields.get('Test Developpement'),
      }).expect(400);
      await create({ catalogOfferId: 'missing-offer' }).expect(404);
      const manual = await create({
        catalogOfferId: null,
        title: 'New training',
        school: 'My campus',
      }).expect(201);
      expect(manual.body).toMatchObject({
        source: 'MANUAL',
        studyFieldId: null,
      });
      const row = await education('Test Developpement');
      expect((await addSpecialty('Site vitrine')).status).toBe(201);
      await request(app)
        .patch('/api/student-educations/' + row.id)
        .set('Authorization', auth)
        .send({ catalogOfferId: null, title: 'Free declaration' })
        .expect(200);
      expect(
        (
          await request(app)
            .get('/api/student-specialties/me')
            .set('Authorization', auth)
        ).body,
      ).toEqual([]);
    });

    it('replays the same creation key and refuses a second active education', async () => {
      const key = randomUUID();
      const authorization = `Bearer ${token}`;
      const addEducation = (idempotencyKey: string) =>
        request(app)
          .post('/api/student-educations')
          .set('Authorization', authorization)
          .set('Idempotency-Key', idempotencyKey)
          .send({ title: 'BUT Informatique' });

      expect((await addEducation('invalid')).status).toBe(400);
      const responses = await Promise.all([
        addEducation(key),
        addEducation(key),
      ]);
      expect(responses.map(({ status }) => status).sort()).toEqual([200, 201]);
      const id = responses[0]!.body.id;
      expect(responses[1]!.body).toEqual(responses[0]!.body);
      expect(responses[0]!.body).not.toHaveProperty('creationKey');

      const another = await addEducation(randomUUID());
      expect(another.status).toBe(409);
      expect(another.body.code).toBe('EDUCATION_LIMIT_REACHED');

      const list = await request(app)
        .get('/api/student-educations/me')
        .set('Authorization', authorization);
      expect(list.status).toBe(200);
      expect(
        list.body.map((education: { id: string }) => education.id),
      ).toEqual([id]);
    });

    it.each([
      ['past', -30, -1],
      ['future', 1, 30],
      ['missing dates', null, null],
      ['missing start', null, 30],
      ['missing end', -30, null],
    ] as const)(
      'grants no rights for %s education',
      async (_label, start, end) => {
        await education('Test Developpement', {
          startDate: start === null ? null : relativeDay(start),
          endDate: end === null ? null : relativeDay(end),
        });
        const list = await request(app)
          .get('/api/student-specialties/eligible')
          .set('Authorization', `Bearer ${token}`);
        expect(list.status).toBe(200);
        expect(list.body).toEqual([]);
        expect((await addSpecialty('Site vitrine')).status).toBe(403);
      },
    );

    it('accepts the start and end civil dates inclusively', async () => {
      await education('Test Developpement', {
        startDate: today(),
        endDate: today(),
      });
      const list = await request(app)
        .get('/api/student-specialties/eligible')
        .set('Authorization', `Bearer ${token}`);
      expect(list.body.map((row: { label: string }) => row.label)).toEqual([
        'Site vitrine',
      ]);
      expect((await addSpecialty('Site vitrine')).status).toBe(201);
    });

    async function visibleProfile(withCatalog = true) {
      const validUntil = relativeDay(30);
      await prisma.studentVerification.create({
        data: {
          studentId,
          status: VerificationStatus.APPROVED,
          ...(withCatalog && (await confirmedEducation(studentId))),
          validFrom: relativeDay(-30),
          validUntil,
          ...certificateRenewalDates(validUntil),
          schoolDocumentStorageKey: 'test-only-proof',
        },
      });
      await fillPublicationTexts(studentId);
      await prisma.studentProfile.update({
        where: { userId: studentId },
        data: { status: ProfileStatus.VISIBLE },
      });
    }

    it('hides a published profile when the student role is removed', async () => {
      await chooseOnboardingService(studentId);
      await visibleProfile();
      const path = `/api/users/${studentId}/student-profile`;
      await request(app).get(path).expect(200);
      await prisma.userRoleAssignment.delete({
        where: { userId_role: { userId: studentId, role: UserRole.STUDENT } },
      });
      await request(app).get(path).expect(404);
    });

    it.each([
      AccountStatus.ACTIVE,
      AccountStatus.SUSPENDED,
      AccountStatus.DELETED,
    ])(
      'checks account status in anonymous profile reads: %s',
      async (status) => {
        await chooseOnboardingService(studentId);
        await visibleProfile();
        await prisma.user.update({
          where: { id: studentId },
          data: { status },
        });
        const response = await request(app).get(
          `/api/users/${studentId}/student-profile`,
        );
        expect(response.status).toBe(
          status === AccountStatus.ACTIVE ? 200 : 404,
        );
        if (status !== AccountStatus.ACTIVE)
          expect(response.body.code).toBe('STUDENT_PROFILE_NOT_FOUND');
      },
    );

    it('expires rights at the next UTC date without an education PATCH', async () => {
      const end = today();
      const row = await education('Test Developpement', {
        startDate: relativeDay(-30),
        endDate: end,
      });
      expect((await addSpecialty('Site vitrine')).status).toBe(201);
      // The public profile follows the service chosen in the onboarding.
      await chooseOnboardingService(studentId, {
        startDate: relativeDay(-30),
        endDate: end,
      });
      await visibleProfile();
      expect(
        (await request(app).get(`/api/users/${studentId}/student-profile`))
          .status,
      ).toBe(200);
      jest.useFakeTimers({
        doNotFake: [
          'hrtime',
          'performance',
          'nextTick',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setTimeout',
          'clearTimeout',
          'setInterval',
          'clearInterval',
        ],
      });
      try {
        jest.setSystemTime(new Date(end.getTime() + 86400000));
        // Renew the session at the simulated date: test eligibility, not JWT expiry.
        token = jwt.sign(
          { sub: studentId, roles: [UserRole.STUDENT, UserRole.CUSTOMER] },
          config.jwtSecret,
        );
        const list = await request(app)
          .get('/api/student-specialties/eligible')
          .set('Authorization', `Bearer ${token}`);
        expect(list.status).toBe(200);
        expect(list.body).toEqual([]);
        const price = await request(app)
          .patch(`/api/student-specialties/${specialties.get('Site vitrine')}`)
          .set('Authorization', `Bearer ${token}`)
          .send({ priceCents: 3000 });
        expect(price.status).toBe(403);
        expect(
          (await request(app).get(`/api/users/${studentId}/student-profile`))
            .status,
        ).toBe(404);
        expect(
          await prisma.studentEducation.findUnique({ where: { id: row.id } }),
        ).toEqual(row);
        expect(
          await prisma.studentSpecialty.findFirst({ where: { studentId } }),
        ).toMatchObject({ priceCents: 2500 });
      } finally {
        jest.useRealTimers();
      }
    });

    it('removes offerings after changing current education to future dates', async () => {
      const row = await education('Test Developpement');
      expect((await addSpecialty('Site vitrine')).status).toBe(201);
      await visibleProfile(false);
      const response = await request(app)
        .patch(`/api/student-educations/${row.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          startDate: relativeDay(1).toISOString().slice(0, 10),
          endDate: relativeDay(30).toISOString().slice(0, 10),
        });
      expect(response.status).toBe(200);
      expect(
        await prisma.studentSpecialty.count({ where: { studentId } }),
      ).toBe(0);
      expect(
        await prisma.studentProfile.findUnique({
          where: { userId: studentId },
        }),
      ).toMatchObject({ status: ProfileStatus.DRAFT });
    });

    it('rejects physics for a developer even with a compatible principal domain', async () => {
      await education('Test Developpement');
      await principalDomain('Test Soutien');
      expect((await addSpecialty('Physique-chimie')).status).toBe(403);
    });

    it('rejects English for marketing until a relevant second education is linked', async () => {
      await principalDomain('Test Soutien');
      await education('Test Marketing');
      expect((await addSpecialty('Anglais')).status).toBe(403);
      await education('Test Langues');
      expect((await addSpecialty('Anglais')).status).toBe(201);
    });

    it('opens only the precise mathematics specialty', async () => {
      await principalDomain('Test Soutien');
      await education('Test Mathematiques');
      expect((await addSpecialty('Maths primaire')).status).toBe(201);
      expect((await addSpecialty('Maths college')).status).toBe(403);
    });

    it('lists the exact union for two educations, without duplicates or opening a full domain', async () => {
      await principalDomain('Test Soutien');
      await education('Test Mathematiques');
      await education('Test Mathematiques');
      await education('Test Physique');
      const response = await request(app)
        .get('/api/student-specialties/eligible')
        .set('Authorization', `Bearer ${token}`);
      expect(response.status).toBe(200);
      expect(
        response.body
          .map((specialty: { label: string }) => specialty.label)
          .sort(),
      ).toEqual(['Maths primaire', 'Physique-chimie']);
    });

    it('grants no specialties for an education with no study field or for no education', async () => {
      expect((await addSpecialty('Site vitrine')).status).toBe(403);
      await education();
      const response = await request(app)
        .get('/api/student-specialties/eligible')
        .set('Authorization', `Bearer ${token}`);
      expect(response.body).toEqual([]);
      expect((await addSpecialty('Site vitrine')).status).toBe(403);
    });

    it('rejects an eligible specialty outside the principal domain', async () => {
      await education('Test Mathematiques');
      const response = await addSpecialty('Maths primaire');
      expect(response.status).toBe(400);
      expect(response.body.code).toBe('SPECIALTY_DOMAIN_MISMATCH');
    });

    it.each([
      { title: 'Maths', school: 'École\u0000 de Lyon' },
      { catalogOfferId: 'offre\u00001' },
    ])('rejects NUL in an education %j', async (input) => {
      const { body } = await request(app)
        .post('/api/student-educations')
        .set('Authorization', 'Bearer ' + token)
        .send(input)
        .expect(400);
      expect(body.code).toBe('VALIDATION_ERROR');
    });

    it('refuses an education title longer than 150 characters', async () => {
      const response = await request(app)
        .post('/api/student-educations')
        .set('Authorization', `Bearer ${token}`)
        .send({ title: 'a'.repeat(151) });
      expect(response.status).toBe(400);
      expect(response.body.message).toBe(
        'title must be at most 150 characters',
      );
    });

    it('refuses a 21st education', async () => {
      await prisma.studentEducation.createMany({
        data: Array.from({ length: 20 }, (_, index) => ({
          studentId,
          title: `Education ${index}`,
        })),
      });
      const response = await request(app)
        .post('/api/student-educations')
        .set('Authorization', `Bearer ${token}`)
        .send({ title: 'One too many' });
      expect(response.status).toBe(409);
      expect(response.body.code).toBe('EDUCATION_LIMIT_REACHED');
      expect(
        await prisma.studentEducation.count({ where: { studentId } }),
      ).toBe(20);
    });

    it('declares and reads education fields without allowing a supplied studentId to change ownership', async () => {
      const response = await request(app)
        .post('/api/student-educations')
        .set('Authorization', `Bearer ${token}`)
        .send({
          studentId: randomUUID(),
          title: ' Licence informatique ',
          school: ' School ',
          level: 'BAC+3',
          startDate: '2025-09-01',
          studyFieldId: fields.get('Test Developpement'),
        });
      expect(response.status).toBe(201);
      expect(response.body).toMatchObject({
        studentId,
        title: 'Licence informatique',
        school: 'School',
        level: 'BAC+3',
        startDate: '2025-09-01',
        endDate: null,
      });
      const list = await request(app)
        .get('/api/student-educations/me')
        .set('Authorization', `Bearer ${token}`);
      expect(list.body).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: response.body.id,
            studyFieldId: fields.get('Test Developpement'),
            startDate: '2025-09-01',
            endDate: null,
          }),
        ]),
      );
      const { startDate, endDate } = list.body.find(
        (row: { id: string }) => row.id === response.body.id,
      );
      const updated = await request(app)
        .patch(`/api/student-educations/${response.body.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ startDate, endDate });
      expect(updated.status).toBe(200);
      expect(updated.body).toMatchObject({
        startDate: '2025-09-01',
        endDate: null,
      });
    });

    it('preserves legacy education lists by start date with pagination', async () => {
      const authorization = `Bearer ${token}`;
      for (const [title, startDate] of [
        ['Without dates', null],
        ['Oldest', '2022-09-01'],
        ['Latest', '2025-09-01'],
      ]) {
        await prisma.studentEducation.create({
          data: {
            studentId,
            title: title!,
            startDate: startDate ? new Date(startDate) : null,
          },
        });
      }

      const list = (query = '') =>
        request(app)
          .get(`/api/student-educations/me${query}`)
          .set('Authorization', authorization);
      expect(
        (await list()).body.map((row: { title: string }) => row.title),
      ).toEqual(['Latest', 'Oldest', 'Without dates']);
      const page = await list('?limit=1&offset=1');
      expect(page.status).toBe(200);
      expect(page.body).toMatchObject([
        { title: 'Oldest', startDate: '2022-09-01' },
      ]);
      for (const query of [
        '?limit=0',
        '?limit=101',
        '?offset=-1',
        '?limit=1&limit=2',
      ]) {
        expect((await list(query)).status).toBe(400);
      }
    });

    it('rejects unknown study fields and invalid dates', async () => {
      const unknown = await request(app)
        .post('/api/student-educations')
        .set('Authorization', `Bearer ${token}`)
        .send({ title: 'Education', studyFieldId: randomUUID() });
      expect(unknown.status).toBe(404);
      for (const dates of [
        { startDate: '2025-02-30' },
        { startDate: '2025-09-01', endDate: '2024-01-01' },
      ]) {
        const response = await request(app)
          .post('/api/student-educations')
          .set('Authorization', `Bearer ${token}`)
          .send({ title: 'Education', ...dates });
        expect(response.status).toBe(400);
      }
      expect(
        await prisma.studentEducation.count({ where: { studentId } }),
      ).toBe(0);
    });

    it('removes ineligible offerings after education change and resets a visible profile to draft', async () => {
      const row = await education('Test Developpement');
      await addSpecialty('Site vitrine');
      await prisma.studentProfile.update({
        where: { userId: studentId },
        data: { status: ProfileStatus.VISIBLE },
      });
      const response = await request(app)
        .patch(`/api/student-educations/${row.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ studyFieldId: fields.get('Test Marketing') });
      expect(response.status).toBe(200);
      expect(
        await prisma.studentSpecialty.count({ where: { studentId } }),
      ).toBe(0);
      expect(
        await prisma.studentProfile.findUnique({
          where: { userId: studentId },
        }),
      ).toMatchObject({ status: ProfileStatus.DRAFT });
    });

    it('keeps a specialty while another education still grants it', async () => {
      const first = await education('Test Developpement');
      await education('Test Web secondaire');
      await addSpecialty('Site vitrine');
      const response = await request(app)
        .delete(`/api/student-educations/${first.id}`)
        .set('Authorization', `Bearer ${token}`);
      expect(response.status).toBe(204);
      expect(
        await prisma.studentSpecialty.count({ where: { studentId } }),
      ).toBe(1);
    });

    it('preserves mission snapshots when deleting the last eligible education', async () => {
      const row = await education('Test Developpement');
      await addSpecialty('Site vitrine');
      const customer = await prisma.user.create({
        data: {
          emailVerifiedAt: new Date(),
          birthDate: new Date('2000-01-01'),
        },
      });
      const mission = await prisma.mission.create({
        data: {
          customerUserId: customer.id,
          studentId,
          description: 'Historical contract',
          items: {
            create: {
              specialtyId: specialties.get('Site vitrine')!,
              specialtyLabel: 'Signed label',
              pricingType: PricingType.FIXED,
              unitPriceCents: 4000,
            },
          },
        },
        include: { items: true },
      });
      const response = await request(app)
        .delete(`/api/student-educations/${row.id}`)
        .set('Authorization', `Bearer ${token}`);
      expect(response.status).toBe(204);
      expect(
        await prisma.studentSpecialty.count({ where: { studentId } }),
      ).toBe(0);
      expect(
        await prisma.mission.findUnique({
          where: { id: mission.id },
          include: { items: true },
        }),
      ).toEqual(mission);
    });

    it('rejects another student education and customer-only access', async () => {
      const foreign = await prisma.studentEducation.findFirst({
        where: { studentId: '10000000-0000-4000-8000-000000000001' },
      });
      for (const method of ['patch', 'delete'] as const) {
        const response = await request(app)
          [method](`/api/student-educations/${foreign!.id}`)
          .set('Authorization', `Bearer ${token}`)
          .send({ studyFieldId: fields.get('Test Developpement') });
        expect(response.status).toBe(404);
      }
      await prisma.userRoleAssignment.delete({
        where: { userId_role: { userId: studentId, role: UserRole.STUDENT } },
      });
      const response = await request(app)
        .get('/api/student-educations/me')
        .set('Authorization', `Bearer ${token}`);
      expect(response.status).toBe(403);
    });

    it('serializes duplicate concurrent specialty creation', async () => {
      await education('Test Developpement');
      const responses = await Promise.all([
        addSpecialty('Site vitrine'),
        addSpecialty('Site vitrine'),
      ]);
      expect(responses.map((response) => response.status).sort()).toEqual([
        201, 409,
      ]);
      expect(
        await prisma.studentSpecialty.count({ where: { studentId } }),
      ).toBe(1);
    });

    it('removes eligibility when an education is explicitly unlinked', async () => {
      const row = await education('Test Developpement');
      await addSpecialty('Site vitrine');
      const response = await request(app)
        .patch(`/api/student-educations/${row.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ studyFieldId: null });
      expect(response.status).toBe(200);
      expect(response.body.studyFieldId).toBeNull();
      expect(
        await prisma.studentSpecialty.count({ where: { studentId } }),
      ).toBe(0);
    });

    it('keeps an education and its tariff when an unknown replacement study field is rejected', async () => {
      const row = await education('Test Developpement');
      await addSpecialty('Site vitrine');
      const response = await request(app)
        .patch(`/api/student-educations/${row.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ studyFieldId: randomUUID() });
      expect(response.status).toBe(404);
      expect(
        await prisma.studentEducation.findUnique({ where: { id: row.id } }),
      ).toEqual(row);
      expect(
        await prisma.studentSpecialty.findFirst({ where: { studentId } }),
      ).toMatchObject({ priceCents: 2500 });
    });

    it('validates date order against unchanged education dates during a partial update', async () => {
      const row = await prisma.studentEducation.create({
        data: {
          studentId,
          title: 'Education',
          startDate: new Date('2025-09-01'),
          endDate: new Date('2026-06-30'),
        },
      });
      const response = await request(app)
        .patch(`/api/student-educations/${row.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ startDate: '2027-09-01' });
      expect(response.status).toBe(400);
      expect(
        await prisma.studentEducation.findUnique({ where: { id: row.id } }),
      ).toEqual(row);
    });

    it('removes incompatible associations on principal domain change without changing historical missions', async () => {
      await education('Test Developpement');
      await addSpecialty('Site vitrine');
      const before = await prisma.missionItem.findMany({
        orderBy: { id: 'asc' },
      });
      const response = await request(app)
        .patch('/api/student-profiles/me')
        .set('Authorization', `Bearer ${token}`)
        .send({ domainId: domains.get('Test Soutien') });
      expect(response.status).toBe(200);
      expect(
        await prisma.studentSpecialty.count({ where: { studentId } }),
      ).toBe(0);
      expect(
        await prisma.missionItem.findMany({ orderBy: { id: 'asc' } }),
      ).toEqual(before);
    });

    it('imports an empty approved catalog without changing existing rows', async () => {
      const counts = async () =>
        Promise.all([
          prisma.domain.count(),
          prisma.specialty.count(),
          prisma.studyField.count(),
          prisma.studyFieldSpecialty.count(),
          prisma.studentEducation.count(),
          prisma.studentSpecialty.count(),
          prisma.missionItem.count(),
        ]);
      const before = await counts();
      await importCatalog(
        prisma,
        validateCatalog({ version: 2, domains: [], studyFields: [] }),
      );
      expect(await counts()).toEqual(before);
    });

    it('waits for a concurrent education removal before checking eligibility', async () => {
      const row = await education('Test Developpement');
      let signalLocked!: () => void;
      let release!: () => void;
      const locked = new Promise<void>((resolve) => {
        signalLocked = resolve;
      });
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const removing = prisma.$transaction(
        async (tx) => {
          const profile = await lockStudentProfile(tx, studentId);
          await tx.studentEducation.delete({ where: { id: row.id } });
          await removeIneligibleSpecialties(tx, studentId, profile.domainId);
          signalLocked();
          await released;
        },
        { timeout: 10000 },
      );
      await locked;
      const adding = addSpecialty('Site vitrine').then((response) => response);
      try {
        let waiting = false;
        for (let attempt = 0; attempt < 50 && !waiting; attempt++) {
          const rows = await prisma.$queryRaw<{ waiting: boolean }[]>`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'
              AND query ILIKE '%student_profiles%FOR UPDATE%'
          ) AS waiting
        `;
          waiting = rows[0].waiting;
          if (!waiting) await new Promise((resolve) => setTimeout(resolve, 20));
        }
        expect(waiting).toBe(true);
      } finally {
        release();
        await removing;
      }
      expect((await adding).status).toBe(403);
      expect(
        await prisma.studentSpecialty.count({ where: { studentId } }),
      ).toBe(0);
    });

    function activeCatalog() {
      const specialtyId = randomUUID();
      return validateActiveCatalog({
        version: 3,
        domains: [
          {
            id: randomUUID(),
            label: `V3 domain ${randomUUID()}`,
            specialties: [{ id: specialtyId, label: 'Initial specialty' }],
          },
        ],
        studyFields: [
          {
            id: randomUUID(),
            label: `V3 study field ${randomUUID()}`,
            allowedSpecialtyIds: [specialtyId],
          },
        ],
      });
    }

    async function catalogCounts() {
      return Promise.all([
        prisma.domain.count(),
        prisma.specialty.count(),
        prisma.studyField.count(),
        prisma.studyFieldSpecialty.count(),
        prisma.studentSpecialty.count(),
        prisma.missionItem.count(),
      ]);
    }

    it('previews an import without creating any rows, then imports and replays it', async () => {
      const input = activeCatalog();
      const before = await catalogCounts();
      const preview = await importCatalog(prisma, input, { dryRun: true });
      expect(preview.conflicts).toEqual([]);
      expect(preview.changes.map((change) => change.action)).toEqual([
        'create',
        'create',
        'create',
      ]);
      expect(preview.links[0].action).toBe('create');
      expect(await catalogCounts()).toEqual(before);
      await importCatalog(prisma, input);
      const imported = await catalogCounts();
      const replay = await importCatalog(prisma, input);
      expect(
        replay.changes.every((change) => change.action === 'unchanged'),
      ).toBe(true);
      expect(
        replay.links.every((change) => change.action === 'unchanged'),
      ).toBe(true);
      expect(await catalogCounts()).toEqual(imported);
    });

    it('renames entries without losing profile, education, offer, eligibility or mission references', async () => {
      const input = activeCatalog();
      await importCatalog(prisma, input);
      const domain = input.domains[0];
      const specialty = domain.specialties[0];
      const field = input.studyFields[0];
      await prisma.studentProfile.update({
        where: { userId: studentId },
        data: { domainId: domain.id },
      });
      const education = await prisma.studentEducation.create({
        data: {
          studentId,
          title: 'Current education',
          studyFieldId: field.id,
          startDate: relativeDay(-30),
          endDate: relativeDay(30),
        },
      });
      const offer = await request(app)
        .post('/api/student-specialties')
        .set('Authorization', `Bearer ${token}`)
        .send({
          specialtyId: specialty.id,
          pricingType: 'HOURLY',
          priceCents: 2500,
        });
      expect(offer.status).toBe(201);
      const customer = await prisma.user.create({
        data: {
          emailVerifiedAt: new Date(),
          birthDate: new Date('2000-01-01'),
        },
      });
      const mission = await prisma.mission.create({
        data: {
          customerUserId: customer.id,
          studentId,
          description: 'Contract before rename',
          items: {
            create: {
              specialtyId: specialty.id,
              specialtyLabel: specialty.label,
              pricingType: 'HOURLY',
              unitPriceCents: 2500,
            },
          },
        },
        include: { items: true },
      });
      const counts = await catalogCounts();
      const renamed = structuredClone(input);
      renamed.domains[0].label += ' renamed';
      renamed.domains[0].specialties[0].label = 'Renamed specialty';
      renamed.studyFields[0].label += ' renamed';
      const preview = await importCatalog(prisma, renamed, { dryRun: true });
      expect(
        preview.changes.every((change) => change.action === 'rename'),
      ).toBe(true);
      expect(
        await prisma.specialty.findUnique({ where: { id: specialty.id } }),
      ).toMatchObject({ label: specialty.label });
      await importCatalog(prisma, renamed);
      expect(await catalogCounts()).toEqual(counts);
      expect(
        await prisma.studentProfile.findUnique({
          where: { userId: studentId },
        }),
      ).toMatchObject({ domainId: domain.id });
      expect(
        await prisma.studentEducation.findUnique({
          where: { id: education.id },
        }),
      ).toEqual(education);
      expect(
        await prisma.studentSpecialty.findFirst({ where: { studentId } }),
      ).toMatchObject({ specialtyId: specialty.id, priceCents: 2500 });
      expect(
        await prisma.mission.findUnique({
          where: { id: mission.id },
          include: { items: true },
        }),
      ).toEqual(mission);
      const eligible = await request(app)
        .get('/api/student-specialties/eligible')
        .set('Authorization', `Bearer ${token}`);
      expect(eligible.status).toBe(200);
      expect(eligible.body).toEqual([
        expect.objectContaining({
          id: specialty.id,
          label: 'Renamed specialty',
        }),
      ]);
    });

    it('reports conflicting identities without changing existing UUIDs or writing partial data', async () => {
      const input = activeCatalog();
      await importCatalog(prisma, input);
      const conflicting = structuredClone(input);
      conflicting.domains[0].id = randomUUID();
      const before = await catalogCounts();
      const preview = await importCatalog(prisma, conflicting, {
        dryRun: true,
      });
      expect(preview.conflicts.join(' ')).toContain(input.domains[0].id);
      await expect(importCatalog(prisma, conflicting)).rejects.toThrow(
        /conflicts/,
      );
      expect(await catalogCounts()).toEqual(before);
      expect(
        await prisma.domain.findUnique({ where: { id: input.domains[0].id } }),
      ).not.toBeNull();
    });

    it('does not implicitly move an existing specialty to another domain', async () => {
      const input = activeCatalog();
      await importCatalog(prisma, input);
      const moved = structuredClone(input);
      moved.domains[0].id = randomUUID();
      moved.domains[0].label += ' other';
      await expect(importCatalog(prisma, moved)).rejects.toThrow(
        /domain changes/,
      );
      expect(
        await prisma.domain.findUnique({ where: { id: moved.domains[0].id } }),
      ).toBeNull();
    });

    it('preserves omitted entries and links rather than treating a file change as revocation', async () => {
      const input = activeCatalog();
      await importCatalog(prisma, input);
      const before = await catalogCounts();
      const removed = structuredClone(input);
      removed.studyFields[0].allowedSpecialtyIds = [];
      await importCatalog(prisma, removed);
      await importCatalog(prisma, { version: 3, domains: [], studyFields: [] });
      expect(await catalogCounts()).toEqual(before);
    });

    it('rolls back earlier writes if creating a correspondence fails', async () => {
      const input = activeCatalog();
      const failing = prisma.$extends({
        query: {
          studyFieldSpecialty: {
            create() {
              throw new Error('Simulated correspondence failure');
            },
          },
        },
      });
      const before = await catalogCounts();
      await expect(
        importCatalog(failing as unknown as typeof prisma, input),
      ).rejects.toThrow('Simulated correspondence failure');
      expect(await catalogCounts()).toEqual(before);
    });

    it('imports the corrected full catalog and exposes only same-domain approved math specialties', async () => {
      const input = readActiveCatalog(
        join(__dirname, '../../prisma/catalog/approved.json'),
      );
      const preview = await importCatalog(prisma, input, { dryRun: true });
      expect(preview.conflicts).toEqual([]);
      const count = input.domains.reduce(
        (sum, domain) => sum + domain.specialties.length + 1,
        input.studyFields.length,
      );
      expect(preview.changes).toHaveLength(count);
      expect(preview.links).toHaveLength(
        input.studyFields.reduce(
          (sum, field) => sum + field.allowedSpecialtyIds.length,
          0,
        ),
      );
      await importCatalog(prisma, input);
      const field = input.studyFields.find(
        (field) => field.label === 'Mathématiques et statistiques',
      )!;
      const domain = input.domains.find(
        (domain) => domain.label === 'Soutien scolaire lycée et supérieur',
      )!;
      await prisma.studentProfile.update({
        where: { userId: studentId },
        data: { domainId: domain.id },
      });
      await prisma.studentEducation.create({
        data: {
          studentId,
          title: 'Mathématiques',
          studyFieldId: field.id,
          startDate: relativeDay(-30),
          endDate: relativeDay(30),
        },
      });
      const list = await request(app)
        .get('/api/student-specialties/eligible')
        .set('Authorization', `Bearer ${token}`);
      expect(list.status).toBe(200);
      expect(
        list.body.map((row: { label: string }) => row.label).sort(),
      ).toEqual(['Mathématiques lycée', 'Statistiques']);
      const replay = await importCatalog(prisma, input);
      expect(
        replay.changes.every((change) => change.action === 'unchanged'),
      ).toBe(true);
      expect(
        replay.links.every((change) => change.action === 'unchanged'),
      ).toBe(true);
    });

    it('reports new study-field specialty links in the CLI dry-run without writing them', async () => {
      const input = readActiveCatalog(
        join(__dirname, '../../prisma/catalog/approved.json'),
      );
      await importCatalog(prisma, input);
      const field = input.studyFields.find(
        (field) => field.allowedSpecialtyIds.length > 0,
      )!;
      const specialtyId = field.allowedSpecialtyIds[0];
      const specialty = input.domains
        .flatMap((domain) => domain.specialties)
        .find((specialty) => specialty.id === specialtyId)!;
      const key = { studyFieldId: field.id, specialtyId };
      const run = promisify(execFile);
      async function preview() {
        const { stdout } = await run(
          process.execPath,
          [
            '-r',
            'ts-node/register',
            '-r',
            'tsconfig-paths/register',
            'prisma/seed-catalog.ts',
            '--dry-run',
          ],
          {
            cwd: join(__dirname, '../..'),
            env: {
              ...process.env,
              DATABASE_URL: process.env.CATALOG_TEST_DATABASE_URL,
              DIRECT_URL: process.env.CATALOG_TEST_DATABASE_URL,
            },
          },
        );
        return JSON.parse(stdout);
      }
      await prisma.studyFieldSpecialty.delete({
        where: { studyFieldId_specialtyId: key },
      });
      try {
        const before = await catalogCounts();
        const report = await preview();
        expect(report.dryRun).toBe(true);
        expect(report.entries).toEqual({
          created: 0,
          renamed: 0,
          unchanged: input.domains.reduce(
            (count, domain) => count + 1 + domain.specialties.length,
            input.studyFields.length,
          ),
        });
        expect(report.changes).toEqual([]);
        expect(report.links.created).toBe(1);
        expect(report.createdLinks).toEqual([
          {
            ...key,
            studyFieldLabel: field.label,
            specialtyLabel: specialty.label,
          },
        ]);
        expect(report.conflicts).toEqual([]);
        expect(await catalogCounts()).toEqual(before);
        expect(
          await prisma.studyFieldSpecialty.findUnique({
            where: { studyFieldId_specialtyId: key },
          }),
        ).toBeNull();
      } finally {
        await prisma.studyFieldSpecialty.upsert({
          where: { studyFieldId_specialtyId: key },
          create: key,
          update: {},
        });
      }
      const before = await catalogCounts();
      const replay = await preview();
      expect(replay.createdLinks).toEqual([]);
      expect(replay.links.created).toBe(0);
      expect(replay.links.unchanged).toBe(
        input.studyFields.reduce(
          (count, field) => count + field.allowedSpecialtyIds.length,
          0,
        ),
      );
      expect(await catalogCounts()).toEqual(before);
    }, 20000);
  },
);

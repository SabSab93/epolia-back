import { randomUUID } from 'node:crypto';
import { PricingType, UserRole } from '@prisma/client';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { config } from '@/config/env';
import { errorHandler } from '@/middlewares/error.middleware';
import { adminPriceGuidesRouter } from '@/modules/catalog/admin-price-guides.routes';
import { educationDirectoryRouter } from '@/modules/catalog/education-directory.routes';
import { studentServiceChoicesRouter } from '@/modules/students/service-choices/student-service-choices.routes';
import { prisma } from '@/prisma/client';

jest.mock('@/prisma/client', () =>
  jest.requireActual('@root/tests/integration/test-database'),
);

const describeDatabase = process.env.CATALOG_TEST_DATABASE_URL
  ? describe
  : describe.skip;

describeDatabase('Student service pricing', () => {
  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    studentServiceChoicesRouter,
    adminPriceGuidesRouter,
    educationDirectoryRouter,
  );
  app.use(errorHandler);
  const selectionPath = '/api/student-service-selection/me';
  const pricesPath = '/api/student-service-prices/me';
  const guidePath = '/api/admin/service-price-guides/hors-cesu-192/FIXED';
  const photo = 'hors-cesu-192';
  const makeup = 'hors-cesu-110';

  async function account(role: UserRole) {
    const id = randomUUID();
    await prisma.user.create({
      data: {
        id,
        emailVerifiedAt: role === UserRole.ADMIN ? null : new Date(),
        birthDate: role === UserRole.ADMIN ? null : new Date('2000-01-01'),
        roles: { create: { role } },
        ...(role === UserRole.STUDENT
          ? { studentProfile: { create: {} } }
          : {}),
      },
    });
    return {
      id,
      token: jwt.sign({ sub: id, roles: [role] }, config.jwtSecret),
    };
  }

  function put(path: string, token: string) {
    return request(app)
      .put(path)
      .set('Authorization', 'Bearer ' + token);
  }

  function get(path: string, token: string) {
    return request(app)
      .get(path)
      .set('Authorization', 'Bearer ' + token);
  }

  async function linkTraining(studentId: string, references: number[]) {
    const offerId = randomUUID();
    await prisma.educationDirectoryCampus.create({
      data: {
        id: offerId,
        label: 'Test Campus',
        city: 'Grenoble',
        searchKey: 'test campus',
        inGrenobleArea: true,
        offers: { create: { id: offerId, label: 'Current test program' } },
      },
    });
    await prisma.offerServiceCandidate.createMany({
      data: references.map((serviceReference) => ({
        offerId,
        serviceReference,
      })),
    });
    await prisma.studentEducation.create({
      data: {
        studentId,
        source: 'CATALOG',
        catalogOfferId: offerId,
        catalogCampusId: offerId,
        title: 'Current test program',
        school: 'Test School',
        startDate: new Date('2020-01-01'),
      },
    });
    return offerId;
  }

  it('restores two domains, enforces the workbook bounds and lets an admin add a missing unit', async () => {
    const student = await account(UserRole.STUDENT);
    const other = await account(UserRole.STUDENT);
    const admin = await account(UserRole.ADMIN);
    const offerId = await linkTraining(student.id, [192, 110]);

    const prices = [
      { id: photo, pricingType: PricingType.HOURLY, priceCents: 2550 },
      { id: makeup, pricingType: PricingType.FIXED, priceCents: 5500 },
    ];

    try {
      const selected = await put(selectionPath, student.token)
        .send({ revision: '0', specialtyIds: [photo, makeup] })
        .expect(200);
      expect(selected.body.domains).toHaveLength(2);
      expect(selected.body.revision).toBe('1');
      await put(selectionPath, student.token)
        .send({ revision: '0', specialtyIds: [photo] })
        .expect(409);
      await put(selectionPath, student.token)
        .send({ revision: '1', specialtyIds: [photo, 'hors-cesu-121'] })
        .expect(403);
      await put(selectionPath, student.token)
        .send({ revision: '0', specialtyIds: [photo, makeup] })
        .expect(200);

      await put(pricesPath, student.token)
        .send({ prices: [prices[0], { ...prices[1], priceCents: 5499 }] })
        .expect(400);
      expect((await get(pricesPath, student.token).expect(200)).body).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: photo,
            priceCents: null,
            guides: [
              expect.objectContaining({
                pricingType: 'HOURLY',
                minCents: 2400,
                maxCents: 2700,
              }),
            ],
          }),
        ]),
      );
      await put(pricesPath, student.token).send({ prices }).expect(200);
      await put(pricesPath, other.token).send({ prices }).expect(404);
      await get(pricesPath, other.token).expect(200, []);

      await put(guidePath, student.token).send({ baseCents: 8000 }).expect(403);
      const invalid = await put(guidePath, admin.token)
        .send({ baseCents: 8000, area: 'Gren\u0000oble' })
        .expect(400);
      expect(invalid.body.code).toBe('VALIDATION_ERROR');
      await put(guidePath, admin.token)
        .send({ baseCents: 8000, area: 'Grenoble' })
        .expect(200);
      const restored = await get(pricesPath, student.token).expect(200);
      expect(restored.body).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            ...prices[0],
            guides: expect.arrayContaining([
              expect.objectContaining({
                pricingType: 'FIXED',
                minCents: 6500,
                maxCents: 7200,
              }),
            ]),
          }),
          expect.objectContaining(prices[1]),
        ]),
      );
      await put(selectionPath, student.token)
        .send({ revision: '1', specialtyIds: [makeup] })
        .expect(200);
      expect((await get(pricesPath, student.token).expect(200)).body).toEqual([
        expect.objectContaining(prices[1]),
      ]);
    } finally {
      await prisma.servicePriceGuide.deleteMany({
        where: { serviceReference: 192, pricingType: PricingType.FIXED },
      });
      await prisma.adminAuditLog.deleteMany({
        where: { adminUserId: admin.id },
      });
      await prisma.offerServiceCandidate.deleteMany({ where: { offerId } });
      await prisma.educationDirectoryCampus.deleteMany({
        where: { id: offerId },
      });
      await prisma.user.deleteMany({
        where: { id: { in: [student.id, other.id, admin.id] } },
      });
    }
  });

  it('keeps the group ID, selected service and saved price when a catalog family is renamed', async () => {
    const student = await account(UserRole.STUDENT);
    const offerId = await linkTraining(student.id, [110]);
    const familyKey = 'beaute-maquillage';
    const initialLabel = 'Beauté et maquillage';
    const domainId = 'catalogue:' + familyKey;
    const newLabel = 'Libellé de catalogue pour le test';
    const savedPrice = {
      id: makeup,
      pricingType: PricingType.FIXED,
      priceCents: 5500,
    };

    try {
      const initial = await put(selectionPath, student.token)
        .send({ revision: '0', specialtyIds: [makeup] })
        .expect(200);
      expect(initial.body.domains).toEqual([
        { id: domainId, label: initialLabel },
      ]);
      await put(pricesPath, student.token)
        .send({ prices: [savedPrice] })
        .expect(200);

      await prisma.nonCesuServiceCandidate.updateMany({
        where: { familyKey },
        data: { family: newLabel },
      });

      const catalog = await request(app)
        .get('/api/education-catalog/candidates')
        .expect(200);
      expect(catalog.body).toContainEqual(
        expect.objectContaining({ id: makeup, domainId, family: newLabel }),
      );
      const selection = await get(selectionPath, student.token).expect(200);
      const service = { id: makeup, domainId, domainLabel: newLabel };
      expect(selection.body).toMatchObject({
        revision: initial.body.revision,
        domains: [{ id: domainId, label: newLabel }],
        eligible: [service],
        selected: [service],
      });
      const prices = await get(pricesPath, student.token).expect(200);
      expect(prices.body).toEqual([
        expect.objectContaining({ ...service, ...savedPrice }),
      ]);
    } finally {
      await prisma.nonCesuServiceCandidate.updateMany({
        where: { familyKey, family: newLabel },
        data: { family: initialLabel },
      });
      await prisma.offerServiceCandidate.deleteMany({ where: { offerId } });
      await prisma.educationDirectoryCampus.delete({ where: { id: offerId } });
      await prisma.user.delete({ where: { id: student.id } });
    }
  });

  it('enforces the pilot ceilings separately from the workbook and preserves saved prices', async () => {
    const student = await account(UserRole.STUDENT);
    const admin = await account(UserRole.ADMIN);
    const offerId = await linkTraining(student.id, [159, 181]);
    const poster = { id: 'hors-cesu-159', pricingType: PricingType.FIXED };
    const resume = { id: 'hors-cesu-181', pricingType: PricingType.HOURLY };
    const posterGuidePath =
      '/api/admin/service-price-guides/hors-cesu-159/FIXED';

    try {
      await put(selectionPath, student.token)
        .send({ revision: '0', specialtyIds: [poster.id, resume.id] })
        .expect(200);
      const initial = (await get(pricesPath, student.token).expect(200)).body;
      expect(initial).toEqual([
        expect.objectContaining({
          id: poster.id,
          guides: [
            expect.objectContaining({
              baseCents: 12000,
              ceilingCents: 4000,
              minCents: 3600,
              maxCents: 4000,
              area: 'Lyon et métropole',
            }),
          ],
        }),
        expect.objectContaining({
          id: resume.id,
          guides: expect.arrayContaining([
            expect.objectContaining({
              pricingType: 'HOURLY',
              baseCents: 4000,
              ceilingCents: 3000,
              minCents: 2700,
              maxCents: 3000,
            }),
            expect.objectContaining({
              pricingType: 'FIXED',
              ceilingCents: null,
              minCents: 2100,
              maxCents: 2300,
            }),
          ]),
        }),
      ]);

      const save = (posterCents: number, resumeCents: number) =>
        put(pricesPath, student.token).send({
          prices: [
            { ...poster, priceCents: posterCents },
            { ...resume, priceCents: resumeCents },
          ],
        });
      await save(3599, 2700).expect(400);
      await save(4000, 3001).expect(400);
      const rejected = (await get(pricesPath, student.token).expect(200)).body;
      expect(rejected).toEqual(initial);
      await save(3600, 3000).expect(200);
      await save(4000, 2700).expect(200);

      await put(posterGuidePath, student.token)
        .send({ ceilingCents: 3955 })
        .expect(403);
      await put(posterGuidePath, admin.token)
        .send({ ceilingCents: 3955.5 })
        .expect(400);
      const updated = await put(posterGuidePath, admin.token)
        .send({ ceilingCents: 3955 })
        .expect(200);
      expect(updated.body).toMatchObject({
        ...initial[0].guides[0],
        ceilingCents: 3955,
        minCents: 3560,
        maxCents: 3955,
      });
      const historical = (await get(pricesPath, student.token).expect(200))
        .body;
      expect(historical[0].priceCents).toBe(4000);
      expect(historical[1].priceCents).toBe(2700);

      const cleared = await put(posterGuidePath, admin.token)
        .send({ ceilingCents: null })
        .expect(200);
      expect(cleared.body).toMatchObject({
        baseCents: 12000,
        ceilingCents: null,
        minCents: 9700,
        maxCents: 10800,
      });

      await prisma.educationDirectoryOffer.delete({ where: { id: offerId } });
      expect(
        (await get(selectionPath, student.token).expect(200)).body,
      ).toMatchObject({
        eligible: [],
        selected: [
          expect.objectContaining({ id: poster.id }),
          expect.objectContaining({ id: resume.id }),
        ],
      });
      await put(selectionPath, student.token)
        .send({ revision: '1', specialtyIds: [poster.id, resume.id] })
        .expect(403);
      await save(3600, 2700).expect(403);
      expect(
        (await get(pricesPath, student.token).expect(200)).body,
      ).toMatchObject([
        { id: poster.id, eligible: false, priceCents: 4000 },
        { id: resume.id, eligible: false, priceCents: 2700 },
      ]);
    } finally {
      await prisma.servicePriceGuide.update({
        where: {
          serviceReference_pricingType: {
            serviceReference: 159,
            pricingType: PricingType.FIXED,
          },
        },
        data: { ceilingCents: 4000 },
      });
      await prisma.adminAuditLog.deleteMany({
        where: { adminUserId: admin.id },
      });
      await prisma.offerServiceCandidate.deleteMany({ where: { offerId } });
      await prisma.educationDirectoryCampus.deleteMany({
        where: { id: offerId },
      });
      await prisma.user.deleteMany({
        where: { id: { in: [student.id, admin.id] } },
      });
    }
  });

  afterAll(() => prisma.$disconnect());
});

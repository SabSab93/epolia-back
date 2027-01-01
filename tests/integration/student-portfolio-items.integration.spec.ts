import { randomUUID } from 'node:crypto';
import { PricingType, UserRole } from '@prisma/client';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import app from '@/app';
import { config } from '@/config/env';
import { prisma } from '@/prisma/client';

jest.mock('@/prisma/client', () =>
  jest.requireActual('@root/tests/integration/test-database'),
);

const describeDatabase = process.env.CATALOG_TEST_DATABASE_URL
  ? describe
  : describe.skip;

const ownPath = '/api/student-portfolio-items/me';

describeDatabase('Student portfolio with PostgreSQL', () => {
  const accounts: string[] = [];

  // Every student offers the same specialty, taken from the catalog.
  async function createStudent(specialtyId: string) {
    const id = randomUUID();
    await prisma.user.create({
      data: {
        id,
        birthDate: new Date('2000-01-01'),
        emailVerifiedAt: new Date(),
        roles: { create: { role: UserRole.STUDENT } },
        studentProfile: {
          create: {
            specialties: {
              create: {
                specialtyId,
                pricingType: PricingType.HOURLY,
                priceCents: 2000,
              },
            },
          },
        },
      },
    });
    accounts.push(id);
    return (
      'Bearer ' +
      jwt.sign({ sub: id, roles: [UserRole.STUDENT] }, config.jwtSecret)
    );
  }

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: accounts } } });
    await prisma.$disconnect();
  });

  it('rejects NUL without storing a partial title or changing valid text', async () => {
    const { id: specialtyId } = await prisma.specialty.findFirstOrThrow({
      select: { id: true },
    });
    const owner = await createStudent(specialtyId);
    const add = (title: string) =>
      request(app)
        .post(ownPath)
        .set('Authorization', owner)
        .send({ specialtyId, title });

    const title = "Réparation d'un écran 🛠️\nÉtape A-B · 東京";
    await add(title).expect(201);
    const rejected = await add('a\u0000b');
    const items = await request(app)
      .get(ownPath)
      .set('Authorization', owner)
      .expect(200);
    expect(items.body).toEqual([expect.objectContaining({ title })]);
    expect(rejected.status).toBe(400);
    expect(rejected.body).toEqual({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'title must not contain NUL',
    });
  });

  it('lets the owner add, hide, describe, list and delete an item that another student cannot reach', async () => {
    const specialty = await prisma.specialty.findFirstOrThrow({
      select: { id: true, label: true },
    });
    const owner = await createStudent(specialty.id);
    const other = await createStudent(specialty.id);

    const created = await request(app)
      .post(ownPath)
      .set('Authorization', owner)
      .send({ specialtyId: specialty.id, title: 'Réparation d’un iMac' });
    expect(created.status).toBe(201);
    expect(created.body.specialty).toEqual(specialty);
    const itemPath = `/api/student-portfolio-items/${created.body.id}`;

    const hidden = await request(app)
      .patch(itemPath)
      .set('Authorization', owner)
      .send({ isVisible: false });
    expect(hidden.body.isVisible).toBe(false);

    const stepsPath = `${itemPath}/steps`;
    const steps = [
      { title: 'Trouver la panne', content: 'Test du disque' },
      { title: 'Remplacer la pièce', content: 'Pose d’un SSD' },
    ];
    await request(app)
      .put(stepsPath)
      .set('Authorization', owner)
      .send({ steps });
    const reordered = await request(app)
      .put(stepsPath)
      .set('Authorization', owner)
      .send({ steps: [steps[1], steps[0]] });
    expect(reordered.status).toBe(200);
    expect(reordered.body.steps).toEqual([
      { position: 1, ...steps[1] },
      { position: 2, ...steps[0] },
    ]);
    const othersSteps = await request(app)
      .put(stepsPath)
      .set('Authorization', other)
      .send({ steps: [] });
    expect(othersSteps.status).toBe(404);

    const owned = await request(app).get(ownPath).set('Authorization', owner);
    expect(owned.body).toEqual([
      expect.objectContaining({ id: created.body.id, isVisible: false }),
    ]);

    const othersList = await request(app)
      .get(ownPath)
      .set('Authorization', other);
    expect(othersList.body).toEqual([]);
    const othersChange = await request(app)
      .patch(itemPath)
      .set('Authorization', other)
      .send({ title: 'Volé' });
    const othersDelete = await request(app)
      .delete(itemPath)
      .set('Authorization', other);
    expect(othersChange.status).toBe(404);
    expect(othersDelete.status).toBe(404);

    const deleted = await request(app)
      .delete(itemPath)
      .set('Authorization', owner);
    expect(deleted.status).toBe(204);
    expect(
      await prisma.studentPortfolioItem.count({
        where: { id: created.body.id },
      }),
    ).toBe(0);
    // The steps go with the item.
    expect(
      await prisma.studentPortfolioStep.count({
        where: { portfolioItemId: created.body.id },
      }),
    ).toBe(0);
  });
});

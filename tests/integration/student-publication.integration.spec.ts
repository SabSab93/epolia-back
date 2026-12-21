import { confirmedEducation } from '@root/tests/integration/publication-requirements';
import { randomUUID } from 'node:crypto';
import { PricingType, UserRole, VerificationStatus } from '@prisma/client';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import app from '@/app';
import { config } from '@/config/env';
import { certificateRenewalDates } from '@/modules/students/verifications/student-verification-validity';
import { prisma } from '@/prisma/client';

jest.mock('@/prisma/client', () =>
  jest.requireActual('@root/tests/integration/test-database'),
);

const describeDatabase = process.env.CATALOG_TEST_DATABASE_URL
  ? describe
  : describe.skip;

const dayMs = 24 * 60 * 60 * 1000;

describeDatabase('Student profile publication with PostgreSQL', () => {
  const accounts: string[] = [];
  // Its own catalog entries, so the test does not depend on the imported one.
  const domainId = randomUUID();
  const specialtyId = randomUUID();
  const studyFieldId = randomUUID();
  // A catalog program that allows one "hors Cesu" service seeded by the migrations.
  const offerId = randomUUID();
  const serviceReference = 192;

  beforeAll(async () => {
    await prisma.domain.create({
      data: { id: domainId, label: `Test publication ${domainId}` },
    });
    await prisma.specialty.create({
      data: { id: specialtyId, domainId, label: 'Dépannage informatique' },
    });
    await prisma.studyField.create({
      data: {
        id: studyFieldId,
        label: `Test publication ${studyFieldId}`,
        specialties: { create: { specialtyId } },
      },
    });
    await prisma.educationDirectoryCampus.create({
      data: {
        id: offerId,
        label: 'Test publication campus',
        city: 'Grenoble',
        searchKey: `test publication ${offerId}`,
        inGrenobleArea: true,
        offers: {
          create: { id: offerId, label: 'Master 1 Génie informatique' },
        },
      },
    });
    await prisma.offerServiceCandidate.create({
      data: { offerId, serviceReference },
    });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: accounts } } });
    await prisma.offerServiceCandidate.deleteMany({ where: { offerId } });
    await prisma.educationDirectoryCampus.delete({ where: { id: offerId } });
    await prisma.studyFieldSpecialty.deleteMany({ where: { studyFieldId } });
    await prisma.studyField.delete({ where: { id: studyFieldId } });
    await prisma.specialty.delete({ where: { id: specialtyId } });
    await prisma.domain.delete({ where: { id: domainId } });
    await prisma.$disconnect();
  });

  // A student whose only missing piece is the school certificate: a current
  // catalog education that allows the priced service chosen in the onboarding.
  // The portfolio still refers to the former catalog's specialties.
  async function createStudentWithoutCertificate() {
    const id = randomUUID();
    await prisma.user.create({
      data: {
        id,
        birthDate: new Date('2000-01-01'),
        emailVerifiedAt: new Date(),
        roles: { create: { role: UserRole.STUDENT } },
        profile: {
          create: {
            firstName: 'Camille',
            lastName: 'Laurent',
            city: 'Grenoble',
          },
        },
        // No domain: the onboarding of the current catalog does not set one.
        studentProfile: {
          create: {
            description: 'Dépannage informatique à domicile.',
            travelRadiusKm: 10,
            educations: {
              create: {
                source: 'CATALOG',
                catalogOfferId: offerId,
                catalogCampusId: offerId,
                title: 'Master 1 Génie informatique',
                school: 'Test School',
                startDate: new Date(Date.now() - 100 * dayMs),
                endDate: new Date(Date.now() + 300 * dayMs),
              },
            },
            serviceChoices: {
              create: {
                serviceReference,
                pricingType: PricingType.HOURLY,
                priceCents: 1800,
              },
            },
            portfolioItems: {
              create: [
                {
                  specialtyId: specialtyId,
                  title: 'Réparation d’un iMac',
                },
                {
                  specialtyId: specialtyId,
                  title: 'Brouillon masqué',
                  isVisible: false,
                },
              ],
            },
          },
        },
      },
    });
    accounts.push(id);
    return {
      id,
      token:
        'Bearer ' +
        jwt.sign({ sub: id, roles: [UserRole.STUDENT] }, config.jwtSecret),
    };
  }

  it.each(['VISIBLE', 'SUSPENDED'] as const)(
    'rejects every automatic write after a draft becomes %s',
    async (status) => {
      const { id, token } = await createStudentWithoutCertificate();
      const profilePath = '/api/student-profiles/me';
      const initial = await request(app)
        .get(profilePath)
        .set('Authorization', token)
        .expect(200);
      expect(initial.body.status).toBe('DRAFT');
      await prisma.studentProfile.update({
        where: { userId: id },
        data: { status },
      });
      const writes = [
        request(app).patch(profilePath).send({ travelRadiusKm: 15 }),
        request(app).patch('/api/user-profiles/me').send({ city: 'Lyon' }),
        request(app).post('/api/student-educations').send({
          catalogOfferId: null,
          title: 'Master',
          school: 'School',
          startDate: '2025-01-01',
        }),
        request(app)
          .put('/api/student-service-selection/me')
          .send({ revision: '0', specialtyIds: [] }),
        request(app)
          .put('/api/student-service-prices/me')
          .send({
            prices: [
              { id: 'hors-cesu-192', pricingType: 'HOURLY', priceCents: 1900 },
            ],
          }),
      ];
      for (const write of writes) {
        const result = await write
          .set('Authorization', token)
          .set('If-Student-Draft', 'true')
          .expect(409);
        expect(result.body.code).toBe('STUDENT_PROFILE_NOT_DRAFT');
      }

      const profile = await prisma.studentProfile.findUniqueOrThrow({
        where: { userId: id },
        include: { educations: true, serviceChoices: true },
      });
      expect(profile.status).toBe(status);
      expect(profile.travelRadiusKm).toBe(10);
      expect(profile.educations).toHaveLength(1);
      expect(profile.serviceChoices).toMatchObject([{ priceCents: 1800 }]);
      expect(
        (await prisma.userProfile.findUniqueOrThrow({ where: { userId: id } }))
          .city,
      ).toBe('Grenoble');

      if (status === 'VISIBLE') {
        // Deliberate edits still use the standard authenticated endpoint.
        await request(app)
          .patch(profilePath)
          .set('Authorization', token)
          .send({ travelRadiusKm: 15 })
          .expect(200);
      }
    },
  );

  it('reports ended slots only to their owner without changing publication requirements', async () => {
    const owner = await createStudentWithoutCertificate();
    const other = await createStudentWithoutCertificate();
    const read = (token: string) =>
      request(app)
        .get('/api/student-profiles/me')
        .set('Authorization', token)
        .expect(200);
    const initial = await read(owner.token);
    expect(initial.body.hasPastAvailability).toBe(false);
    const startsAt = new Date(Date.now() + dayMs);
    await prisma.studentAvailability.create({
      data: {
        studentId: owner.id,
        startsAt,
        endsAt: new Date(startsAt.getTime() + 3600000),
      },
    });
    expect((await read(owner.token)).body.hasPastAvailability).toBe(false);
    await prisma.studentAvailability.create({
      data: {
        studentId: owner.id,
        startsAt: new Date(Date.now() - dayMs),
        endsAt: new Date(Date.now() - dayMs + 3600000),
      },
    });
    const after = await read(owner.token);
    expect(after.body.hasPastAvailability).toBe(true);
    expect(after.body).not.toHaveProperty('availabilities');
    expect(after.body.missing).toEqual(initial.body.missing);
    expect((await read(other.token)).body.hasPastAvailability).toBe(false);
  });

  it('allows automatic saves only with a valid draft precondition', async () => {
    const { token } = await createStudentWithoutCertificate();
    await request(app)
      .patch('/api/student-profiles/me')
      .set('Authorization', token)
      .set('If-Student-Draft', 'false')
      .send({ travelRadiusKm: 3 })
      .expect(400);
    const saved = await request(app)
      .patch('/api/student-profiles/me')
      .set('Authorization', token)
      .set('If-Student-Draft', 'true')
      .send({ travelRadiusKm: 5 })
      .expect(200);
    expect(saved.body).toMatchObject({ travelRadiusKm: 5, status: 'DRAFT' });
    const city = await request(app)
      .patch('/api/user-profiles/me')
      .set('Authorization', token)
      .set('If-Student-Draft', 'true')
      .send({ city: 'Annecy' })
      .expect(200);
    expect(city.body.city).toBe('Annecy');
  });

  const confirmedIdentity = {
    firstName: 'Camille',
    lastNameInitial: 'L',
    city: 'Grenoble',
    travelRadiusKm: 10,
  };

  async function completeStudent() {
    const student = await createStudentWithoutCertificate();
    const validUntil = new Date(Date.now() + 200 * dayMs);
    await prisma.studentVerification.create({
      data: {
        studentId: student.id,
        status: VerificationStatus.APPROVED,
        ...(await confirmedEducation(student.id)),
        validFrom: new Date(Date.now() - 30 * dayMs),
        validUntil,
        ...certificateRenewalDates(validUntil),
      },
    });
    const path = '/api/student-profiles/me';
    const publicPath = `/api/users/${student.id}/student-profile`;
    const auth = { Authorization: student.token };
    return {
      ...student,
      auth,
      path,
      publicPath,
      preview: () => request(app).get(path).set(auth).expect(200),
      publish: (publicIdentity: unknown) =>
        request(app)
          .post(path + '/publish')
          .set(auth)
          .send({ publicIdentity }),
      read: () => request(app).get(publicPath).expect(200),
    };
  }

  it('exposes only the confirmed projection until withdrawal, even across a shared-account edit', async () => {
    const student = await completeStudent();
    const { id, auth, path } = student;
    await prisma.userProfile.update({
      where: { userId: id },
      data: {
        city: 'Grenoble (38)',
        photoUrl: 'https://example.test/private.jpg',
        latitude: 45,
        longitude: 5,
      },
    });
    const preview = (await student.preview()).body.publicationPreview;
    expect(preview).toEqual(confirmedIdentity);
    await request(app).get(student.publicPath).expect(404);
    await student.publish(preview).expect(200);
    const visible = (await student.read()).body;
    expect(visible.publicIdentity).toEqual(confirmedIdentity);
    expect(Object.keys(visible).sort()).toEqual([
      'createdAt',
      'description',
      'domainId',
      'publicIdentity',
      'serviceSelectionRevision',
      'services',
      'status',
      'title',
      'updatedAt',
      'userId',
    ]);
    const other = await createStudentWithoutCertificate();
    await request(app)
      .get(`/api/users/${id}/profile`)
      .set('Authorization', other.token)
      .expect(404);
    const own = await request(app)
      .get('/api/user-profiles/me')
      .set(auth)
      .expect(200);
    expect(own.body.lastName).toBe('Laurent');
    expect((await student.preview()).body).not.toHaveProperty(
      'publicationPreview',
    );
    await request(app)
      .patch('/api/user-profiles/me')
      .set(auth)
      .send({ firstName: 'Alex', lastName: 'Évrard', city: 'Ajaccio (2A)' })
      .expect(200);
    await request(app)
      .patch(path)
      .set(auth)
      .send({ travelRadiusKm: 15 })
      .expect(200);
    expect((await student.read()).body.publicIdentity).toEqual(
      confirmedIdentity,
    );
    await request(app)
      .post(path + '/unpublish')
      .set(auth)
      .expect(200);
    await request(app).get(student.publicPath).expect(404);
    expect(
      await prisma.studentPublicIdentity.findUnique({
        where: { studentId: id },
      }),
    ).toBeNull();
    const latest = (await student.preview()).body.publicationPreview;
    expect(latest).toEqual({
      firstName: 'Alex',
      lastNameInitial: 'É',
      city: 'Ajaccio',
      travelRadiusKm: 15,
    });
    await student.publish(latest).expect(200);
    expect((await student.read()).body.publicIdentity).toEqual(latest);
    await request(app).delete('/api/user-profiles/me').set(auth).expect(204);
    expect(
      await prisma.studentPublicIdentity.findUnique({
        where: { studentId: id },
      }),
    ).toBeNull();
    await request(app).get(student.publicPath).expect(404);
  });

  it('refuses a stale or expanded confirmation and blocks free text even for older clients', async () => {
    const student = await completeStudent();
    const before = (await student.preview()).body.publicationPreview;
    const where = { userId: student.id };
    await prisma.userProfile.update({ where, data: { city: 'Lyon (69)' } });
    for (const identity of [
      before,
      { ...before, city: 'Lyon', lastName: 'Laurent' },
      null,
    ]) {
      const result = await student.publish(identity).expect(409);
      expect(result.body.code).toBe('PUBLIC_IDENTITY_CHANGED');
    }
    await prisma.userProfile.update({
      where,
      data: { city: '12 rue Exemple, Lyon (69)' },
    });
    const current = (await student.preview()).body;
    expect(current).not.toHaveProperty('publicationPreview');
    expect(current.missing).toEqual(['citySelection']);
    await request(app)
      .post(student.path + '/publish')
      .set(student.auth)
      .expect(409);
    await request(app).get(student.publicPath).expect(404);
    expect(
      await prisma.studentPublicIdentity.count({
        where: { studentId: student.id },
      }),
    ).toBe(0);
  });

  it('does not backfill existing publications, including on automatic recovery or a repeated publish', async () => {
    const student = await completeStudent();
    const where = { userId: student.id };
    await prisma.studentProfile.update({ where, data: { status: 'VISIBLE' } });
    await prisma.userProfile.update({ where, data: { city: 'legacy text' } });
    await student.publish(confirmedIdentity).expect(200);
    expect((await student.read()).body).not.toHaveProperty('publicIdentity');
    await prisma.userProfile.update({ where, data: { city: null } });
    await request(app).get(student.publicPath).expect(404);
    await prisma.userProfile.update({ where, data: { city: 'Grenoble' } });
    expect((await student.read()).body).not.toHaveProperty('publicIdentity');
  });

  it('deletes the snapshot on any return to draft before a legacy republication', async () => {
    const student = await completeStudent();
    await student.publish(confirmedIdentity).expect(200);
    await request(app)
      .patch(student.path)
      .set(student.auth)
      .send({ status: 'DRAFT' })
      .expect(200);
    await request(app)
      .post(student.path + '/publish')
      .set(student.auth)
      .expect(200);
    expect((await student.read()).body).not.toHaveProperty('publicIdentity');
  });

  it.each(['PENDING', 'REJECTED'] as const)(
    'blocks direct publication with only a %s certificate even when the enrollment matches',
    async (status) => {
      const { id, token } = await createStudentWithoutCertificate();
      const education = await prisma.studentEducation.findFirstOrThrow({
        where: { studentId: id },
      });
      const validUntil = new Date(Date.now() + 200 * dayMs);
      await prisma.studentVerification.create({
        data: {
          studentId: id,
          educationId: education.id,
          catalogOfferId: offerId,
          status,
          validFrom: new Date(Date.now() - 30 * dayMs),
          validUntil,
          ...certificateRenewalDates(validUntil),
        },
      });
      const path = '/api/student-profiles/me';
      const auth = { Authorization: token };
      const preview = await request(app).get(path).set(auth).expect(200);
      expect(preview.body.publicationPreview).toBeFalsy();
      const refused = await request(app)
        .post(path + '/publish')
        .set(auth)
        .send({ publicIdentity: confirmedIdentity })
        .expect(409);
      expect(refused.body.missing).toEqual(['verification']);
      await request(app)
        .get('/api/users/' + id + '/student-profile')
        .expect(404);
      expect((await request(app).get(path).set(auth)).body.status).toBe(
        'DRAFT',
      );
    },
  );

  it('publishes only a complete profile, then shows it and its visible portfolio to everyone until unpublished', async () => {
    const student = await createStudentWithoutCertificate();
    const profilePath = `/api/users/${student.id}/student-profile`;
    const portfolioPath = `/api/users/${student.id}/student-portfolio-items`;

    const refused = await request(app)
      .post('/api/student-profiles/me/publish')
      .set('Authorization', student.token);
    expect(refused.status).toBe(409);
    expect(refused.body.missing).toEqual(['verification']);

    const validUntil = new Date(Date.now() + 200 * dayMs);
    await prisma.studentVerification.create({
      data: {
        studentId: student.id,
        status: VerificationStatus.APPROVED,
        ...(await confirmedEducation(student.id)),
        validFrom: new Date(Date.now() - 30 * dayMs),
        validUntil,
        ...certificateRenewalDates(validUntil),
      },
    });
    // Approving the certificate does not publish the profile on its own.
    expect((await request(app).get(profilePath)).status).toBe(404);

    const published = await request(app)
      .post('/api/student-profiles/me/publish')
      .set('Authorization', student.token);
    expect(published.status).toBe(200);
    expect(published.body.status).toBe('VISIBLE');

    const publicProfile = await request(app).get(profilePath);
    expect(publicProfile.status).toBe(200);
    const publicPortfolio = await request(app).get(portfolioPath);
    expect(publicPortfolio.status).toBe(200);
    expect(publicPortfolio.body).toEqual([
      expect.objectContaining({ title: 'Réparation d’un iMac', steps: [] }),
    ]);
    expect(publicPortfolio.body[0]).not.toHaveProperty('isVisible');

    // Clearing a required field hides the published profile at once.
    await prisma.userProfile.update({
      where: { userId: student.id },
      data: { city: null },
    });
    expect((await request(app).get(profilePath)).status).toBe(404);
    expect((await request(app).get(portfolioPath)).status).toBe(404);
    await prisma.userProfile.update({
      where: { userId: student.id },
      data: { city: 'Grenoble' },
    });

    const unpublished = await request(app)
      .post('/api/student-profiles/me/unpublish')
      .set('Authorization', student.token);
    expect(unpublished.body.status).toBe('DRAFT');
    expect((await request(app).get(profilePath)).status).toBe(404);
    expect((await request(app).get(portfolioPath)).status).toBe(404);
  });

  it('counts only the services chosen in the onboarding that have a price and an allowed education', async () => {
    const student = await createStudentWithoutCertificate();
    const missing = async () =>
      (
        await request(app)
          .get('/api/student-profiles/me')
          .set('Authorization', student.token)
      ).body.missing;

    // A price is still to be set: the service does not count yet.
    await prisma.studentServiceChoice.update({
      where: {
        studentId_serviceReference: { studentId: student.id, serviceReference },
      },
      data: { pricingType: null, priceCents: null },
    });
    expect(await missing()).toEqual(['specialty', 'verification']);

    // The former catalog is not read any more.
    await prisma.studentSpecialty.create({
      data: {
        studentId: student.id,
        specialtyId,
        pricingType: PricingType.HOURLY,
        priceCents: 1800,
      },
    });
    expect(await missing()).toEqual(['specialty', 'verification']);

    // Priced again, but the education behind it has ended.
    await prisma.studentServiceChoice.update({
      where: {
        studentId_serviceReference: { studentId: student.id, serviceReference },
      },
      data: { pricingType: PricingType.HOURLY, priceCents: 1800 },
    });
    await prisma.studentEducation.updateMany({
      where: { studentId: student.id },
      data: { endDate: new Date(Date.now() - dayMs) },
    });
    expect(await missing()).toEqual(['specialtyEligibility', 'verification']);
  });
});

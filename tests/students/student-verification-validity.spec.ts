import { VerificationStatus } from '@prisma/client';
import {
  certificateCoverage,
  certificateRenewalDates,
  dateOnly,
  parisDate,
  readCertificateDate,
} from '@/modules/students/verifications/student-verification-validity';

const validUntil = new Date('2027-03-31');
const approved = {
  educationId: 'original-education',
  status: VerificationStatus.APPROVED,
  validFrom: new Date('2026-09-01'),
  validUntil,
  ...certificateRenewalDates(validUntil),
  replacedOn: null,
  createdAt: new Date('2026-09-01'),
};

it('uses whole calendar months and clamps months with fewer days', () => {
  expect(dateOnly(approved.reminderOn)).toBe('2027-02-28');
  expect(dateOnly(approved.renewalDeadline)).toBe('2027-04-30');
  expect(
    dateOnly(certificateRenewalDates(new Date('2028-03-31')).reminderOn),
  ).toBe('2028-02-29');
});

it('does not grant public coverage from an undated historical approval', () => {
  const legacy = {
    ...approved,
    validFrom: null,
    validUntil: null,
    reminderOn: null,
    renewalDeadline: null,
  };
  expect(
    certificateCoverage(null, legacy, new Date('2027-02-27')),
  ).toMatchObject({
    validityStatus: null,
    allowsPublicProfile: false,
  });
});

it.each([
  ['2026-08-31', 'NOT_YET_VALID', false],
  ['2027-02-27', 'VALID', true],
  ['2027-02-28', 'EXPIRING_SOON', true],
  ['2027-03-31', 'EXPIRING_SOON', true],
  ['2027-04-01', 'GRACE_PERIOD', true],
  ['2027-04-30', 'GRACE_PERIOD', true],
  ['2027-05-01', 'EXPIRED', false],
])(
  'returns the correct status and coverage on %s',
  (date, validityStatus, allowsPublicProfile) => {
    expect(
      certificateCoverage(approved, approved, new Date(date)),
    ).toMatchObject({
      validityStatus,
      allowsPublicProfile,
    });
  },
);

it('keeps a timely renewal visible only while it is pending and within the review window', () => {
  const pending = {
    ...approved,
    status: VerificationStatus.PENDING,
    createdAt: new Date('2027-04-30T21:59:00Z'),
  };
  const nextDay = new Date('2027-04-30T22:00:00Z');
  expect(
    certificateCoverage(
      approved,
      { ...pending, educationId: 'new-education' },
      nextDay,
    ).allowsPublicProfile,
  ).toBe(false);
  expect(dateOnly(parisDate(nextDay))).toBe('2027-05-01');
  expect(
    certificateCoverage(approved, pending, nextDay).allowsPublicProfile,
  ).toBe(true);
  expect(
    certificateCoverage(approved, { ...pending, createdAt: nextDay }, nextDay)
      .allowsPublicProfile,
  ).toBe(false);
  expect(
    certificateCoverage(
      approved,
      { ...pending, status: VerificationStatus.REJECTED },
      nextDay,
    ).allowsPublicProfile,
  ).toBe(false);
  expect(
    certificateCoverage(approved, pending, new Date('2027-05-31'))
      .allowsPublicProfile,
  ).toBe(false);
});

it('rejects impossible dates and date-time data', () => {
  for (const value of [
    '2026-02-29',
    '2026-04-31',
    '2026-07-01T12:00:00Z',
    undefined,
  ]) {
    expect(() => readCertificateDate(value, 'validUntil')).toThrow(
      'validUntil',
    );
  }
  expect(dateOnly(readCertificateDate('2028-02-29', 'validUntil'))).toBe(
    '2028-02-29',
  );
});

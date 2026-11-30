import { readStudentVerificationReview } from '@/modules/students/verifications/student-verifications';

describe('Student verification review input', () => {
  it('keeps only the status and refusal reason from the review body', () => {
    expect(
      readStudentVerificationReview({
        status: 'REJECTED',
        rejectionReason: '  Le document est illisible.  ',
        reviewedByUserId: 'forged-actor',
        adminComment: 'internal note',
      }),
    ).toEqual({
      status: 'REJECTED',
      rejectionReason: 'Le document est illisible.',
    });
    expect(readStudentVerificationReview({ status: 'APPROVED' })).toEqual({
      status: 'APPROVED',
      rejectionReason: null,
    });
  });

  it.each([
    null,
    [],
    { status: 'PENDING' },
    { status: 'REJECTED' },
    { status: 'REJECTED', rejectionReason: 42 },
    { status: 'REJECTED', rejectionReason: '  ' },
    { status: 'REJECTED', rejectionReason: 'x'.repeat(501) },
    { status: 'APPROVED', rejectionReason: 'Invalid combination' },
  ])('rejects invalid input %j', (body) => {
    expect(() => readStudentVerificationReview(body)).toThrow(
      expect.objectContaining({ code: 'VALIDATION_ERROR', status: 400 }),
    );
  });
});

import { scanStudentDocument } from '@/modules/students/verifications/student-verification-antivirus';
import { checkStudentUploads } from '@/modules/students/verifications/student-verification-readiness';
import { checkStudentDocumentStorage } from '@/modules/students/verifications/student-verification-storage';

jest.mock('@/modules/students/verifications/student-verification-antivirus');
jest.mock('@/modules/students/verifications/student-verification-storage');

afterEach(() => {
  jest.restoreAllMocks();
  jest.resetAllMocks();
});

it.each([
  [true, 'CLEAN', true],
  [true, 'UNAVAILABLE', false],
  [true, 'DETECTED', false],
  [false, 'CLEAN', false],
  [false, 'UNAVAILABLE', false],
] as const)(
  'reports storage=%s and scan=%s without exposing secrets',
  async (storage, scan, ready) => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    if (!storage)
      jest
        .mocked(checkStudentDocumentStorage)
        .mockRejectedValue(new Error('private storage details'));
    jest.mocked(scanStudentDocument).mockResolvedValue(scan);
    await expect(checkStudentUploads()).resolves.toBe(ready);
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(log.mock.calls[0][0])).toEqual({
      event: 'student_upload_check',
      privateStorage: storage,
      antivirus: scan === 'CLEAN',
      ready,
    });
  },
);

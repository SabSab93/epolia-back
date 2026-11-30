import { randomUUID } from 'node:crypto';
import { config } from '@/config/env';
import {
  downloadStudentDocument,
  maxStudentDocumentSize,
} from '@/modules/students/verifications/student-verification-storage';

const objectKey = 'proofs/' + randomUUID() + '.pdf';

beforeEach(() => {
  jest.replaceProperty(
    config,
    'supabaseStorageUrl',
    'https://storage.example.test',
  );
  jest.replaceProperty(config, 'supabaseStorageSecret', 'sb_secret_test');
  jest.replaceProperty(
    config,
    'studentVerificationBucket',
    'student-documents',
  );
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('does not fetch an object when the bucket has become public', async () => {
  const fetchStorage = jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(Response.json({ public: true }));
  await expect(downloadStudentDocument(objectKey)).rejects.toMatchObject({
    status: 503,
    code: 'STUDENT_DOCUMENT_STORAGE_UNAVAILABLE',
  });
  expect(fetchStorage).toHaveBeenCalledTimes(1);
});

it('cancels a download that exceeds the document size limit', async () => {
  const cancel = jest.fn();
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(maxStudentDocumentSize));
        controller.enqueue(new Uint8Array(1));
      },
      cancel,
    }),
  );
  jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ public: false }))
    .mockResolvedValueOnce(response);
  await expect(downloadStudentDocument(objectKey)).rejects.toMatchObject({
    status: 502,
  });
  expect(cancel).toHaveBeenCalledTimes(1);
});

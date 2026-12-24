import { randomUUID } from 'node:crypto';
import { config } from '@/config/env';
import {
  checkStudentDocumentStorage,
  downloadStudentDocument,
  uploadStudentDocument,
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

const privateBucket = {
  public: false,
  allowed_mime_types: ['application/pdf', 'image/png', 'image/jpeg'],
  file_size_limit: 10 * 1024 * 1024,
};

it('checks only bucket metadata without transmitting or reading a document', async () => {
  const fetchStorage = jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(Response.json(privateBucket));
  await expect(checkStudentDocumentStorage()).resolves.toBeUndefined();
  expect(fetchStorage).toHaveBeenCalledTimes(1);
  expect(fetchStorage).toHaveBeenCalledWith(
    'https://storage.example.test/storage/v1/bucket/student-documents',
    expect.objectContaining({ redirect: 'error' }),
  );
  expect(fetchStorage.mock.calls[0][1]?.body).toBeUndefined();
});

it.each([
  { public: true },
  { allowed_mime_types: null },
  { allowed_mime_types: ['application/pdf'] },
  { allowed_mime_types: [...privateBucket.allowed_mime_types, 'text/html'] },
  { file_size_limit: maxStudentDocumentSize - 1 },
  { file_size_limit: null },
  { file_size_limit: 11_000_000 },
])('rejects an incompatible private bucket (%j)', async (settings) => {
  jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(Response.json({ ...privateBucket, ...settings }));
  await expect(checkStudentDocumentStorage()).rejects.toMatchObject({
    status: 503,
    code: 'STUDENT_DOCUMENT_STORAGE_UNAVAILABLE',
  });
});

it('refuses to write when the private bucket no longer restricts file types', async () => {
  const request = jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(
      Response.json({ ...privateBucket, allowed_mime_types: null }),
    );
  await expect(
    uploadStudentDocument(
      objectKey,
      'application/pdf',
      Buffer.from('%PDF-1.7'),
      jest.fn(),
    ),
  ).rejects.toMatchObject({
    status: 503,
    code: 'STUDENT_DOCUMENT_STORAGE_UNAVAILABLE',
  });
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][1]?.body).toBeUndefined();
});

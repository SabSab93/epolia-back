import { config } from '@/config/env';
import { AppError } from '@/errors/app-error';

export const maxStudentDocumentSize = 10_000_000;

const documentFormats = {
  'application/pdf': {
    extension: 'pdf',
    signature: Buffer.from('%PDF-'),
  },
  'image/jpeg': {
    extension: 'jpg',
    signature: Buffer.from([0xff, 0xd8, 0xff]),
  },
  'image/png': {
    extension: 'png',
    signature: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  },
};

export type StudentDocumentType = keyof typeof documentFormats;

const objectKeyFormat = /^proofs\/[0-9a-f-]{36}\.(pdf|jpg|png)$/;

export function isStudentVerificationObjectKey(key: string): boolean {
  return objectKeyFormat.test(key);
}

export function studentDocumentType(contentType: string | undefined) {
  const mime = contentType?.split(';')[0].trim().toLowerCase();
  if (!mime || !Object.hasOwn(documentFormats, mime)) {
    throw new AppError(
      415,
      'STUDENT_DOCUMENT_TYPE_UNSUPPORTED',
      'Send a PDF, JPEG or PNG document',
    );
  }
  return mime as StudentDocumentType;
}

export function validateStudentDocument(
  type: StudentDocumentType,
  body: unknown,
) {
  if (!Buffer.isBuffer(body) || body.length === 0) {
    throw new AppError(
      400,
      'STUDENT_DOCUMENT_REQUIRED',
      'A document is required',
    );
  }
  if (body.length > maxStudentDocumentSize) {
    throw new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large');
  }
  const { extension, signature } = documentFormats[type];
  if (
    body.length <= signature.length ||
    !body.subarray(0, signature.length).equals(signature)
  ) {
    throw new AppError(
      415,
      'STUDENT_DOCUMENT_TYPE_UNSUPPORTED',
      'Document contents do not match the selected format',
    );
  }
  return { body, extension };
}

export function verificationStorageConfigured() {
  return Boolean(
    config.supabaseStorageUrl &&
    config.supabaseStorageSecret &&
    config.studentVerificationBucket,
  );
}

function storageConfig() {
  const {
    supabaseStorageUrl: url,
    supabaseStorageSecret: secret,
    studentVerificationBucket: bucket,
  } = config;
  if (!url || !secret || !bucket) {
    throw new AppError(
      503,
      'STUDENT_DOCUMENT_STORAGE_UNAVAILABLE',
      'Private storage is not configured',
    );
  }
  const origin = URL.parse(url);
  if (
    !origin ||
    origin.protocol !== 'https:' ||
    origin.href !== origin.origin + '/'
  ) {
    throw new AppError(
      503,
      'STUDENT_DOCUMENT_STORAGE_UNAVAILABLE',
      'Private storage URL is invalid',
    );
  }
  return {
    base: origin.origin + '/storage/v1',
    secret,
    bucket: encodeURIComponent(bucket),
  };
}

async function storageFetch(
  storage: ReturnType<typeof storageConfig>,
  path: string,
  options: RequestInit = {},
) {
  try {
    return await fetch(storage.base + path, {
      ...options,
      headers: {
        apikey: storage.secret,
        ...(storage.secret.startsWith('sb_secret_')
          ? {}
          : { Authorization: 'Bearer ' + storage.secret }),
        ...options.headers,
      },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new AppError(
      503,
      'STUDENT_DOCUMENT_STORAGE_UNAVAILABLE',
      'Private storage is temporarily unavailable',
    );
  }
}

function objectPath(bucket: string, key: string) {
  if (!isStudentVerificationObjectKey(key)) {
    throw new AppError(404, 'STUDENT_DOCUMENT_NOT_FOUND', 'Document not found');
  }
  return bucket + '/' + key;
}

async function ensurePrivateBucket(storage: ReturnType<typeof storageConfig>) {
  const response = await storageFetch(storage, '/bucket/' + storage.bucket);
  const bucket: unknown = response.ok
    ? await response.json().catch(() => null)
    : null;
  if (
    !bucket ||
    typeof bucket !== 'object' ||
    !('public' in bucket) ||
    bucket.public !== false
  ) {
    throw new AppError(
      503,
      'STUDENT_DOCUMENT_STORAGE_UNAVAILABLE',
      'A private storage bucket is required',
    );
  }
  return bucket;
}

// Read only bucket metadata. Never fetch a student's file for a deployment check.
export async function checkStudentDocumentStorage(storage = storageConfig()) {
  const bucket = await ensurePrivateBucket(storage);
  const types =
    'allowed_mime_types' in bucket ? bucket.allowed_mime_types : undefined;
  const limit =
    'file_size_limit' in bucket ? bucket.file_size_limit : undefined;
  if (
    !Array.isArray(types) ||
    !Object.keys(documentFormats).every((type) => types.includes(type)) ||
    types.some(
      (type: unknown) =>
        typeof type !== 'string' || !Object.hasOwn(documentFormats, type),
    ) ||
    typeof limit !== 'number' ||
    !Number.isSafeInteger(limit) ||
    limit < maxStudentDocumentSize ||
    limit > 10 * 1024 * 1024
  ) {
    throw new AppError(
      503,
      'STUDENT_DOCUMENT_STORAGE_UNAVAILABLE',
      'Check the private bucket file types and size limit',
    );
  }
}

function assertStorageSuccess(response: Response) {
  if (!response.ok) {
    throw new AppError(
      503,
      'STUDENT_DOCUMENT_STORAGE_UNAVAILABLE',
      'Private storage is temporarily unavailable',
    );
  }
}

export async function uploadStudentDocument(
  key: string,
  type: StudentDocumentType,
  body: Buffer,
) {
  const storage = storageConfig();
  await checkStudentDocumentStorage(storage);
  const response = await storageFetch(
    storage,
    '/object/' + objectPath(storage.bucket, key),
    {
      method: 'POST',
      headers: {
        'Content-Type': type,
        'Cache-Control': 'no-store',
        'x-upsert': 'false',
      },
      body: new Uint8Array(body),
    },
  );
  assertStorageSuccess(response);
}

export async function downloadStudentDocument(key: string) {
  const storage = storageConfig();
  const path = '/object/authenticated/' + objectPath(storage.bucket, key);
  await ensurePrivateBucket(storage);
  const response = await storageFetch(storage, path);
  if (response.status === 404) {
    throw new AppError(404, 'STUDENT_DOCUMENT_NOT_FOUND', 'Document not found');
  }
  assertStorageSuccess(response);
  const reader = response.body?.getReader();
  if (!reader) {
    throw new AppError(404, 'STUDENT_DOCUMENT_NOT_FOUND', 'Document not found');
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxStudentDocumentSize) {
        await reader.cancel();
        throw new AppError(
          502,
          'STUDENT_DOCUMENT_STORAGE_UNAVAILABLE',
          'Stored document is too large',
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

export async function deleteStudentDocument(key: string) {
  const storage = storageConfig();
  if (!isStudentVerificationObjectKey(key)) return;
  const response = await storageFetch(storage, '/object/' + storage.bucket, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefixes: [key] }),
  });
  assertStorageSuccess(response);
}

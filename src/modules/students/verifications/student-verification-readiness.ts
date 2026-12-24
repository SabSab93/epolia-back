import { scanStudentDocument } from '@/modules/students/verifications/student-verification-antivirus';
import { checkStudentDocumentStorage } from '@/modules/students/verifications/student-verification-storage';

// The health route must remain cheap and independent of proof uploads.
export async function checkStudentUploads() {
  const [storage, scan] = await Promise.allSettled([
    checkStudentDocumentStorage(),
    scanStudentDocument(Buffer.from('Epolia scanner availability check')),
  ]);
  const privateStorage = storage.status === 'fulfilled';
  const antivirus = scan.status === 'fulfilled' && scan.value === 'CLEAN';
  const ready = privateStorage && antivirus;
  console.log(
    JSON.stringify({
      event: 'student_upload_check',
      privateStorage,
      antivirus,
      ready,
    }),
  );
  return ready;
}

if (require.main === module) {
  void checkStudentUploads().then((ready) => {
    if (!ready) process.exitCode = 1;
  });
}

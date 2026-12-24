import {
  pingScanner,
  scanStudentDocument,
} from '@/modules/students/verifications/student-verification-antivirus';
import { onDemandScanner } from './student-verification-scanner';
import { checkStudentDocumentStorage } from '@/modules/students/verifications/student-verification-storage';

// The health route must remain cheap and independent of proof uploads.
export async function checkStudentUploads() {
  const [storage, scan] = await Promise.allSettled([
    checkStudentDocumentStorage(),
    onDemandScanner()
      ? pingScanner(false)
      : scanStudentDocument(
          Buffer.from('Epolia scanner availability check'),
        ).then((result) => result === 'CLEAN'),
  ]);
  const privateStorage = storage.status === 'fulfilled';
  const antivirus = scan.status === 'fulfilled' && scan.value === true;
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

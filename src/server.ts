import app from '@/app';
import { config } from '@/config/env';
import { startRegistrationMaintenance } from '@/modules/auth/registration';
import { checkStudentUploads } from '@/modules/students/verifications/student-verification-readiness';
import { startStudentVerificationMaintenance } from '@/modules/students/verifications/student-verification-maintenance';
import {
  DatabaseStartupError,
  prepareDatabase,
} from '@/prisma/prepare-database';

async function start() {
  if (
    config.nodeEnv === 'production' ||
    process.env.DEPLOY_ENV ||
    process.env.RENDER === 'true' ||
    process.env.PRISMA_MIGRATE_ON_START === 'true'
  ) {
    await prepareDatabase();
    console.log('Database migrations verified');
  }
  app.listen(config.port, () => {
    startStudentVerificationMaintenance();
    startRegistrationMaintenance();
    if (config.nodeEnv === 'production') void checkStudentUploads();
    console.log(`Server running on http://localhost:${config.port}`);
    if (config.nodeEnv !== 'production') {
      console.log(`Swagger: http://localhost:${config.port}/api/docs`);
    }
  });
}

start().catch((error: unknown) => {
  // Prisma errors may contain connection details. Never start a partial API.
  const reason =
    error instanceof DatabaseStartupError
      ? error.message
      : 'Check database access, schema and Prisma migration status';
  console.error('API startup blocked. ' + reason + '.');
  process.exit(1);
});

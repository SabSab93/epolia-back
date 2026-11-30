import app from '@/app';
import { config } from '@/config/env';
import { startStudentVerificationMaintenance } from '@/modules/students/verifications/student-verification-maintenance';

app.listen(config.port, () => {
  startStudentVerificationMaintenance();
  console.log(`Server running on http://localhost:${config.port}`);
  if (config.nodeEnv !== 'production') {
    console.log(`Swagger: http://localhost:${config.port}/api/docs`);
  }
});

import { observeRequest } from '@/metrics';
import compression from 'compression';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';

import { config } from '@/config/env';
import { swaggerDocument } from '@/config/swagger';
import { errorHandler, notFoundHandler } from '@/middlewares/error.middleware';
import {
  apiRateLimit,
  mapTileRateLimit,
  loginRateLimit,
  registerRateLimit,
  registrationRequestRateLimit,
  registrationVerifyRateLimit,
} from '@/middlewares/rate-limit.middleware';
import { mapTilesRouter } from '@/modules/students/directory/map-tiles.routes';
import { authRouter } from '@/modules/auth/auth.routes';
import { adminPriceGuidesRouter } from '@/modules/catalog/admin-price-guides.routes';
import { educationDirectoryRouter } from '@/modules/catalog/education-directory.routes';
import { conversationsRouter } from '@/modules/messaging/conversations.routes';
import { domainsRouter } from '@/modules/catalog/domains.routes';
import { emailVerificationRouter } from '@/modules/auth/email/email-verification.routes';
import { studyFieldsRouter } from '@/modules/catalog/study-fields.routes';
import { studentAvailabilitiesRouter } from '@/modules/students/availabilities/student-availabilities.routes';
import { studentPortfolioItemsRouter } from '@/modules/students/portfolio/student-portfolio-items.routes';
import { studentEducationsRouter } from '@/modules/students/educations/student-educations.routes';
import { studentProfilesRouter } from '@/modules/students/student-profiles.routes';
import { studentServiceChoicesRouter } from '@/modules/students/service-choices/student-service-choices.routes';
import { studentSpecialtiesRouter } from '@/modules/students/specialties/student-specialties.routes';
import { studentSpecialtySuggestionsRouter } from '@/modules/students/specialties/student-specialty-suggestions.routes';
import { studentSpecialtySuggestionDecisionsRouter } from '@/modules/students/specialties/student-specialty-suggestion-decisions.routes';
import { studentVerificationsRouter } from '@/modules/students/verifications/student-verifications.routes';
import { userProfilesRouter } from '@/modules/profiles/user-profiles.routes';
import { usersRouter } from '@/modules/admin-users/users.routes';

const app = express();

app.set('trust proxy', config.trustProxy);
app.use(observeRequest);

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        // Outside production, keep http forms working (e.g. the e-mail
        // confirmation page opened on a phone over the local network).
        upgradeInsecureRequests: config.nodeEnv === 'production' ? [] : null,
      },
    },
  }),
);
// The app sends its token in the Authorization header, not in a cookie:
// no `credentials`, so browsers never attach cookies to cross-origin calls.
app.use(
  cors({
    origin: config.corsOrigin,
  }),
);

app.get('/api/health', (_req, res) => {
  res.status(200).json({
    status: 'ok',
  });
});

// After the health check, which the host calls often from its own IP, and
// before the body is read: invalid or oversized bodies count too.
// Loading a map must not consume the allowance for sign-in or directory requests.
app.use(
  '/api/map-tiles',
  mapTileRateLimit,
  compression({ filter: () => true }),
  mapTilesRouter,
);
app.use('/api', apiRateLimit);
app.use('/api/auth/login', loginRateLimit);
app.use('/api/auth/register', registerRateLimit);
app.use('/api/auth/registration/request', registrationRequestRateLimit);
app.use('/api/auth/registration/verify', registrationVerifyRateLimit);

app.use(compression());

app.use(
  express.json({
    limit: config.jsonBodyLimit,
  }),
);

app.use('/api', authRouter);
app.use('/api', adminPriceGuidesRouter);
app.use('/api', conversationsRouter);
app.use('/api', domainsRouter);
app.use('/api', educationDirectoryRouter);
app.use('/api', emailVerificationRouter);
app.use('/api', studyFieldsRouter);
app.use('/api', studentAvailabilitiesRouter);
app.use('/api', studentEducationsRouter);
app.use('/api', studentPortfolioItemsRouter);
app.use('/api', studentProfilesRouter);
app.use('/api', studentServiceChoicesRouter);
app.use('/api', studentSpecialtiesRouter);
app.use('/api', studentSpecialtySuggestionsRouter);
app.use('/api', studentSpecialtySuggestionDecisionsRouter);
app.use('/api', studentVerificationsRouter);
app.use('/api', userProfilesRouter);
app.use('/api', usersRouter);

// Interactive API docs, admin routes included: development and tests only.
if (config.nodeEnv !== 'production') {
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(swaggerDocument));
}

app.use(notFoundHandler);
app.use(errorHandler);

export default app;

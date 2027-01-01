import { UserRole } from '@prisma/client';
import { Router } from 'express';
import { AppError } from '@/errors/app-error';
import { getAuthUser } from '@/modules/auth/auth-user';
import { requireAuthAllowUnverified } from '@/modules/auth/auth.middleware';
import {
  priceBounds,
  readServiceReference,
} from '@/modules/students/service-choices/student-service-choices';
import {
  cleanPriceCents,
  cleanPricingType,
} from '@/modules/students/specialties/student-specialties-input';
import { prisma } from '@/prisma/client';
import { assertTextLimits } from '@/validation/input-limits';

export const adminPriceGuidesRouter = Router();

function optionalText(value: unknown, field: string, maxLength: number) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string' || value.trim().length > maxLength) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid ' + field);
  }
  assertTextLimits(value, field);
  return value.trim() || null;
}

adminPriceGuidesRouter.put(
  '/admin/service-price-guides/:serviceId/:pricingType',
  requireAuthAllowUnverified,
  async (request, response) => {
    const admin = getAuthUser(response);
    if (!admin.roles.includes(UserRole.ADMIN)) {
      throw new AppError(403, 'FORBIDDEN', 'Administrator role required');
    }
    const serviceReference = readServiceReference(request.params.serviceId);
    const pricingType = cleanPricingType(request.params.pricingType, true);
    const body = request.body ?? {};
    const baseCents = cleanPriceCents(body.baseCents);
    const ceilingCents =
      body.ceilingCents === null ? null : cleanPriceCents(body.ceilingCents);
    if (baseCents === undefined && ceilingCents === undefined) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Provide baseCents or ceilingCents',
      );
    }
    const sourceUrl = optionalText(body.sourceUrl, 'sourceUrl', 2000);
    if (sourceUrl && !/^https?:\/\//i.test(sourceUrl)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'sourceUrl must be an HTTP(S) URL',
      );
    }
    const observedOn = new Date();
    const guide = await prisma.$transaction(async (tx) => {
      const service = await tx.nonCesuServiceCandidate.findUnique({
        where: { reference: serviceReference },
        select: { reference: true },
      });
      if (!service)
        throw new AppError(404, 'SERVICE_NOT_FOUND', 'Service not found');
      const where = {
        serviceReference_pricingType: { serviceReference, pricingType },
      };
      const guideBase =
        baseCents ??
        (
          await tx.servicePriceGuide.findUnique({
            where,
            select: { baseCents: true },
          })
        )?.baseCents;
      if (guideBase === undefined) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'baseCents is required for a new guide',
        );
      }
      const market =
        baseCents === undefined
          ? {}
          : {
              baseCents,
              area: optionalText(body.area, 'area', 200) ?? null,
              details: optionalText(body.details, 'details', 2000) ?? null,
              sourceUrl: sourceUrl ?? null,
              sampleCount: null,
              qualification: 'Repère renseigné par Epolia',
              observedOn,
            };
      const saved = await tx.servicePriceGuide.upsert({
        where,
        create: {
          ...market,
          serviceReference,
          pricingType,
          baseCents: guideBase,
          ceilingCents,
        },
        update: { ...market, ceilingCents },
      });
      const bounds = priceBounds(saved);
      if (bounds.minCents === 0) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'The resulting lower bound must be positive',
        );
      }
      await tx.adminAuditLog.create({
        data: {
          adminUserId: admin.id,
          action: 'SERVICE_PRICE_GUIDE_SAVED',
          targetType: 'SERVICE_PRICE_GUIDE',
          details: {
            serviceReference,
            pricingType,
            baseCents: saved.baseCents,
            ceilingCents: saved.ceilingCents,
          },
        },
      });
      return { ...saved, ...bounds };
    });
    response.json(guide);
  },
);

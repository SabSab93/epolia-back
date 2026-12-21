import type { PricingType } from '@prisma/client';
import type { IPublicIdentityDto } from '@/modules/students/models/dtos/publicIdentity.dto';

export interface IPublicServiceDto {
  id: string;
  label: string;
  pricingType: PricingType;
  priceCents: number;
}

export interface ICityCenterDto {
  longitude: number;
  latitude: number;
}

export interface IStudentResultDto {
  cityCenter: ICityCenterDto | null;
  userId: string;
  publicIdentity: IPublicIdentityDto;
  education?: string;
  services: IPublicServiceDto[];
}

export interface IStudentPageDto {
  items: IStudentResultDto[];
  nextCursor: string | null;
}

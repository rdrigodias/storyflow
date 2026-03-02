import { Prisma } from '@prisma/client';

export function toPrismaJson(value: unknown): Prisma.InputJsonValue {
  // Removes undefined values and guarantees valid JSON for Prisma Json fields.
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

export function toPrismaNullableJson(
  value: unknown
): Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput | undefined {
  if (value === undefined) return undefined;
  if (value === null) return Prisma.DbNull;
  return toPrismaJson(value);
}

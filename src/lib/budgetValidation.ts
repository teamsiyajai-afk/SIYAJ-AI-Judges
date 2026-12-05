import type { BudgetRecoveryPlan, ShockParameters } from '../types/index.ts';

export const SUBSCRIPTION_MODE = 'free_only' as const;

export function isFiniteNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function assertFiniteNonNegativeNumber(value: unknown, fieldName: string): number {
  if (!isFiniteNonNegativeNumber(value)) {
    throw new Error(
      `INVALID_BUDGET_VALUE: ${fieldName} must be a finite non-negative number.`
    );
  }
  return value;
}

export function assertFiniteBoundedNumber(
  value: unknown,
  fieldName: string,
  min: number,
  max: number
): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(
      `INVALID_BUDGET_VALUE: ${fieldName} must be a finite number between ${min} and ${max}.`
    );
  }
  return value;
}

export function validateShockParameters(params: ShockParameters): ShockParameters {
  const inflationPct = assertFiniteBoundedNumber(
    params.inflationPct,
    'shockParams.inflationPct',
    0,
    100
  );
  const delayDays = assertFiniteBoundedNumber(params.delayDays, 'shockParams.delayDays', 0, 365);
  const adminReductionCapPct = assertFiniteBoundedNumber(
    params.adminReductionCapPct,
    'shockParams.adminReductionCapPct',
    0,
    80
  );

  const normalized: ShockParameters = {
    inflationPct,
    delayDays,
    adminReductionCapPct,
  };

  if (params.maxAdminBudgetSharePct !== undefined) {
    normalized.maxAdminBudgetSharePct = assertFiniteBoundedNumber(
      params.maxAdminBudgetSharePct,
      'shockParams.maxAdminBudgetSharePct',
      0,
      100
    );
  }

  if (params.availableCeilingOverride !== undefined) {
    normalized.availableCeilingOverride = assertFiniteNonNegativeNumber(
      params.availableCeilingOverride,
      'shockParams.availableCeilingOverride'
    );
  }

  return normalized;
}

export function validateBudgetPlanNumbers(
  plan: Pick<BudgetRecoveryPlan, 'availableBudget' | 'categories' | 'shockParams'>
): void {
  assertFiniteNonNegativeNumber(plan.availableBudget, 'availableBudget');

  if (!Array.isArray(plan.categories)) {
    throw new Error('INVALID_BUDGET_VALUE: categories must be an array.');
  }

  for (const cat of plan.categories) {
    assertFiniteNonNegativeNumber(cat.originalAmount, `categories[${cat.key}].originalAmount`);
    assertFiniteNonNegativeNumber(cat.revisedAmount, `categories[${cat.key}].revisedAmount`);
  }

  if (plan.shockParams !== undefined) {
    validateShockParameters(plan.shockParams);
  }
}

export function sanitizeFiniteNonNegativeInput(rawValue: string | number, fallback = 0): number {
  const parsed = typeof rawValue === 'number' ? rawValue : Number(rawValue);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return fallback;
  }
  return parsed;
}

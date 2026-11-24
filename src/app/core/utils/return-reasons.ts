/** Why goods came back — a fixed list so returns can be counted by reason. */
export const RETURN_REASONS = ['defect', 'expired', 'wrongItem', 'changedMind', 'cashierError', 'other'] as const;
export type ReturnReasonCode = (typeof RETURN_REASONS)[number];

import type {
  CabinetAddPayload,
  CabinetChangePayload,
  PaymentType,
  CabinetUpdatePayload,
} from '@/lib/types/database';

export interface ExistingCabinetInput {
  id: string;
  gameId: string;
  label: string;
  versionEdition?: string | null;
  paymentType: PaymentType;
  priceAmount?: number | null;
  priceCurrency?: string | null;
}

export interface DraftCabinetInput {
  id?: string;
  gameId: string;
  label: string;
  versionEdition?: string | null;
  paymentType: PaymentType;
  priceAmount?: number | null;
  priceCurrency?: string | null;
}

function normStr(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normNum(value: number | null | undefined): number | null {
  if (value === undefined || value === null || Number.isNaN(value)) return null;
  return value;
}

/**
 * Produces granular snake_case add/update/remove cabinet operations keyed by cabinet_id
 * so existing problem_reports.cabinet_id foreign keys and live condition/last_confirmed_at
 * fields remain intact on approval.
 */
export function buildCabinetDiffPayload(
  existing: ExistingCabinetInput[],
  draft: DraftCabinetInput[]
): CabinetChangePayload {
  const existingById = new Map(existing.map((c) => [c.id, c]));
  const keptIds = new Set<string>();

  const add: CabinetAddPayload[] = [];
  const update: CabinetUpdatePayload[] = [];

  for (const item of draft) {
    if (!item.id || !existingById.has(item.id)) {
      add.push({
        game_id: item.gameId,
        label: item.label.trim(),
        version_edition: normStr(item.versionEdition),
        payment_type: item.paymentType,
        price_amount: normNum(item.priceAmount),
        price_currency: normStr(item.priceCurrency),
      });
      continue;
    }

    keptIds.add(item.id);
    const prev = existingById.get(item.id)!;
    const patch: CabinetUpdatePayload = { cabinet_id: item.id };
    let changed = false;

    if (item.gameId !== prev.gameId) {
      patch.game_id = item.gameId;
      changed = true;
    }
    if (item.label.trim() !== prev.label) {
      patch.label = item.label.trim();
      changed = true;
    }
    if (normStr(item.versionEdition) !== normStr(prev.versionEdition)) {
      patch.version_edition = normStr(item.versionEdition);
      changed = true;
    }
    if (item.paymentType !== prev.paymentType) {
      patch.payment_type = item.paymentType;
      changed = true;
    }
    if (normNum(item.priceAmount) !== normNum(prev.priceAmount)) {
      patch.price_amount = normNum(item.priceAmount);
      changed = true;
    }
    if (normStr(item.priceCurrency) !== normStr(prev.priceCurrency)) {
      patch.price_currency = normStr(item.priceCurrency);
      changed = true;
    }

    if (changed) {
      update.push(patch);
    }
  }

  const remove = existing.filter((c) => !keptIds.has(c.id)).map((c) => c.id);

  return { add, update, remove };
}

import { describe, expect, it } from 'vitest';
import { buildFullJsonExportPayload } from './exportJson';

describe('exportJson domain', () => {
  it('builds a clean JSON payload excluding deleted records and auth tokens', () => {
    const now = '2026-12-28T12:00:00.000Z';
    const payload = buildFullJsonExportPayload(
      { id: 'u1', email: 'alice@example.com', base_currency: 'BOB' },
      {
        accounts: [
          {
            id: 'a1',
            user_id: 'u1',
            name: 'Cash',
            type: 'cash',
            currency_unit: 'BOB',
            precision: 2,
            initial_balance: '100.00',
            is_archived: false,
            created_at: now,
            updated_at: now,
            deleted_at: null,
          },
          {
            id: 'a2',
            user_id: 'u1',
            name: 'Deleted',
            type: 'bank',
            currency_unit: 'BOB',
            precision: 2,
            initial_balance: '0.00',
            is_archived: false,
            created_at: now,
            updated_at: now,
            deleted_at: now,
          },
        ],
        exchange_rates: [],
        categories: [],
        annual_plans: [],
        transactions: [],
        debt_profiles: [],
        recurring_templates: [],
        reconciliation_checkpoints: [
          {
            id: 'cp1',
            user_id: 'u1',
            account_id: 'a1',
            reconciled_at: now,
            system_balance: '100.00',
            actual_balance: '100.00',
            difference: '0.00',
            adjustment_transaction_id: null,
            note: 'Matched',
            created_at: now,
            updated_at: now,
            deleted_at: null,
          },
        ],
      },
      now,
    );

    expect(payload.schema_version).toBe(1);
    expect(payload.exported_at).toBe(now);
    expect(payload.user).toEqual({
      id: 'u1',
      email: 'alice@example.com',
      base_currency: 'BOB',
    });
    expect(payload.summary.accounts).toBe(1);
    expect(payload.summary.debt_profiles).toBe(0);
    expect(payload.summary.reconciliation_checkpoints).toBe(1);
    expect(payload.data.accounts).toHaveLength(1);
    expect(payload.data.accounts[0].id).toBe('a1');
    expect('access_token' in payload).toBe(false);
    expect('refresh_token' in payload).toBe(false);
  });
});

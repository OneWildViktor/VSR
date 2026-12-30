import { readFileSync } from 'node:fs';
import type {
  AppData,
  DailyEntry,
  PlatformRefund,
  ReceiptRecord,
  StoreRefund,
  TillEventOption,
  WeeklyReport,
} from '../src/types';

function fixtureDataUrl(filename: string, mime = 'image/png'): string {
  const bytes = readFileSync(new URL(`./fixtures/${filename}`, import.meta.url));
  return `data:${mime};base64,${bytes.toString('base64')}`;
}

export function sampleReceipts(): ReceiptRecord[] {
  return [
    {
      id: 'rcpt-sample-1',
      dataUrl: fixtureDataUrl('receipt-1.png'),
      name: 'receipt-1.png',
      createdAt: '2026-12-21T16:00:00.000Z',
    },
    {
      id: 'rcpt-sample-2',
      dataUrl: fixtureDataUrl('receipt-2.png'),
      name: 'receipt-2.png',
      createdAt: '2026-12-23T17:30:00.000Z',
    },
    {
      id: 'rcpt-sample-3',
      dataUrl: fixtureDataUrl('receipt-3.png'),
      name: 'receipt-3.png',
      createdAt: '2026-12-21T16:05:00.000Z',
    },
    {
      id: 'attach-sample-1',
      dataUrl: fixtureDataUrl('screenshot-1.png'),
      name: 'screenshot-1.png',
      createdAt: '2026-12-21T13:00:00.000Z',
    },
    {
      id: 'g4s-sample-1',
      dataUrl: fixtureDataUrl('receipt-3.png'),
      name: 'g4s-courier-receipt.png',
      createdAt: '2026-12-24T17:30:00.000Z',
    },
  ];
}

export function storeRefund(
  id: string,
  amount: number,
  explanation: string,
  receiptIds: string | string[],
  orderNumber = '',
  options: TillEventOption[] = ['refund'],
): StoreRefund {
  return {
    id,
    type: 'store',
    amount,
    options,
    explanation,
    orderNumber,
    receiptIds: Array.isArray(receiptIds) ? receiptIds : [receiptIds],
  };
}

export function platformRefund(
  id: string,
  type: PlatformRefund['type'],
  amount: number,
  status: PlatformRefund['status'],
  orderNumber = `ORD-${id.replace(/\D/g, '') || '1001'}`,
  attachmentIds: string[] = [],
  explanation = '',
): PlatformRefund {
  return { id, type, amount, status, orderNumber, explanation, attachmentIds };
}

export function entry(date: string, values: Partial<Omit<DailyEntry, 'date'>> = {}): DailyEntry {
  return {
    date,
    grossSales: 0,
    transactions: 0,
    refunds: [],
    laborHours: null,
    notes: '',
    expectedCash: null,
    actualCash: null,
    postOfficeDeposit: null,
    updatedAt: '2026-12-25T18:00:00.000Z',
    needsInfo: false,
    ...values,
  };
}

export function emptyReport(values: Partial<WeeklyReport> = {}): WeeklyReport {
  return {
    reasons: '',
    highlights: '',
    roadworks: '',
    sickness: [],
    sicknessLegacy: '',
    incidences: [],
    staff: [],
    requests: [],
    maintenance: [],
    commentary: '',
    weeklyTakings: null,
    totalPayrollCost: null,
    incomplete: false,
    g4sCollection: null,
    ...values,
  };
}

/** A realistic sample: week of Mon 21 Dec 2026 – Sun 27 Dec 2026. */
export function sampleData(): AppData {
  const entries: Record<string, DailyEntry> = {};
  const add = (e: DailyEntry) => {
    entries[e.date] = e;
  };

  // Previous week (Mon 14 – Sun 20 Dec): gross sales total 37,330.00
  add(entry('2026-12-14', { grossSales: 4300, transactions: 170, laborHours: 60 }));
  add(entry('2026-12-15', { grossSales: 4450, transactions: 176, laborHours: 60 }));
  add(entry('2026-12-16', { grossSales: 4890, transactions: 191, laborHours: 62 }));
  add(entry('2026-12-17', { grossSales: 5120, transactions: 199, laborHours: 64 }));
  add(entry('2026-12-18', { grossSales: 6050, transactions: 228, laborHours: 66 }));
  add(entry('2026-12-19', { grossSales: 7100, transactions: 262, laborHours: 70 }));
  add(entry('2026-12-20', { grossSales: 5420, transactions: 205, laborHours: 64 }));

  // Current week: Mon–Fri recorded, weekend not yet entered. Gross sales total 20,231.55
  add(
    entry('2026-12-21', {
      grossSales: 4820.5,
      transactions: 186,
      refunds: [
        storeRefund(
          'refund-mon-store',
          45,
          'Damaged book returned — customer exchanged for a different title.',
          ['rcpt-sample-1', 'rcpt-sample-3'],
          'TT-1042',
        ),
        platformRefund(
          'refund-mon-deliveroo',
          'deliveroo',
          18.5,
          'not-disputed',
          '88213',
          ['attach-sample-1'],
          'Customer reported a missing item; Deliveroo approved the refund.',
        ),
      ],
      laborHours: 62.5,
      notes: 'Christmas gift orders started strong. Two new seasonal staff shadowed the morning shift.',
      expectedCash: 450,
      actualCash: 450,
      postOfficeDeposit: 300,
    }),
  );
  add(
    entry('2026-12-22', {
      grossSales: 5310.25,
      transactions: 204,
      laborHours: 64,
      expectedCash: 500,
      actualCash: 492.5,
    }),
  );
  add(
    entry('2026-12-23', {
      grossSales: 6120.8,
      transactions: 231,
      refunds: [
        storeRefund(
          'refund-wed-store',
          65,
          'Wrong item supplied — customer was sent the wrong edition and refunded in store.',
          'rcpt-sample-2',
          'TT-1047',
        ),
        platformRefund(
          'refund-wed-ubereats',
          'ubereats',
          22,
          'disputed',
          'UE-4471',
          [],
          'Customer reported a missing drink; waiting on Uber Eats to resolve the dispute.',
        ),
      ],
      laborHours: 66,
      notes:
        'Best day of the week — the evening book signing drew a queue from 5pm. Four extra hours were scheduled to cover the rush, and the café ran out of mince pies by 7pm.',
      expectedCash: 600,
      actualCash: 610,
      postOfficeDeposit: 400,
    }),
  );
  add(
    entry('2026-12-24', {
      grossSales: 3980,
      transactions: 152,
      refunds: [platformRefund('refund-thu-justeat', 'justeat', 14.25, 'dispute-won', 'JE-20931')],
      laborHours: 58,
      notes: 'Closed early at 6pm for Christmas Eve.',
      expectedCash: 400,
      actualCash: 400,
    }),
  );
  add(
    entry('2026-12-25', {
      grossSales: 0,
      transactions: 0,
      laborHours: 0,
      notes: 'Closed for Christmas Day.',
      expectedCash: 0,
      actualCash: 0,
    }),
  );

  return {
    version: 2,
    settings: {
      storeName: 'Riverside Books & Coffee',
      managerName: 'Vikram Patel',
      currency: 'GBP',
      weekStartsOn: 1,
      theme: 'system',
      pdfPassword: 'preview-pass-123',
      postOfficeEnabled: true,
      g4sEnabled: true,
      showPreviousWeeksAlways: false,
      saveReportsToDrive: false,
    },
    entries,
    weeklyReports: {
      '2026-12-21': {
        reasons:
          'Christmas trading and the Wednesday book signing lifted sales, while closing early on Thursday and all day Friday brought the week below the previous one.',
        highlights:
          'Book signing queue from 5pm on Wednesday; gift sets were the best-selling line; café mince pies sold out by 7pm.',
        roadworks:
          'Road resurfacing outside the store from Monday to Wednesday reduced passing trade.',
        sickness: [
          {
            id: 'sick-sample-1',
            date: '2026-12-22',
            employeeName: 'Jamie',
            coverDetails: 'Covered by seasonal staff.',
          },
        ],
        sicknessLegacy: '',
        incidences: [
          {
            id: 'inc-sample-1',
            date: '2026-12-23',
            details:
              'Minor slip by a customer near the café entrance; staff completed an incident report and checked first aid.',
          },
          {
            id: 'inc-sample-2',
            date: '2026-12-24',
            details:
              'Tills went offline for about 15 minutes during the afternoon rush; card payments moved to the backup terminal.',
          },
        ],
        staff: [
          {
            id: 'staff-sample-1',
            name: 'Maya & Tom (seasonal booksellers)',
            details: 'The two seasonal booksellers settled in well on the shop floor.',
          },
          {
            id: 'staff-sample-2',
            name: 'Tuesday cover & Wednesday event',
            details:
              'Cover was tight on Tuesday because of sickness, but the Wednesday book signing was fully staffed and shifts for the New Year weekend are already scheduled.',
          },
        ],
        requests: [
          {
            id: 'request-sample-1',
            details: 'Approve one extra bookseller for the New Year weekend.',
          },
          {
            id: 'request-sample-2',
            details: 'Arrange replacement of the café fridge before the next busy period.',
          },
        ],
        maintenance: [
          {
            id: 'maint-sample-1',
            ticket: 'FM-2041',
            details: 'Front entrance automatic door sticking — engineer booked for 4 Jan.',
          },
          {
            id: 'maint-sample-2',
            ticket: 'FM-2052',
            details: 'Café fridge running warm; temperature logs checked twice daily.',
          },
        ],
        commentary:
          'A strong Christmas trading week. Watch stock levels of gift sets and mince pies before the New Year weekend.',
        weeklyTakings: 20231.55,
        totalPayrollCost: 4855.57,
        incomplete: false,
        g4sCollection: {
          date: '2026-12-24',
          amount: 1450,
          receiptId: 'g4s-sample-1',
        },
      },
      // Previous weeks before using the tool: totals only, marked incomplete.
      '2026-12-07': emptyReport({ weeklyTakings: 21500, incomplete: true }),
      '2026-11-30': emptyReport({ weeklyTakings: 20800, incomplete: true }),
      '2026-11-23': emptyReport({ weeklyTakings: 21000, incomplete: true }),
      '2026-11-16': emptyReport({ weeklyTakings: 22000, incomplete: true }),
      '2026-11-09': emptyReport({ weeklyTakings: 20500, incomplete: true }),
      '2026-11-02': emptyReport({ weeklyTakings: 23000, incomplete: true }),
      '2026-10-26': emptyReport({ weeklyTakings: 24000, incomplete: true }),
      '2026-10-19': emptyReport({ weeklyTakings: 22500, incomplete: true }),
      '2026-10-12': emptyReport({ weeklyTakings: 21800, incomplete: true }),
      '2026-10-05': emptyReport({ weeklyTakings: 20000, incomplete: true }),
      '2026-09-28': emptyReport({ weeklyTakings: 19000, incomplete: true }),
    },
  };
}

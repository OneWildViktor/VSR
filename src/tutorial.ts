import { addDays } from './dates';
import { emptyData, emptyWeeklyReport } from './store';
import { TUTORIAL_RECEIPT_IDS } from './tutorial-constants';
import { tutorialWeekStart } from './tutorial-mode';
import type {
  AppData,
  DailyEntry,
  G4sCollection,
  IncidenceItem,
  MaintenanceItem,
  PlatformRefund,
  RequestItem,
  SicknessItem,
  StaffItem,
  StoreRefund,
  WeeklyReport,
} from './types';

function entry(
  date: string,
  values: Partial<Omit<DailyEntry, 'date'>> = {},
): DailyEntry {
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
    updatedAt: new Date().toISOString(),
    needsInfo: false,
    ...values,
  };
}

function storeRefund(
  id: string,
  amount: number,
  explanation: string,
  orderNumber: string,
  options: StoreRefund['options'] = ['refund'],
  receiptIds: string[] = [],
): StoreRefund {
  return { id, type: 'store', amount, options, explanation, orderNumber, receiptIds };
}

function platformRefund(
  id: string,
  type: PlatformRefund['type'],
  amount: number,
  status: PlatformRefund['status'],
  orderNumber: string,
  explanation = '',
  attachmentIds: string[] = [],
): PlatformRefund {
  return {
    id,
    type,
    amount,
    status,
    orderNumber,
    attachmentIds,
    explanation,
  };
}

function emptyReport(values: Partial<WeeklyReport> = {}): WeeklyReport {
  return emptyWeeklyReport(values);
}

/**
 * Build the tutorial's sample dataset with every recorded date shifted so the
 * main week is always the client's current week (Monday-based).
 */
export function createTutorialData(now = new Date()): AppData {
  const weekStart = tutorialWeekStart(now);
  const dateAt = (offsetFromWeekStart: number): string => addDays(weekStart, offsetFromWeekStart);

  const entries: Record<string, DailyEntry> = {};
  const add = (item: DailyEntry): void => {
    entries[item.date] = item;
  };

  // Previous week totals for the comparison cards.
  for (const [offset, grossSales, transactions, laborHours] of [
    [-7, 4300, 170, 60],
    [-6, 4450, 176, 60],
    [-5, 4890, 191, 62],
    [-4, 5120, 199, 64],
    [-3, 6050, 228, 66],
    [-2, 7100, 262, 70],
    [-1, 5420, 205, 64],
  ] as const) {
    add(entry(dateAt(offset), { grossSales, transactions, laborHours }));
  }

  add(
    entry(dateAt(0), {
      grossSales: 4820.5,
      transactions: 186,
      refunds: [
        storeRefund(
          'tutorial-refund-mon-store',
          45,
          'Damaged book returned — customer exchanged for a different title.',
          'TT-1042',
          ['refund'],
          [TUTORIAL_RECEIPT_IDS.monStore],
        ),
        platformRefund(
          'tutorial-refund-mon-deliveroo',
          'deliveroo',
          18.5,
          'not-disputed',
          '88213',
          'Customer reported a missing item; Deliveroo approved the refund.',
          [TUTORIAL_RECEIPT_IDS.monDeliveroo],
        ),
      ],
      laborHours: 62.5,
      notes: 'Gift orders started strong. Two new seasonal staff shadowed the morning shift.',
      expectedCash: 450,
      actualCash: 450,
    }),
  );
  add(
    entry(dateAt(1), {
      grossSales: 5310.25,
      transactions: 204,
      laborHours: 64,
      notes: 'Steady day with a strong lunchtime café trade.',
      expectedCash: 500,
      actualCash: 492.5,
    }),
  );
  add(
    entry(dateAt(2), {
      grossSales: 6120.8,
      transactions: 231,
      refunds: [
        storeRefund(
          'tutorial-refund-wed-store',
          65,
          'Wrong item supplied — customer was sent the wrong edition and refunded in store.',
          'TT-1047',
          ['refund'],
          [TUTORIAL_RECEIPT_IDS.wedStore],
        ),
        platformRefund(
          'tutorial-refund-wed-ubereats',
          'ubereats',
          22,
          'disputed',
          'UE-4471',
          'Customer reported a missing drink; waiting on Uber Eats to resolve the dispute.',
          [TUTORIAL_RECEIPT_IDS.wedUbereats],
        ),
      ],
      laborHours: 66,
      notes:
        'Busy midweek — the evening book signing drew a queue from 5pm. Four extra hours were scheduled to cover the rush, and the café ran out of pastries by 7pm.',
      expectedCash: 600,
      actualCash: 610,
    }),
  );
  add(
    entry(dateAt(3), {
      grossSales: 3980,
      transactions: 152,
      refunds: [
        platformRefund(
          'tutorial-refund-thu-justeat',
          'justeat',
          14.25,
          'dispute-won',
          'JE-20931',
          'Customer reported a missing side dish; the dispute was resolved in the store’s favour.',
          [TUTORIAL_RECEIPT_IDS.thuJusteat],
        ),
      ],
      laborHours: 58,
      notes: 'Heavy rain through the afternoon reduced footfall.',
      expectedCash: 400,
      actualCash: 400,
    }),
  );
  add(
    entry(dateAt(4), {
      grossSales: 6110.75,
      transactions: 218,
      laborHours: 62,
      notes: 'Payday Friday and the new window display lifted footfall.',
      expectedCash: 550,
      actualCash: 561.5,
    }),
  );
  add(
    entry(dateAt(5), {
      grossSales: 7450.8,
      transactions: 264,
      laborHours: 68,
      notes: 'Busiest day of the week — both tills stayed busy with weekend shoppers.',
      expectedCash: 700,
      actualCash: 689.2,
    }),
  );
  add(
    entry(dateAt(6), {
      grossSales: 0,
      transactions: 171,
      laborHours: 60,
      notes: 'Busy Sunday — takings still to be added from the till report.',
      expectedCash: 480,
      actualCash: 474,
      needsInfo: true,
    }),
  );

  const sickness: SicknessItem[] = [
    {
      id: 'tutorial-sick-1',
      date: dateAt(1),
      employeeName: 'Jamie',
      coverDetails: 'Covered by seasonal staff.',
    },
  ];
  const incidences: IncidenceItem[] = [
    {
      id: 'tutorial-inc-1',
      date: dateAt(2),
      details:
        'Minor slip by a customer near the café entrance; staff completed an incident report and checked first aid.',
    },
    {
      id: 'tutorial-inc-2',
      date: dateAt(3),
      details:
        'Tills went offline for about 15 minutes during the afternoon rush; card payments moved to the backup terminal.',
    },
  ];
  const staff: StaffItem[] = [
    {
      id: 'tutorial-staff-1',
      name: 'Maya & Tom (seasonal booksellers)',
      details: 'The two seasonal booksellers settled in well on the shop floor.',
    },
    {
      id: 'tutorial-staff-2',
      name: 'Tuesday cover & Wednesday event',
      details:
        'Cover was tight on Tuesday because of sickness, but the Wednesday book signing was fully staffed and weekend shifts are already scheduled.',
    },
  ];
  const requests: RequestItem[] = [
    {
      id: 'tutorial-request-1',
      details: 'Approve one extra bookseller for the upcoming weekend.',
    },
    {
      id: 'tutorial-request-2',
      details: 'Arrange replacement of the café fridge before the next busy period.',
    },
  ];
  const maintenance: MaintenanceItem[] = [
    {
      id: 'tutorial-maint-1',
      ticket: 'FM-2041',
      details: 'Front entrance automatic door sticking — engineer booked for Monday.',
    },
    {
      id: 'tutorial-maint-2',
      ticket: 'FM-2052',
      details: 'Café fridge running warm; temperature logs checked twice daily.',
    },
  ];
  const g4sCollection: G4sCollection = {
    date: dateAt(3),
    amount: 1450,
    receiptId: null,
  };

  const currentReport: WeeklyReport = emptyReport({
    reasons:
      'Two seasonal staff joined the floor and the Wednesday book signing drew strong evening footfall, while heavy rain on Thursday and Sunday takings still to be added kept the week just below the previous one.',
    highlights:
      'Book signing queue from 5pm on Wednesday; gift sets were the best-selling line; café pastries sold out by 7pm.',
    roadworks:
      'Road resurfacing outside the store from Monday to Wednesday reduced passing trade.',
    sickness,
    incidences,
    staff,
    requests,
    maintenance,
    commentary:
      'A solid trading week. Add Sunday’s takings and the courier receipt photo before generating the final report.',
    weeklyTakings: null,
    totalPayrollCost: 4855.57,
    g4sCollection,
  });

  const weeklyReports: Record<string, WeeklyReport> = {
    [weekStart]: currentReport,
  };
  for (const [offset, weeklyTakings] of [
    [-14, 21500],
    [-21, 20800],
    [-28, 21000],
    [-35, 22000],
    [-42, 20500],
    [-49, 23000],
    [-56, 24000],
    [-63, 22500],
    [-70, 21800],
    [-77, 20000],
    [-84, 19000],
  ] as const) {
    weeklyReports[dateAt(offset)] = emptyReport({ weeklyTakings, incomplete: true });
  }

  return {
    ...emptyData(),
    entries,
    weeklyReports,
  };
}

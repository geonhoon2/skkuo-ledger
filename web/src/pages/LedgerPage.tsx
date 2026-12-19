import { useEffect, useMemo, useRef, useState } from 'react';
import { useAutoAnimate } from '@formkit/auto-animate/react';
import NumberFlow from '@number-flow/react';
import { toast } from 'sonner';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { DateInput } from '@astryxdesign/core/DateInput';
import { Divider } from '@astryxdesign/core/Divider';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Grid } from '@astryxdesign/core/Grid';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Selector } from '@astryxdesign/core/Selector';
import { Spinner } from '@astryxdesign/core/Spinner';
import {
  pixel,
  Table,
  useTablePagination,
  useTableSortable,
  useTableSortableState,
  type TableColumn,
} from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Token } from '@astryxdesign/core/Token';
import { Toolbar } from '@astryxdesign/core/Toolbar';
import { VStack } from '@astryxdesign/core/VStack';
import { ArrowDownLeft, ArrowUpRight, CloudUpload, Download, Scale, SlidersHorizontal } from 'lucide-react';
import { api, asIsoDate, fmtKRW } from '../api';
import { KpiCard } from '../components/KpiCard';
import { EXPENSE_CATEGORY_OPTIONS, INCOME_CATEGORY_OPTIONS } from '../engine/ledger';
import { isSheetsReady, saveSheetsConfig, type SheetsConfig, sheetsSync } from '../engine/sheetsSync';
import type {
  AppStatePayload,
  CategorySummaryRow,
  ExpenseDetailRow,
  IncomeDetailRow,
  LedgerResponse,
  WorkState,
} from '../types';

interface CategoryBreakdownCardProps {
  title: string;
  rows: CategorySummaryRow[];
  totalAmount: number;
  barVariant: 'accent' | 'success' | 'neutral';
}

function CategoryBreakdownCard({ title, rows, totalAmount, barVariant }: CategoryBreakdownCardProps) {
  const [listRef] = useAutoAnimate();
  return (
    <Card padding={4} elevation="low">
      <VStack gap={3}>
        <HStack justify="between" align="center">
          <Heading level={3} style={{ letterSpacing: '-0.018em' }}>{title}</Heading>
          <Text
            weight="bold"
            color={barVariant === 'neutral' ? 'primary' : 'accent'}
            hasTabularNumbers
            style={{ fontSize: '1.15rem', fontWeight: 800, letterSpacing: '-0.02em' }}
          >
            <NumberFlow value={totalAmount} locales="ko-KR" suffix="원" />
          </Text>
        </HStack>

        {rows.length === 0 ? (
          <EmptyState title="해당 기간 내역이 없습니다" isCompact />
        ) : (
          <div ref={listRef} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {rows.map((row) => {
              const share = Number(row['비중(%)'] ?? 0);
              return (
                <VStack key={row.카테고리} gap={1}>
                  <HStack justify="between" align="center" gap={2}>
                    <HStack gap={1.5} align="center">
                      <Text weight="medium">{row.카테고리}</Text>
                      <Text type="supporting" color="secondary" hasTabularNumbers>
                        {row.건수}건
                      </Text>
                    </HStack>
                    <HStack gap={2} align="center">
                      <Text weight="semibold" hasTabularNumbers>
                        {fmtKRW(row.합계금액)}
                      </Text>
                      <Text type="supporting" color="secondary" hasTabularNumbers style={{ minWidth: 44, textAlign: 'right' }}>
                        {share.toFixed(1)}%
                      </Text>
                    </HStack>
                  </HStack>
                  <ProgressBar
                    label={row.카테고리}
                    value={share}
                    max={100}
                    isLabelHidden
                    variant={barVariant}
                  />
                </VStack>
              );
            })}
          </div>
        )}
      </VStack>
    </Card>
  );
}

interface DuesRoundSetting {
  label: string;
  amount: number;
  surcharge: number;
}

const DEFAULT_DUES_ROUNDS: DuesRoundSetting[] = [
  { label: '1차 연주회비', amount: 70000, surcharge: 7000 },
  { label: '2차 연주회비', amount: 50000, surcharge: 5000 },
  { label: '3차 연주회비', amount: 54800, surcharge: 5480 },
];

function loadSavedDuesRounds(): DuesRoundSetting[] {
  try {
    const raw = localStorage.getItem('skkuo_ledger_dues_rounds');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {
    // ignore
  }
  return DEFAULT_DUES_ROUNDS;
}

interface LedgerPageProps {
  appState: AppStatePayload;
  onStateChange: (next: AppStatePayload) => void;
  sheetsConfig?: SheetsConfig;
  onSheetsConfigChange?: (next: SheetsConfig) => void;
  hasUnsyncedChanges?: boolean;
  onSheetsSynced?: (ws?: WorkState) => void;
}

export function LedgerPage({
  appState,
  onStateChange,
  sheetsConfig,
  onSheetsConfigChange,
  hasUnsyncedChanges = false,
  onSheetsSynced,
}: LedgerPageProps) {
  const minD = appState.bank.min_date;
  const maxD = appState.bank.max_date;

  const [startDate, setStartDate] = useState(minD);
  const [endDate, setEndDate] = useState(maxD);
  const [memoPrefix, setMemoPrefix] = useState('');
  const [duesRounds, setDuesRounds] = useState<DuesRoundSetting[]>(loadSavedDuesRounds);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [syncingSheet, setSyncingSheet] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [data, setData] = useState<LedgerResponse | null>(null);
  const [detailTab, setDetailTab] = useState<'donors' | 'expense' | 'income'>('expense');
  const [expPage, setExpPage] = useState(1);
  const [incPage, setIncPage] = useState(1);
  const lastSyncedSigRef = useRef<string | null>(null);
  const syncTimerRef = useRef<number | null>(null);
  const inFlightSyncRef = useRef(false);
  const pendingSyncRef = useRef(false);
  const latestSyncSnapshotRef = useRef<{
    expenseDetail: ExpenseDetailRow[];
    expenseSummary: CategorySummaryRow[];
    incomeDetail: IncomeDetailRow[];
    sig: string;
    sheetsConfig: SheetsConfig;
  } | null>(null);
  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (syncTimerRef.current !== null) window.clearTimeout(syncTimerRef.current);
    };
  }, []);

  const updateRound = (idx: number, field: 'amount' | 'surcharge', value: number) => {
    setDuesRounds((prev) => {
      const clean = Math.max(0, value);
      const next = prev.map((r, i) => {
        if (i !== idx) return r;
        if (field === 'amount') {
          return { ...r, amount: clean, surcharge: Math.round(clean * 0.1) };
        }
        return { ...r, surcharge: clean };
      });
      try {
        localStorage.setItem('skkuo_ledger_dues_rounds', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  useEffect(() => {
    if (minD) setStartDate(minD);
    if (maxD) setEndDate(maxD);
  }, [appState.bank.filename, minD, maxD]);

  useEffect(() => {
    if (!appState.bank.loaded) {
      setData(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setErrorMsg('');

    api
      .ledgerSummary({
        start_date: startDate || minD,
        end_date: endDate || maxD,
        memo_prefix: memoPrefix,
        dues_rounds: duesRounds,
      })
      .then((res) => {
        if (!cancelled) {
          setData(res);
          setExpPage(1);
        }
      })
      .catch((err) => {
        if (!cancelled) setErrorMsg(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    appState.bank.loaded,
    appState.bank.filename,
    appState.data_mode,
    appState.roster.count,
    appState.music_camp.loaded,
    appState.work_state,
    startDate,
    endDate,
    memoPrefix,
    duesRounds,
    minD,
    maxD,
  ]);

  const flushAutoSync = async () => {
    const snap = latestSyncSnapshotRef.current;
    if (!snap || lastSyncedSigRef.current === snap.sig) {
      pendingSyncRef.current = false;
      return;
    }
    if (inFlightSyncRef.current) {
      pendingSyncRef.current = true;
      return;
    }
    inFlightSyncRef.current = true;
    pendingSyncRef.current = false;
    if (isMountedRef.current) setSyncingSheet(true);
    try {
      const latest = await api.getState();
      const res = await sheetsSync.writeSettlement(snap.sheetsConfig, {
        expenseSheetName: '지출 내역',
        donorSheetName: '후원 목록',
        expenseDetail: snap.expenseDetail,
        expenseSummary: snap.expenseSummary,
        incomeDetail: snap.incomeDetail,
        workState: latest.work_state,
      });
      lastSyncedSigRef.current = snap.sig;
      if (isMountedRef.current) {
        if (res.syncMeta && onSheetsConfigChange) {
          const updated: SheetsConfig = {
            ...snap.sheetsConfig,
            lastSyncedAt: res.syncMeta.updatedAt,
          };
          saveSheetsConfig(updated);
          onSheetsConfigChange(updated);
        }
        onSheetsSynced?.(latest.work_state);
        toast.success(`구글 시트 '${res.expenseSheetName}'·'${res.donorSheetName}' 탭이 앱과 자동 동기화되었습니다.`);
      }
    } catch {
      // ignore transient errors
    } finally {
      inFlightSyncRef.current = false;
      if (isMountedRef.current) setSyncingSheet(false);
      const nextSnap = latestSyncSnapshotRef.current;
      if (pendingSyncRef.current && nextSnap && lastSyncedSigRef.current !== nextSnap.sig) {
        pendingSyncRef.current = false;
        void flushAutoSync();
      }
    }
  };

  // 앱의 결산 내역이 바뀌면 마지막 클릭 1.5초 뒤 단일 큐로 딱 1번 자동 동기화
  useEffect(() => {
    if (
      appState.data_mode !== 'real' ||
      !data ||
      loading ||
      !sheetsConfig ||
      !isSheetsReady(sheetsConfig)
    ) {
      return;
    }
    const sig = JSON.stringify([
      data.expense_detail.map((r) => [r.tx_id, r.카테고리, r.지출금액]),
      data.income_detail.map((r) => [r.tx_id, r.카테고리, r.입금액]),
    ]);
    latestSyncSnapshotRef.current = {
      expenseDetail: data.expense_detail,
      expenseSummary: data.expense_summary,
      incomeDetail: data.income_detail,
      sig,
      sheetsConfig,
    };
    if (lastSyncedSigRef.current === null && !hasUnsyncedChanges) {
      lastSyncedSigRef.current = sig;
      return;
    }
    if (lastSyncedSigRef.current === sig) return;

    if (syncTimerRef.current !== null) window.clearTimeout(syncTimerRef.current);
    syncTimerRef.current = window.setTimeout(() => {
      syncTimerRef.current = null;
      void flushAutoSync();
    }, 1500);
  }, [hasUnsyncedChanges, appState.data_mode, data, loading]);

  const handleExport = async () => {
    setExporting(true);
    try {
      await api.exportLedger({
        start_date: startDate || minD,
        end_date: endDate || maxD,
        memo_prefix: memoPrefix,
        dues_rounds: duesRounds,
      });
      toast.success('수입·지출 결산 보고서(.xlsx) 저장을 시작했습니다.');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setExporting(false);
    }
  };

  const donorColumns: TableColumn<IncomeDetailRow>[] = useMemo(
    () => [
      {
        key: '거래일시',
        header: '거래일시',
        width: pixel(165),
        renderCell: (r) => <Text type="supporting" color="secondary" hasTabularNumbers>{r.거래일시}</Text>,
      },
      {
        key: '카테고리',
        header: '분류',
        width: pixel(170),
        renderCell: (r) => (
          <Token
            label={r.카테고리}
            color={r.카테고리.includes('미표기') ? 'orange' : 'teal'}
            size="sm"
          />
        ),
      },
      {
        key: '기재내용',
        header: '입금자(기재내용)',
        renderCell: (r) => <Text weight="semibold">{r.기재내용}</Text>,
      },
      {
        key: '입금액',
        header: '후원금액',
        align: 'end',
        width: pixel(130),
        renderCell: (r) => <Text weight="bold" color="accent" hasTabularNumbers>{fmtKRW(r.입금액)}</Text>,
      },
      {
        key: '메모',
        header: '메모',
        renderCell: (r) => <Text type="supporting" color="secondary">{r.메모 || '-'}</Text>,
      },
    ],
    [],
  );

  const expenseRowsWithId = useMemo(
    () => (data?.expense_detail ?? []).map((row, idx) => ({ ...row, _idx: idx })),
    [data],
  );
  const { sortedData: sortedExp, sortConfig: expSortConfig } = useTableSortableState<
    ExpenseDetailRow & { _idx: number }
  >({
    data: expenseRowsWithId,
    defaultSort: [],
  });
  const expSortPlugin = useTableSortable<ExpenseDetailRow & { _idx: number }>(expSortConfig);
  const expPageSize = 20;
  const expPagPlugin = useTablePagination<ExpenseDetailRow & { _idx: number }>({
    page: expPage,
    onPageChange: setExpPage,
    totalItems: sortedExp.length,
    pageSize: expPageSize,
    size: 'sm',
  });
  const pagedExp = sortedExp.slice((expPage - 1) * expPageSize, expPage * expPageSize);

  const handleCategoryChange = async (
    kind: 'expense' | 'income',
    txId: number | undefined,
    nextCat: string,
    prevCat: string,
  ) => {
    if (!txId || !nextCat || nextCat === prevCat) return;
    const next = await api.setCategoryOverride(kind, txId, nextCat);
    onStateChange(next);
    toast.success(`분류를 '${nextCat}'(으)로 변경했습니다.`, {
      action: {
        label: '되돌리기',
        onClick: async () => {
          onStateChange(await api.setCategoryOverride(kind, txId, prevCat));
          toast.info(`분류를 '${prevCat}'(으)로 복원했습니다.`);
        },
      },
    });
  };

  const expenseCatSelectOptions = useMemo(
    () => EXPENSE_CATEGORY_OPTIONS.map((c) => ({ value: c, label: c })),
    [],
  );

  const incomeCatSelectOptions = useMemo(() => {
    const base = new Set<string>(INCOME_CATEGORY_OPTIONS);
    for (const r of duesRounds) {
      if (r.label) base.add(r.label);
    }
    return Array.from(base).map((c) => ({ value: c, label: c }));
  }, [duesRounds]);

  const expColumns: TableColumn<ExpenseDetailRow & { _idx: number }>[] = useMemo(
    () => [
      {
        key: '거래일시',
        header: '거래일시',
        sortable: true,
        width: pixel(155),
        renderCell: (r) => <Text type="supporting" color="secondary" hasTabularNumbers>{r.거래일시}</Text>,
      },
      {
        key: '카테고리',
        header: '카테고리 (클릭해 수정)',
        sortable: true,
        width: pixel(205),
        renderCell: (r) => (
          <Selector
            label="지출 카테고리"
            isLabelHidden
            size="sm"
            value={r.카테고리}
            options={expenseCatSelectOptions}
            onChange={(v) => v && handleCategoryChange('expense', r.tx_id, v, r.카테고리)}
          />
        ),
      },
      {
        key: '기재내용',
        header: '거래처·기재내용',
        renderCell: (r) => <Text weight="medium">{r.기재내용}</Text>,
      },
      {
        key: '지출금액',
        header: '지출금액',
        sortable: true,
        align: 'end',
        width: pixel(125),
        renderCell: (r) => <Text weight="semibold" hasTabularNumbers>{fmtKRW(r.지출금액)}</Text>,
      },
      {
        key: '메모',
        header: '메모',
        renderCell: (r) => <Text type="supporting" color="secondary">{r.메모 || '-'}</Text>,
      },
    ],
    [expenseCatSelectOptions],
  );

  const incomeRowsWithId = useMemo(
    () => (data?.income_detail ?? []).map((row, idx) => ({ ...row, _idx: idx })),
    [data],
  );
  const { sortedData: sortedInc, sortConfig: incSortConfig } = useTableSortableState<
    IncomeDetailRow & { _idx: number }
  >({
    data: incomeRowsWithId,
    defaultSort: [],
  });
  const incSortPlugin = useTableSortable<IncomeDetailRow & { _idx: number }>(incSortConfig);
  const incPageSize = 20;
  const incPagPlugin = useTablePagination<IncomeDetailRow & { _idx: number }>({
    page: incPage,
    onPageChange: setIncPage,
    totalItems: sortedInc.length,
    pageSize: incPageSize,
    size: 'sm',
  });
  const pagedInc = sortedInc.slice((incPage - 1) * incPageSize, incPage * incPageSize);

  const incColumns: TableColumn<IncomeDetailRow & { _idx: number }>[] = useMemo(
    () => [
      {
        key: '거래일시',
        header: '거래일시',
        sortable: true,
        width: pixel(155),
        renderCell: (r) => <Text type="supporting" color="secondary" hasTabularNumbers>{r.거래일시}</Text>,
      },
      {
        key: '카테고리',
        header: '카테고리 (클릭해 수정)',
        sortable: true,
        width: pixel(205),
        renderCell: (r) => (
          <Selector
            label="수입 카테고리"
            isLabelHidden
            size="sm"
            value={r.카테고리}
            options={incomeCatSelectOptions}
            onChange={(v) => v && handleCategoryChange('income', r.tx_id, v, r.카테고리)}
          />
        ),
      },
      {
        key: '기재내용',
        header: '입금자·기재내용',
        renderCell: (r) => <Text weight="medium">{r.기재내용}</Text>,
      },
      {
        key: '입금액',
        header: '입금액',
        sortable: true,
        align: 'end',
        width: pixel(125),
        renderCell: (r) => <Text weight="semibold" color="accent" hasTabularNumbers>{fmtKRW(r.입금액)}</Text>,
      },
      {
        key: '메모',
        header: '메모',
        renderCell: (r) => <Text type="supporting" color="secondary">{r.메모 || '-'}</Text>,
      },
    ],
    [incomeCatSelectOptions],
  );

  const t = data?.totals;

  return (
    <VStack gap={5}>
      <Card padding={4} elevation="low">
        <VStack gap={3}>
          <HStack justify="between" align="center" wrap="wrap" gap={2}>
            <HStack gap={2} align="center">
              <Heading level={3} style={{ letterSpacing: '-0.018em' }}>기간별 수입·지출 자동 결산</Heading>
              {loading && <Spinner size="sm" />}
            </HStack>
            <HStack gap={2} align="center" wrap="wrap">
              {sheetsConfig && isSheetsReady(sheetsConfig) && (
                <Button
                  label={hasUnsyncedChanges ? '구글 시트에 반영 · 미반영' : '구글 시트에 반영'}
                  variant={hasUnsyncedChanges ? 'primary' : 'secondary'}
                  size="sm"
                  icon={<CloudUpload size={15} />}
                  isLoading={syncingSheet}
                  isDisabled={!data || loading || appState.data_mode === 'sample'}
                  tooltip={
                    appState.data_mode === 'sample'
                      ? '샘플 체험 모드에서는 실제 구글 시트에 반영할 수 없습니다.'
                      : hasUnsyncedChanges
                        ? '아직 구글 시트에 저장되지 않은 변경 사항이 있습니다.'
                        : undefined
                  }
                  onClick={async () => {
                    if (!data || !sheetsConfig || appState.data_mode === 'sample') return;
                    setSyncingSheet(true);
                    try {
                      const latest = await api.getState();
                      const res = await sheetsSync.writeSettlement(sheetsConfig, {
                        expenseSheetName: '지출 내역',
                        donorSheetName: '후원 목록',
                        expenseDetail: data.expense_detail,
                        expenseSummary: data.expense_summary,
                        incomeDetail: data.income_detail,
                        workState: latest.work_state,
                      });
                      if (res.syncMeta && onSheetsConfigChange) {
                        const updated: SheetsConfig = {
                          ...sheetsConfig,
                          lastSyncedAt: res.syncMeta.updatedAt,
                        };
                        saveSheetsConfig(updated);
                        onSheetsConfigChange(updated);
                      }
                      onSheetsSynced?.(latest.work_state);
                      toast.success(
                        `구글 시트 '${res.expenseSheetName}'(${res.expenseCount}건)·'${res.donorSheetName}'(${res.donorCount}건) 업데이트 완료`,
                      );
                    } catch (err) {
                      toast.error((err as Error).message);
                    } finally {
                      setSyncingSheet(false);
                    }
                  }}
                />
              )}
              <Button
                label="결산 보고서 엑셀 저장 (.xlsx)"
                variant="primary"
                size="sm"
                icon={<Download size={15} />}
                isLoading={exporting}
                isDisabled={!data}
                onClick={handleExport}
              />
            </HStack>
          </HStack>

          <Grid columns={{ minWidth: 180, max: 3 }} gap={3}>
            <DateInput
              label="집계 시작일"
              value={asIsoDate(startDate)}
              onChange={(v) => v && setStartDate(v)}
              min={asIsoDate(minD)}
              max={asIsoDate(maxD)}
              format="system_date"
              size="sm"
            />
            <DateInput
              label="집계 종료일"
              value={asIsoDate(endDate)}
              onChange={(v) => v && setEndDate(v)}
              min={asIsoDate(minD)}
              max={asIsoDate(maxD)}
              format="system_date"
              size="sm"
            />
            <TextInput
              label="지출 메모 필터 (선택)"
              placeholder="예: 40가연) 또는 뮤캠"
              value={memoPrefix}
              onChange={(v) => setMemoPrefix(v)}
              hasClear
              size="sm"
            />
          </Grid>

          <Divider />

          <Collapsible
            defaultIsOpen={false}
            trigger={
              <HStack gap={1.5} align="center" wrap="wrap">
                <SlidersHorizontal size={14} />
                <Text type="label" weight="semibold">
                  차수별 연주회비 기준 금액
                </Text>
                <Text type="supporting" color="secondary" hasTabularNumbers>
                  ({duesRounds.map((r) => `${r.label.slice(0, 2)} ${fmtKRW(r.amount)}`).join(' · ')})
                </Text>
              </HStack>
            }
          >
            <VStack gap={2} paddingBlockStart={3}>
              <Text type="supporting" color="secondary">
                입력한 차수 금액(할증 포함) 외 단원 입금은 자동으로 ‘뒤풀이/기타 입금’으로 분류됩니다. (미사용 차수는 0원)
              </Text>
              <Grid columns={{ minWidth: 210, max: 3 }} gap={4}>
                {duesRounds.map((round, idx) => (
                  <VStack key={round.label} gap={1.5}>
                    <Text type="label" weight="semibold">
                      {round.label}
                    </Text>
                    <HStack gap={2}>
                      <NumberInput
                        label="기준액"
                        value={round.amount}
                        onChange={(v) => updateRound(idx, 'amount', v)}
                        min={0}
                        step={1000}
                        units="원"
                        isIntegerOnly
                        size="sm"
                      />
                      <NumberInput
                        label="할증액"
                        value={round.surcharge}
                        onChange={(v) => updateRound(idx, 'surcharge', v)}
                        min={0}
                        step={1000}
                        units="원"
                        isIntegerOnly
                        size="sm"
                      />
                    </HStack>
                  </VStack>
                ))}
              </Grid>
            </VStack>
          </Collapsible>
        </VStack>
      </Card>

      {errorMsg && <Banner status="error" title="결산 집계 오류" description={errorMsg} />}

      {t && (
        <Grid columns={{ minWidth: 170, max: 3 }} gap={3}>
          <KpiCard
            label="기간 총 수입"
            value={fmtKRW(t.total_income)}
            numericValue={t.total_income}
            suffix="원"
            accent="success"
            subtext={`입금 ${t.income_count.toLocaleString('ko-KR')}건`}
            icon={<ArrowDownLeft size={16} />}
          />
          <KpiCard
            label="기간 총 지출"
            value={fmtKRW(t.total_expense)}
            numericValue={t.total_expense}
            suffix="원"
            subtext={`출금 ${t.expense_count.toLocaleString('ko-KR')}건`}
            icon={<ArrowUpRight size={16} />}
          />
          <KpiCard
            label="순증감 (수입 - 지출)"
            value={fmtKRW(t.net_diff, true)}
            numericValue={t.net_diff}
            suffix="원"
            showSign
            accent={t.net_diff >= 0 ? 'accent' : 'error'}
            featured={t.net_diff >= 0}
            subtext={`${data?.start_date} ~ ${data?.end_date}`}
            icon={<Scale size={16} />}
          />
        </Grid>
      )}

      {data && (
        <Grid columns={{ minWidth: 290, max: 2 }} gap={4}>
          <CategoryBreakdownCard
            title="지출 항목별 집계"
            rows={data.expense_summary}
            totalAmount={data.totals.total_expense}
            barVariant="neutral"
          />
          <CategoryBreakdownCard
            title="수입 항목별 집계"
            rows={data.income_summary}
            totalAmount={data.totals.total_income}
            barVariant="success"
          />
        </Grid>
      )}

      {/* 통합 상세 내역 (3개 분리 카드 → 단일 탭 카드로 단순화) */}
      {data && (
        <Card padding={0} elevation="low">
          <VStack gap={0}>
            <Toolbar
              label="결산 상세 내역 전환"
              size="sm"
              dividers={['bottom']}
              startContent={
                <HStack gap={2} align="center" wrap="wrap">
                  <Heading level={3} style={{ letterSpacing: '-0.018em' }}>상세 내역</Heading>
                  <SegmentedControl
                    label="상세 내역 종류"
                    value={detailTab}
                    onChange={(v) => setDetailTab(v as typeof detailTab)}
                    size="sm"
                  >
                    <SegmentedControlItem value="expense" label={`지출 (${data.expense_detail.length})`} />
                    <SegmentedControlItem value="income" label={`수입 (${data.income_detail.length})`} />
                    <SegmentedControlItem value="donors" label={`후원금 (${data.totals.donor_count})`} />
                  </SegmentedControl>
                </HStack>
              }
              endContent={
                detailTab === 'donors' ? (
                  <HStack gap={1.5} align="center">
                    <Badge label={fmtKRW(data.totals.donor_total)} variant="success" />
                    {data.totals.donor_unlabeled_count > 0 && (
                      <Token label={`미표기 추정 ${data.totals.donor_unlabeled_count}건`} color="orange" size="sm" />
                    )}
                  </HStack>
                ) : (
                  <Text type="supporting" color="secondary">
                    카테고리 열 클릭으로 1클릭 수정
                  </Text>
                )
              }
            />

            {detailTab === 'expense' && (
              <Table<ExpenseDetailRow & { _idx: number }>
                data={pagedExp}
                columns={expColumns}
                idKey="_idx"
                density="compact"
                hasHover
                plugins={{ sort: expSortPlugin, pagination: expPagPlugin }}
                emptyState={<EmptyState title="지출 내역이 없습니다" isCompact />}
              />
            )}

            {detailTab === 'income' && (
              <Table<IncomeDetailRow & { _idx: number }>
                data={pagedInc}
                columns={incColumns}
                idKey="_idx"
                density="compact"
                hasHover
                plugins={{ sort: incSortPlugin, pagination: incPagPlugin }}
                emptyState={<EmptyState title="수입 내역이 없습니다" isCompact />}
              />
            )}

            {detailTab === 'donors' && (
              <Table<IncomeDetailRow>
                data={data.donors}
                columns={donorColumns}
                idKey={(r) => `${r.거래일시}_${r.기재내용}_${r.입금액}`}
                density="compact"
                hasHover
                emptyState={<EmptyState title="해당 기간 후원금 내역이 없습니다" isCompact />}
              />
            )}
          </VStack>
        </Card>
      )}
    </VStack>
  );
}

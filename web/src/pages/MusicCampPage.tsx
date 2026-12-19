import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { DateInput } from '@astryxdesign/core/DateInput';
import { Divider } from '@astryxdesign/core/Divider';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { FileInput } from '@astryxdesign/core/FileInput';
import { Grid } from '@astryxdesign/core/Grid';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Selector } from '@astryxdesign/core/Selector';
import { Spinner } from '@astryxdesign/core/Spinner';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import {
  pixel,
  Table,
  useTablePagination,
  useTableSortable,
  useTableSortableState,
  type TableColumn,
} from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { Token } from '@astryxdesign/core/Token';
import { Toolbar } from '@astryxdesign/core/Toolbar';
import { VStack } from '@astryxdesign/core/VStack';
import { CheckCircle2, CloudUpload, Download, FileSpreadsheet, MessageSquareText, SlidersHorizontal, Trash2 } from 'lucide-react';
import { api, asIsoDate, fmtKRW } from '../api';
import { KpiCard } from '../components/KpiCard';
import { ReviewQueue } from '../components/ReviewQueue';
import { isSheetsReady, saveSheetsConfig, type SheetsConfig, sheetsSync } from '../engine/sheetsSync';
import type { AppStatePayload, McReconcileResponse, MemberStatusRow, WorkState } from '../types';

interface MusicCampPageProps {
  appState: AppStatePayload;
  onStateChange: (next: AppStatePayload) => void;
  sheetsConfig?: SheetsConfig;
  onSheetsConfigChange?: (next: SheetsConfig) => void;
  hasUnsyncedChanges?: boolean;
  onSheetsSynced?: (ws?: WorkState) => void;
}

export function MusicCampPage({
  appState,
  onStateChange,
  sheetsConfig,
  onSheetsConfigChange,
  hasUnsyncedChanges = false,
  onSheetsSynced,
}: MusicCampPageProps) {
  const minD = appState.bank.min_date;
  const maxD = appState.bank.max_date;

  const [sheetName, setSheetName] = useState<string | null>(appState.music_camp.selected_sheet);
  const [amountCol, setAmountCol] = useState<string | null>(appState.music_camp.chosen_col);
  const [tolerance, setTolerance] = useState(500);
  const [startDate, setStartDate] = useState(minD);
  const [endDate, setEndDate] = useState(maxD);

  const [uploading, setUploading] = useState(false);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [syncingSheet, setSyncingSheet] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [result, setResult] = useState<McReconcileResponse | null>(null);
  const [filterMode, setFilterMode] = useState<'all' | 'unpaid' | 'paid' | 'special'>('all');
  const [mcPage, setMcPage] = useState(1);
  const mcPageSize = 25;
  const [pickedUnpaid, setPickedUnpaid] = useState<string | null>(null);
  const [dmMessage, setDmMessage] = useState('');
  const lastSyncedSigRef = useRef<string | null>(null);
  const syncTimerRef = useRef<number | null>(null);
  const inFlightSyncRef = useRef(false);
  const pendingSyncRef = useRef(false);
  const latestSyncSnapshotRef = useRef<{
    memberStatus: MemberStatusRow[];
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

  useEffect(() => {
    setSheetName(appState.music_camp.selected_sheet);
    setAmountCol(appState.music_camp.chosen_col);
  }, [appState.music_camp.filename]);

  useEffect(() => {
    if (minD) setStartDate(minD);
    if (maxD) setEndDate(maxD);
  }, [appState.bank.filename, minD, maxD]);

  useEffect(() => {
    if (!appState.bank.loaded || !appState.music_camp.loaded) {
      setResult(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setErrorMsg('');

    api
      .reconcileMusicCamp({
        sheet_name: sheetName,
        amount_col_name: amountCol,
        tolerance,
        start_date: startDate || minD,
        end_date: endDate || maxD,
      })
      .then((res) => {
        if (!cancelled) {
          setResult(res);
          setSheetName(res.selected_sheet);
          setAmountCol(res.chosen_col);
          if (res.unpaid_members.length > 0) {
            setPickedUnpaid((prev) =>
              prev && res.unpaid_members.includes(prev) ? prev : res.unpaid_members[0],
            );
          } else {
            setPickedUnpaid(null);
          }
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
    appState.music_camp.loaded,
    appState.music_camp.filename,
    appState.work_state,
    sheetName,
    amountCol,
    tolerance,
    startDate,
    endDate,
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
      const res = await sheetsSync.writeReconciliation(snap.sheetsConfig, {
        sheetName: '뮤직캠프 정산',
        roundName: '뮤직캠프 정산',
        isPersonalized: true,
        targetAmount: 0,
        surchargeAmount: 0,
        memberStatus: snap.memberStatus,
        workState: latest.work_state,
      });
      lastSyncedSigRef.current = snap.sig;
      if (isMountedRef.current) {
        if (res.syncMeta && onSheetsConfigChange) {
          const updated: SheetsConfig = {
            ...snap.sheetsConfig,
            sheetNames: snap.sheetsConfig.sheetNames.includes(res.sheetName)
              ? snap.sheetsConfig.sheetNames
              : [...snap.sheetsConfig.sheetNames, res.sheetName],
            lastSyncedAt: res.syncMeta.updatedAt,
          };
          saveSheetsConfig(updated);
          onSheetsConfigChange(updated);
        }
        onSheetsSynced?.(latest.work_state);
        toast.success(`구글 시트 '${res.sheetName}' 탭이 앱과 자동 동기화되었습니다.`);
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

  // 앱의 뮤캠 정산 표가 바뀌면 마지막 클릭 1.5초 뒤 단일 큐로 딱 1번 자동 동기화
  useEffect(() => {
    if (
      appState.data_mode !== 'real' ||
      !result ||
      loading ||
      !sheetsConfig ||
      !isSheetsReady(sheetsConfig)
    ) {
      return;
    }
    const sig = JSON.stringify(result.member_status.map((r) => [r.이름, r.납부여부, r.구분, r.납부금액]));
    latestSyncSnapshotRef.current = { memberStatus: result.member_status, sig, sheetsConfig };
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
  }, [hasUnsyncedChanges, appState.data_mode, result, loading]);

  useEffect(() => {
    if (!result || !pickedUnpaid) {
      setDmMessage('');
      return;
    }
    const amt = result.member_targets[pickedUnpaid] ?? 0;
    api
      .buildReminder({
        round_name: '뮤직캠프 정산금',
        target_amount: amt,
        unpaid_members: [pickedUnpaid],
        deadline_note: '',
        surcharge_note: amt > 0 ? `기한 초과 시 10% 할증 (${fmtKRW(amt + Math.round(amt * 0.1))})` : '기한 초과 시 10% 할증',
        account_note: '우리 1005-903-992337 (성균관대 오케스트라)',
      })
      .then((r) => setDmMessage(r.message))
      .catch(() => {});
  }, [result, pickedUnpaid]);

  const handleUpload = async (files: File | File[] | null) => {
    const file = Array.isArray(files) ? files[0] : files;
    if (!file) return;
    setUploading(true);
    try {
      const next = await api.uploadMusicCamp(file);
      onStateChange(next);
      toast.success(`${file.name} 차등 정산표를 불러왔습니다.`);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setUploading(false);
    }
  };

  const handleRemoveFile = async () => {
    const next = await api.deleteMusicCamp();
    onStateChange(next);
    setResult(null);
    toast.info('차등 정산표를 삭제했습니다.');
  };

  const handleManualLink = async (txId: number, member: string, amount: number) => {
    const next = await api.manualLink('mc', txId, member, amount);
    onStateChange(next);
    toast.success(`${member} 단원 뮤캠 완납 반영 (${fmtKRW(amount)})`, {
      action: {
        label: '되돌리기',
        onClick: async () => {
          onStateChange(await api.undoWork('mc', txId));
          toast.info(`${member} 단원 완납 반영을 취소했습니다.`);
        },
      },
    });
  };

  const handleIgnore = async (txId: number) => {
    const next = await api.ignoreTx('mc', [txId]);
    onStateChange(next);
    toast.info('해당 입금을 뮤직캠프 정산에서 제외했습니다.', {
      action: {
        label: '되돌리기',
        onClick: async () => {
          onStateChange(await api.undoWork('mc', txId));
          toast.info('제외 처리를 되돌렸습니다.');
        },
      },
    });
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      await api.exportMusicCamp({
        sheet_name: sheetName,
        amount_col_name: amountCol,
        tolerance,
        start_date: startDate || minD,
        end_date: endDate || maxD,
      });
      toast.success('뮤직캠프_정산결과.xlsx 저장을 시작했습니다.');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setExporting(false);
    }
  };

  const filteredRows = useMemo(() => {
    const rows = result?.member_status ?? [];
    if (filterMode === 'unpaid') return rows.filter((r) => r.납부여부 === 'x');
    if (filterMode === 'paid') return rows.filter((r) => r.납부여부 === 'o');
    if (filterMode === 'special') {
      return rows.filter((r) => ['완납(반올림)', '분할완납', '수동완납'].includes(String(r.구분)));
    }
    return rows;
  }, [result, filterMode]);

  const { sortedData, sortConfig } = useTableSortableState<MemberStatusRow>({
    data: filteredRows,
    defaultSort: [],
  });
  const sortPlugin = useTableSortable<MemberStatusRow>(sortConfig);
  const mcPagPlugin = useTablePagination<MemberStatusRow>({
    page: mcPage,
    onPageChange: setMcPage,
    totalItems: sortedData.length,
    pageSize: mcPageSize,
    size: 'sm',
  });
  const pagedMc = sortedData.slice((mcPage - 1) * mcPageSize, mcPage * mcPageSize);

  useEffect(() => {
    setMcPage(1);
  }, [filterMode, result]);

  const columns: TableColumn<MemberStatusRow>[] = useMemo(
    () => [
      {
        key: '이름',
        header: '단원명',
        sortable: true,
        width: pixel(105),
        renderCell: (row) => <Text weight="semibold">{row.이름}</Text>,
      },
      {
        key: '납부여부',
        header: '상태',
        sortable: true,
        width: pixel(120),
        renderCell: (row) => (
          <HStack gap={1.5} align="center">
            <StatusDot
              variant={row.납부여부 === 'o' ? 'success' : 'error'}
              label={row.납부여부 === 'o' ? '완납' : '미납'}
            />
            <Text type="label">{row.구분 || (row.납부여부 === 'o' ? '완납' : '미납')}</Text>
          </HStack>
        ),
      },
      {
        key: '청구금액',
        header: '청구금액',
        sortable: true,
        align: 'end',
        width: pixel(115),
        renderCell: (row) => <Text hasTabularNumbers>{fmtKRW(Number(row.청구금액 ?? 0))}</Text>,
      },
      {
        key: '납부금액',
        header: '납부금액',
        sortable: true,
        align: 'end',
        width: pixel(115),
        renderCell: (row) => (
          <Text weight="semibold" hasTabularNumbers>
            {fmtKRW(row.납부금액)}
          </Text>
        ),
      },
      {
        key: '차액',
        header: '차액',
        sortable: true,
        align: 'end',
        width: pixel(100),
        renderCell: (row) => {
          const diff = Number(row.차액 ?? 0);
          return (
            <Text color={diff === 0 ? 'secondary' : 'accent'} hasTabularNumbers>
              {diff === 0 ? '-' : fmtKRW(diff, true)}
            </Text>
          );
        },
      },
      {
        key: '매칭방식',
        header: '매칭 방식',
        width: pixel(145),
        renderCell: (row) =>
          row.매칭방식 ? <Token label={String(row.매칭방식)} color="teal" size="sm" /> : <Text color="secondary">-</Text>,
      },
      {
        key: '입금일시',
        header: '입금일시',
        width: pixel(160),
        renderCell: (row) => (
          <Text type="supporting" color="secondary" hasTabularNumbers>
            {row.입금일시 || '-'}
          </Text>
        ),
      },
      {
        key: '기재내용',
        header: '기재내용',
        renderCell: (row) => <Text type="supporting">{String(row['입금자명(원본)'] || row.기재내용 || '-')}</Text>,
      },
      {
        key: '_override',
        header: '조정',
        width: pixel(100),
        align: 'end',
        renderCell: (row) => {
          const curOv = appState.work_state.mc_member_overrides?.[row.이름];
          if (curOv) {
            return (
              <Button
                label="복원"
                variant="ghost"
                size="sm"
                onClick={async () => {
                  const prevOv = curOv;
                  const next = await api.setMemberOverride('mc', row.이름, null);
                  onStateChange(next);
                  toast.info(`${row.이름} 단원 수동 조정을 되돌렸습니다.`, {
                    action: {
                      label: '다시 적용',
                      onClick: async () => {
                        onStateChange(await api.setMemberOverride('mc', row.이름, prevOv));
                      },
                    },
                  });
                }}
              />
            );
          }
          const isPaid = row.납부여부 === 'o';
          return (
            <Button
              label={isPaid ? '미납' : '완납'}
              variant={isPaid ? 'ghost' : 'secondary'}
              size="sm"
              onClick={async () => {
                const nextStatus = isPaid ? 'unpaid' : 'paid';
                const next = await api.setMemberOverride('mc', row.이름, nextStatus);
                onStateChange(next);
                toast.success(
                  `${row.이름} 단원을 ${nextStatus === 'paid' ? '수동 완납' : '미납'} 처리했습니다.`,
                  {
                    action: {
                      label: '되돌리기',
                      onClick: async () => {
                        onStateChange(await api.setMemberOverride('mc', row.이름, null));
                      },
                    },
                  },
                );
              }}
            />
          );
        },
      },
    ],
    [appState.work_state.mc_member_overrides],
  );

  if (!appState.music_camp.loaded) {
    return (
      <Card padding={6} elevation="low">
        <VStack gap={4} maxWidth={640} style={{ marginInline: 'auto' }}>
          <EmptyState
            icon={<FileSpreadsheet size={32} />}
            title="뮤직캠프·MT 개인별 차등 정산표 업로드"
            description="공동비용·버스·숙박·선입금에 따라 단원마다 내야 할 금액이 다른 엑셀(.xlsx)을 올리면 1원 단위로 자동 대조합니다. ('이름' 열과 개인별 청구금액 열 포함)"
            isCompact
          />
          <VStack gap={2}>
            <Text type="label" weight="semibold">
              엑셀 양식 예시 (1행 = 1명)
            </Text>
            <Table<{ 이름: string; 파트: string; 금액: string }>
              data={[
                { 이름: '홍길동', 파트: '첼로', 금액: '152,000' },
                { 이름: '김철수', 파트: '바이올린', 금액: '131,500' },
                { 이름: '이영희', 파트: '플루트', 금액: '98,000' },
              ]}
              columns={[
                { key: '이름', header: '이름', renderCell: (r) => <Text weight="semibold">{r.이름}</Text> },
                { key: '파트', header: '파트', renderCell: (r) => <Text color="secondary">{r.파트}</Text> },
                {
                  key: '금액',
                  header: '이번에 내셔야 하는 금액',
                  align: 'end',
                  renderCell: (r) => <Text hasTabularNumbers>{r.금액}</Text>,
                },
              ]}
              idKey="이름"
              density="compact"
            />
            <Text type="supporting" color="secondary">
              ① 정산표 엑셀 업로드 → ② 금액 열 자동 감지(필요 시 선택) → ③ 입금내역 1원 단위 대조
            </Text>
          </VStack>
          <FileInput
            label="차등 정산표 엑셀 (.xlsx)"
            mode="dropzone"
            accept=".xlsx"
            value={null}
            onChange={handleUpload}
            isLoading={uploading}
            placeholder="뮤직캠프 정산표 .xlsx 파일을 여기에 끌어다 놓거나 클릭하세요"
          />
        </VStack>
      </Card>
    );
  }

  const ms = result?.summary;
  const rate = ms && ms.total_members > 0 ? (ms.paid_count / ms.total_members) * 100 : 0;

  return (
    <VStack gap={5}>
      <Card padding={4} elevation="low">
        <VStack gap={3}>
          <HStack justify="between" align="center" wrap="wrap" gap={2}>
            <HStack gap={2} align="center">
              <FileSpreadsheet size={18} />
              <Heading level={3} style={{ letterSpacing: '-0.018em' }}>{appState.music_camp.filename}</Heading>
              <Badge label={`${appState.music_camp.count}명`} variant="success" />
              {loading && <Spinner size="sm" />}
            </HStack>

            <HStack gap={2} wrap="wrap">
              <Button
                label="정산표 지우기"
                variant="ghost"
                size="sm"
                icon={<Trash2 size={14} />}
                onClick={handleRemoveFile}
              />
              {sheetsConfig && isSheetsReady(sheetsConfig) && (
                <Button
                  label={hasUnsyncedChanges ? '구글 시트에 반영 · 미반영' : '구글 시트에 반영'}
                  variant={hasUnsyncedChanges ? 'primary' : 'secondary'}
                  size="sm"
                  icon={<CloudUpload size={15} />}
                  isLoading={syncingSheet}
                  isDisabled={!result || loading || appState.data_mode === 'sample'}
                  tooltip={
                    appState.data_mode === 'sample'
                      ? '샘플 체험 모드에서는 실제 구글 시트에 반영할 수 없습니다.'
                      : hasUnsyncedChanges
                        ? '아직 구글 시트에 저장되지 않은 변경 사항이 있습니다.'
                        : undefined
                  }
                  onClick={async () => {
                    if (!result || !sheetsConfig || appState.data_mode === 'sample') return;
                    setSyncingSheet(true);
                    try {
                      const latest = await api.getState();
                      const res = await sheetsSync.writeReconciliation(sheetsConfig, {
                        sheetName: '뮤직캠프 정산',
                        roundName: '뮤직캠프 정산',
                        isPersonalized: true,
                        targetAmount: 0,
                        surchargeAmount: 0,
                        memberStatus: result.member_status,
                        workState: latest.work_state,
                      });
                      if (res.syncMeta && onSheetsConfigChange) {
                        const updated: SheetsConfig = {
                          ...sheetsConfig,
                          sheetNames: sheetsConfig.sheetNames.includes(res.sheetName)
                            ? sheetsConfig.sheetNames
                            : [...sheetsConfig.sheetNames, res.sheetName],
                          lastSyncedAt: res.syncMeta.updatedAt,
                        };
                        saveSheetsConfig(updated);
                        onSheetsConfigChange(updated);
                      }
                      onSheetsSynced?.(latest.work_state);
                      toast.success(`구글 시트 '${res.sheetName}' 탭에 ${res.rowCount}명 뮤캠 정산 결과를 반영했습니다.`);
                    } catch (err) {
                      toast.error((err as Error).message);
                    } finally {
                      setSyncingSheet(false);
                    }
                  }}
                />
              )}
              <Button
                label="뮤직캠프 정산 엑셀 저장"
                variant="primary"
                size="sm"
                icon={<Download size={15} />}
                isLoading={exporting}
                isDisabled={!result}
                onClick={handleExport}
              />
            </HStack>
          </HStack>

          <Collapsible
            defaultIsOpen={false}
            trigger={
              <HStack gap={1.5} align="center" wrap="wrap">
                <SlidersHorizontal size={14} />
                <Text type="label" weight="semibold" hasTabularNumbers>
                  열: {result?.chosen_col ?? amountCol ?? '자동'} · 허용 {fmtKRW(tolerance)} · {startDate.slice(5)} ~ {endDate.slice(5)}
                </Text>
                <Text type="supporting" color="secondary">
                  (시트·금액열·기간 상세 설정)
                </Text>
              </HStack>
            }
          >
            <VStack paddingBlockStart={3}>
              <Grid columns={{ minWidth: 165, max: 5 }} gap={3}>
                <Selector
                  label="정산 시트"
                  options={(result?.sheets ?? appState.music_camp.sheets).map((s) => ({ value: s, label: s }))}
                  value={sheetName ?? undefined}
                  onChange={(v) => {
                    setSheetName(v);
                    setAmountCol(null);
                  }}
                  size="sm"
                />
                <Selector
                  label="청구 금액 열"
                  options={(result?.amount_cols ?? appState.music_camp.amount_cols).map((c) => ({
                    value: c,
                    label: c,
                  }))}
                  value={amountCol ?? undefined}
                  onChange={(v) => setAmountCol(v)}
                  size="sm"
                />
                <NumberInput
                  label="반올림 허용"
                  value={tolerance}
                  onChange={(v) => setTolerance(Math.max(0, v))}
                  min={0}
                  step={100}
                  units="원"
                  isIntegerOnly
                  size="sm"
                  labelTooltip="28,515원을 29,000원으로 올려 보낸 소액 반올림 입금을 자동 완납으로 인정합니다."
                />
                <DateInput
                  label="시작일"
                  value={asIsoDate(startDate)}
                  onChange={(v) => v && setStartDate(v)}
                  min={asIsoDate(minD)}
                  max={asIsoDate(maxD)}
                  format="system_date"
                  size="sm"
                />
                <DateInput
                  label="종료일"
                  value={asIsoDate(endDate)}
                  onChange={(v) => v && setEndDate(v)}
                  min={asIsoDate(minD)}
                  max={asIsoDate(maxD)}
                  format="system_date"
                  size="sm"
                />
              </Grid>
            </VStack>
          </Collapsible>
        </VStack>
      </Card>

      {errorMsg && <Banner status="error" title="차등 정산 오류" description={errorMsg} />}

      {ms && (
        <Grid columns={{ minWidth: 145, max: 5 }} gap={3}>
          <KpiCard
            label="정산 인원"
            value={`${ms.total_members}명`}
            numericValue={ms.total_members}
            suffix="명"
            subtext={`열: ${result?.chosen_col ?? ''}`}
          />
          <KpiCard
            label="완납"
            value={`${ms.paid_count}명`}
            numericValue={ms.paid_count}
            suffix="명"
            accent="success"
            subtext={`납부율 ${rate.toFixed(1)}% · 반올림 ${ms.late_count}명`}
            progress={{ value: ms.paid_count, max: ms.total_members, label: '납부율', variant: 'success' }}
          />
          <KpiCard
            label="미납"
            value={`${ms.unpaid_count}명`}
            numericValue={ms.unpaid_count}
            suffix="명"
            accent={ms.unpaid_count > 0 ? 'error' : 'success'}
            subtext={ms.unpaid_count > 0 ? '하차·합산 여부 확인' : '전원 완납'}
          />
          <KpiCard
            label="합산·차액 검토"
            value={`${ms.review_count}건`}
            numericValue={ms.review_count}
            suffix="건"
            accent={ms.review_count > 0 ? 'warning' : 'default'}
            subtext="초과·유사 금액 입금"
          />
          <KpiCard
            label="총 수납액"
            value={fmtKRW(ms.collected_amount)}
            numericValue={ms.collected_amount}
            suffix="원"
            accent="accent"
            featured
            subtext={`총 청구액 ${fmtKRW(ms.expected_base_amount)}`}
          />
        </Grid>
      )}

      {result && result.review_tx.length > 0 && (
        <ReviewQueue
          contextKey={`${sheetName ?? ''}__${amountCol ?? ''}`}
          reviewRows={result.review_tx}
          unpaidMembers={result.unpaid_members}
          allMembers={Object.keys(result.member_targets)}
          defaultRecognizedAmount={(m, amt) => Math.min(amt, result.member_targets[m] ?? amt)}
          ignoreLabel="뮤캠 제외"
          amountLabel="뮤캠 인정액"
          p1BannerTitle={`합산·차액 입금 의심 ${result.review_tx.length}건`}
          p1BannerDesc="다른 회비와 묶어 보낸 입금을 확인하고 뮤직캠프 해당분만 완납 반영하세요."
          onConfirmLink={handleManualLink}
          onIgnore={handleIgnore}
        />
      )}

      {result && (
        <Card padding={0} elevation="low">
          <VStack gap={0}>
            <Toolbar
              label="뮤직캠프 정산 필터"
              size="sm"
              dividers={['bottom']}
              startContent={
                <HStack gap={2} align="center" wrap="wrap">
                  <Heading level={3} style={{ letterSpacing: '-0.018em' }}>단원별 차등 정산 현황</Heading>
                  <Badge label={`${filteredRows.length}명`} variant="neutral" />
                  <SegmentedControl
                    label="필터"
                    value={filterMode}
                    onChange={(v) => setFilterMode(v as typeof filterMode)}
                    size="sm"
                  >
                    <SegmentedControlItem value="all" label="전체" />
                    <SegmentedControlItem value="unpaid" label={`미납 (${ms?.unpaid_count ?? 0})`} />
                    <SegmentedControlItem value="paid" label={`완납 (${ms?.paid_count ?? 0})`} />
                    <SegmentedControlItem value="special" label="반올림·분할·수동" />
                  </SegmentedControl>
                </HStack>
              }
            />
            <Table<MemberStatusRow>
              data={pagedMc}
              columns={columns}
              idKey="이름"
              density="compact"
              hasHover
              plugins={{ sort: sortPlugin, pagination: mcPagPlugin }}
            />
          </VStack>
        </Card>
      )}

      {result && (
        <Card padding={4} elevation="low">
          <Collapsible
            defaultIsOpen={false}
            trigger={
              <HStack justify="between" align="center" width="100%" gap={2} wrap="wrap">
                <HStack gap={2} align="center">
                  <MessageSquareText size={17} />
                  <Heading level={3} style={{ letterSpacing: '-0.018em' }}>미납자 개인별 청구 안내문</Heading>
                  <Badge
                    label={result.unpaid_members.length > 0 ? `미납 ${result.unpaid_members.length}명` : '전원 완납'}
                    variant={result.unpaid_members.length > 0 ? 'warning' : 'success'}
                  />
                </HStack>
                <Text type="supporting" color="secondary">
                  클릭해 개인별 금액 안내문 복사
                </Text>
              </HStack>
            }
          >
            <VStack gap={3} paddingBlockStart={3}>
              <Divider />
              {result.unpaid_members.length > 0 ? (
                <VStack gap={3}>
                  <HStack gap={3} align="end" wrap="wrap">
                    <Selector
                      label="안내할 단원 선택 (개인 청구액 자동 반영)"
                      options={result.unpaid_members.map((u) => ({
                        value: u,
                        label: `${u} (${fmtKRW(result.member_targets[u])})`,
                      }))}
                      value={pickedUnpaid ?? undefined}
                      onChange={(v) => setPickedUnpaid(v)}
                      size="sm"
                      width={280}
                    />
                  </HStack>
                  <CodeBlock
                    code={dmMessage}
                    title={pickedUnpaid ? `${pickedUnpaid} 단원 개인톡 안내문` : '안내문'}
                    language="plaintext"
                    hasLanguageLabel={false}
                    hasCopyButton
                    isWrapped
                    width="100%"
                    onCopy={() => toast.success('개인별 안내문을 복사했습니다.')}
                  />
                </VStack>
              ) : (
                <HStack gap={1.5} align="center">
                  <CheckCircle2 size={16} />
                  <Text color="accent" weight="medium">
                    전원 완납되었습니다.
                  </Text>
                </HStack>
              )}
            </VStack>
          </Collapsible>
        </Card>
      )}
    </VStack>
  );
}


import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, MotionConfig } from 'motion/react';
import { Toaster, toast } from 'sonner';
import { AppShell } from '@astryxdesign/core/AppShell';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { Divider } from '@astryxdesign/core/Divider';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { IconButton } from '@astryxdesign/core/IconButton';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Selector } from '@astryxdesign/core/Selector';
import { SideNav, SideNavItem, SideNavSection } from '@astryxdesign/core/SideNav';
import { Spinner } from '@astryxdesign/core/Spinner';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { Theme } from '@astryxdesign/core/theme';
import { TopNav } from '@astryxdesign/core/TopNav';
import { VStack } from '@astryxdesign/core/VStack';
import {
  BarChart3,
  ClipboardCheck,
  Cloud,
  Command as CommandIcon,
  Database,
  ExternalLink,
  FileSpreadsheet,
  History,
  Lock,
  Moon,
  RotateCcw,
  Search,
  Sun,
  Tent,
  Trash2,
  Upload,
  Users,
} from 'lucide-react';
import { api } from './api';
import { useIsNarrow } from './hooks';
import { CommandPalette } from './components/CommandPalette';
import { InteractiveEmblem } from './components/InteractiveEmblem';
import { ManualHistoryModal } from './components/ManualHistoryModal';
import { OnboardingView } from './components/OnboardingView';
import { SheetsSyncPanel } from './components/SheetsSyncPanel';
import {
  clearPendingAutoConnectUrl,
  clearSheetsConfig,
  consumeAutoConnectUrlFromLocation,
  defaultSheetsConfig,
  isSheetsReady,
  loadSheetsConfig,
  saveSheetsConfig,
  sheetsSync,
  type SheetsConfig,
} from './engine/sheetsSync';
import { DuesPage } from './pages/DuesPage';
import { LedgerPage } from './pages/LedgerPage';
import { MusicCampPage } from './pages/MusicCampPage';
import { SearchPage } from './pages/SearchPage';
import skkuoEmblem from './assets/skkuo_emblem.png';
import { skkuoBrandTheme } from './themes/skkuo-brand';
import type { AppStatePayload } from './types';

type ActiveTab = 'dues' | 'music_camp' | 'ledger' | 'search';

const TAB_META: Record<ActiveTab, { title: string; subtitle: string }> = {
  dues: {
    title: '연주회비 대조',
    subtitle: '우리은행 입금 내역과 단원 명단을 자동 대조하고 분할·할증·예외를 검토합니다.',
  },
  music_camp: {
    title: '뮤직캠프 차등정산',
    subtitle: '단원별 청구 금액이 다른 정산표 엑셀을 1원 단위로 대조합니다.',
  },
  ledger: {
    title: '수입·지출 결산',
    subtitle: '기간별 카테고리를 자동 분류하고 수식이 포함된 결산 보고서를 생성합니다.',
  },
  search: {
    title: '거래내역 원본 검색',
    subtitle: '입금자명, 메모, 정확한 금액으로 전체 거래내역을 즉시 조회합니다.',
  },
};

const SERIF_STYLE = {
  fontFamily: '"Cormorant Garamond", "Noto Serif KR", Georgia, serif',
  letterSpacing: '0.01em',
} as const;

function LedgerWorkspace({
  colorMode,
  onToggleColorMode,
}: {
  colorMode: 'light' | 'dark';
  onToggleColorMode: () => void;
}) {
  const isCompactNav = useIsNarrow(1023);
  const [appState, setAppState] = useState<AppStatePayload | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>('dues');
  const [reviewBadgeCount, setReviewBadgeCount] = useState<number>(0);
  const [rosterDraft, setRosterDraft] = useState('');
  const [uploadingBank, setUploadingBank] = useState(false);
  const [uploadingRoster, setUploadingRoster] = useState(false);
  const [sheetsConfig, setSheetsConfig] = useState<SheetsConfig>(loadSheetsConfig);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [manualModalOpen, setManualModalOpen] = useState(false);
  const [searchSeed, setSearchSeed] = useState('');
  const [isSideNavCollapsed, setIsSideNavCollapsed] = useState(false);
  const [hasUnsyncedChanges, setHasUnsyncedChanges] = useState(false);
  const syncedWorkHashRef = useRef<string>('');
  const autoPushingRef = useRef(false);
  const lastPullTsRef = useRef<number>(0);
  const [wipeProgress, setWipeProgress] = useState(0);
  const wipeTimerRef = useRef<number | null>(null);
  const wipeStartRef = useRef<number>(0);

  const bankInputRef = useRef<HTMLInputElement | null>(null);
  const rosterInputRef = useRef<HTMLInputElement | null>(null);

  const cancelWipeHold = () => {
    if (wipeTimerRef.current !== null) {
      window.clearInterval(wipeTimerRef.current);
      wipeTimerRef.current = null;
    }
    setWipeProgress(0);
  };

  const startWipeHold = () => {
    cancelWipeHold();
    const DURATION_MS = 2000;
    wipeStartRef.current = Date.now();
    wipeTimerRef.current = window.setInterval(() => {
      const elapsed = Date.now() - wipeStartRef.current;
      const pct = Math.min(100, Math.round((elapsed / DURATION_MS) * 100));
      setWipeProgress(pct);
      if (elapsed >= DURATION_MS) {
        cancelWipeHold();
        void handleWipeAll();
      }
    }, 30);
  };

  useEffect(() => () => cancelWipeHold(), []);

  // 구글 시트 연결 중 수동 변경 발생 감지 → 1.5초 디바운스 백그라운드 자동 저장(sync_push)
  useEffect(() => {
    if (!appState) return;
    if (appState.data_mode !== 'real' || !isSheetsReady(sheetsConfig)) {
      setHasUnsyncedChanges(false);
      return;
    }
    const curHash = JSON.stringify(appState.work_state);
    if (!syncedWorkHashRef.current) {
      syncedWorkHashRef.current = curHash;
      setHasUnsyncedChanges(false);
      return;
    }
    const dirty = curHash !== syncedWorkHashRef.current;
    setHasUnsyncedChanges(dirty);
    if (!dirty) return;

    const timer = window.setTimeout(async () => {
      autoPushingRef.current = true;
      try {
        const latest = await api.getState();
        const res = await sheetsSync.pushWorkState(sheetsConfig, latest.work_state);
        syncedWorkHashRef.current = JSON.stringify(latest.work_state);
        setHasUnsyncedChanges(false);
        if (res.syncMeta?.updatedAt) {
          const nextCfg: SheetsConfig = { ...sheetsConfig, lastSyncedAt: res.syncMeta.updatedAt };
          saveSheetsConfig(nextCfg);
          setSheetsConfig(nextCfg);
        }
      } catch {
        // 구버전 Apps Script 또는 일시 네트워크 오류 시 미반영 상태 유지(수동 반영 안내)
      } finally {
        autoPushingRef.current = false;
      }
    }, 1500);

    return () => window.clearTimeout(timer);
  }, [appState?.work_state, appState?.data_mode, sheetsConfig]);

  // 브라우저 탭 복귀(focus/visibilitychange) 시 상대방 최신 변경 기록 자동 동기화(sync_pull)
  useEffect(() => {
    const pullIfNewer = async () => {
      if (document.visibilityState === 'hidden') return;
      if (autoPushingRef.current || hasUnsyncedChanges) return;
      if (Date.now() - lastPullTsRef.current < 5000) return;
      const cfg = loadSheetsConfig();
      if (!isSheetsReady(cfg)) return;
      if (appState?.data_mode !== 'real') return;

      lastPullTsRef.current = Date.now();
      try {
        const syncRes = await sheetsSync.pullWorkState(cfg);
        if (
          syncRes.hasSyncData &&
          syncRes.workState &&
          syncRes.updatedAt &&
          syncRes.updatedAt !== cfg.lastSyncedAt
        ) {
          const merged = await api.importFromSheet({ workState: syncRes.workState });
          setAppState(merged);
          syncedWorkHashRef.current = JSON.stringify(merged.work_state);
          setHasUnsyncedChanges(false);
          const nextCfg: SheetsConfig = { ...cfg, lastSyncedAt: syncRes.updatedAt };
          saveSheetsConfig(nextCfg);
          setSheetsConfig(nextCfg);
          toast.info('다른 회계의 최신 변경 기록을 자동으로 동기화했습니다.');
        }
      } catch {
        // ignore transient network errors
      }
    };

    const onVisibility = () => void pullIfNewer();
    const onFocus = () => void pullIfNewer();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
    };
  }, [appState?.data_mode, hasUnsyncedChanges]);

  useEffect(() => {
    if (!hasUnsyncedChanges) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasUnsyncedChanges]);

  const markSheetsSynced = (stateOverride?: AppStatePayload) => {
    const target = stateOverride ?? appState;
    if (target) {
      syncedWorkHashRef.current = JSON.stringify(target.work_state);
    }
    setHasUnsyncedChanges(false);
  };

  useEffect(() => {
    let cancelled = false;
    api
      .getState()
      .then(async (s) => {
        if (cancelled) return;
        setAppState(s);
        setRosterDraft(s.roster_text_raw || '');
        syncedWorkHashRef.current = JSON.stringify(s.work_state);

        // 실제 모드 + 구글 시트 연결 상태면 앱 열기/새로고침 시 최신 공유 작업상태 자동 동기화
        const cfg = loadSheetsConfig();
        if (s.data_mode === 'real' && isSheetsReady(cfg)) {
          try {
            const syncRes = await sheetsSync.pullWorkState(cfg);
            if (cancelled) return;
            if (
              syncRes.hasSyncData &&
              syncRes.workState &&
              syncRes.updatedAt &&
              syncRes.updatedAt !== cfg.lastSyncedAt
            ) {
              const merged = await api.importFromSheet({ workState: syncRes.workState });
              if (cancelled) return;
              setAppState(merged);
              syncedWorkHashRef.current = JSON.stringify(merged.work_state);
              setHasUnsyncedChanges(false);
              const nextCfg: SheetsConfig = { ...cfg, lastSyncedAt: syncRes.updatedAt };
              saveSheetsConfig(nextCfg);
              setSheetsConfig(nextCfg);
              toast.info('구글 시트의 최신 공유 작업 기록을 자동으로 불러왔습니다.');
            }
          } catch {
            // 오프라인·네트워크 일시 오류 시 조용히 로컬 캐시 유지
          }
        }
      })
      .catch((err) => {
        if (!cancelled) toast.error(`서버 연결 실패: ${err.message}`);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    const runAutoConnect = async () => {
      const connectUrl = consumeAutoConnectUrlFromLocation();
      if (!connectUrl) return;
      try {
        const res = await sheetsSync.ping({ webAppUrl: connectUrl });
        if (cancelled) return;
        clearPendingAutoConnectUrl();
        const next: SheetsConfig = {
          webAppUrl: connectUrl,
          connected: true,
          spreadsheetTitle: res.spreadsheetTitle,
          sheetNames: res.sheetNames,
        };
        saveSheetsConfig(next);
        setSheetsConfig(next);
        toast.success(`'${res.spreadsheetTitle}' 구글 시트가 자동 연결되었습니다.`);
      } catch (err) {
        if (cancelled) return;
        clearPendingAutoConnectUrl();
        const fallback: SheetsConfig = {
          webAppUrl: connectUrl,
          connected: false,
          spreadsheetTitle: '',
          sheetNames: [],
        };
        saveSheetsConfig(fallback);
        setSheetsConfig(fallback);
        toast.error(`구글 시트 자동 연결 실패: ${(err as Error).message}`);
      }
    };

    void runAutoConnect();
    const onHashChange = () => {
      void runAutoConnect();
    };
    window.addEventListener('hashchange', onHashChange);
    return () => {
      cancelled = true;
      window.removeEventListener('hashchange', onHashChange);
    };
  }, []);

  const handleModeChange = async (mode: string) => {
    try {
      const next = await api.setMode(mode as 'real' | 'sample');
      setAppState(next);
      toast.info(
        mode === 'sample'
          ? '익명 샘플 데이터를 불러왔습니다. (2차 연주회비 프리셋 권장)'
          : '실제 파일 업로드 모드로 전환했습니다.',
      );
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const uploadBankFile = async (file: File) => {
    setUploadingBank(true);
    try {
      const next = await api.uploadBank(file);
      setAppState(next);
      toast.success(`${file.name} (${next.bank.count.toLocaleString('ko-KR')}건) 불러오기 완료`);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setUploadingBank(false);
    }
  };

  const handleBankFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await uploadBankFile(file);
  };

  const handleRosterFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadingRoster(true);
    try {
      const next = await api.uploadRoster(file);
      setAppState(next);
      toast.success(`${file.name} (단원 ${next.roster.count}명) 불러오기 완료`);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setUploadingRoster(false);
    }
  };

  const handleRosterTextApply = async () => {
    try {
      const next = await api.setRosterText(rosterDraft);
      setAppState(next);
      toast.success(`단원 ${next.roster.count}명을 명단에 적용했습니다.`);
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleResetWork = async () => {
    const sheetsConnected = appState?.data_mode === 'real' && isSheetsReady(sheetsConfig);
    const message =
      appState?.data_mode === 'sample'
        ? '샘플 체험 모드의 수동 작업 기록을 초기화할까요?'
        : sheetsConnected
          ? '⚠️ 잠깐! 지난 연주회 구글 시트를 [파일 → 사본 만들기]로 먼저 백업하셨나요?\n\n확인을 누르면:\n• 이 PC의 수동 완납·제외·카테고리 수정·명단 고정 기록이 초기화됩니다.\n• 연결된 구글 시트의 지난 연주회 데이터가 정리되고, 기본 뼈대 6개 탭(1·2·3차 연주회비·뮤직캠프·지출 내역·후원 목록)만 깔끔하게 새로 세팅됩니다.\n(구글 시트 연결은 유지되며, 실수로 지워도 구글 시트 [파일 → 버전 기록]에서 복구할 수 있습니다.)'
          : '⚠️ 새 연주회를 시작하기 전에 지난 연주회 정산 파일(엑셀·구글 시트 사본)을 백업하셨나요?\n\n수동 완납 반영, 회비 제외, 카테고리 수정 및 차수별 명단 고정 기록을 모두 초기화할까요?';
    const ok = window.confirm(message);
    if (!ok) return;

    const next = await api.resetWork();
    setAppState(next);
    markSheetsSynced(next);

    if (sheetsConnected) {
      try {
        const res = await sheetsSync.resetSyncState(sheetsConfig);
        const updatedCfg: SheetsConfig = {
          ...sheetsConfig,
          sheetNames: res.sheetNames ?? ['시트1'],
        };
        saveSheetsConfig(updatedCfg);
        setSheetsConfig(updatedCfg);
        toast.success('초기화 완료! 로컬 기록을 비우고 구글 시트를 기본 6개 뼈대 탭으로 새로 세팅했습니다.');
      } catch {
        toast.warning(
          '로컬 기록은 초기화되었으나, 구글 시트 초기화에 실패했습니다. (Apps Script를 최신 버전으로 배포해 주세요)',
        );
      }
    } else {
      toast.info('수동 완납 반영 및 회비 제외 기록을 초기화했습니다.');
    }
  };

  const handleWipeAll = async () => {
    const next = await api.clearAllCache();
    clearSheetsConfig();
    setSheetsConfig(defaultSheetsConfig());
    setAppState(next);
    markSheetsSynced(next);
    setRosterDraft('');
    toast.info('캐시된 모든 업로드 파일, 작업 기록, 구글 시트 연결 정보를 PC에서 삭제했습니다.');
  };

  if (!appState) {
    return (
      <VStack align="center" justify="center" height="100vh" gap={3}>
        <Spinner size="lg" />
        <Text color="secondary">SKKUO 회계 장부를 불러오는 중...</Text>
      </VStack>
    );
  }

  const roundManualLinksCount = Object.values(appState.work_state.manual_links_by_round ?? {}).reduce(
    (sum, m) => sum + Object.keys(m).length,
    0,
  );
  const roundIgnoredCount = Object.values(appState.work_state.ignored_tx_by_round ?? {}).reduce(
    (sum, arr) => sum + arr.length,
    0,
  );
  const roundRosterEditCount =
    Object.values(appState.work_state.roster_added_by_round ?? {}).reduce((s, a) => s + a.length, 0) +
    Object.values(appState.work_state.roster_removed_by_round ?? {}).reduce((s, a) => s + a.length, 0) +
    Object.keys(appState.work_state.roster_snapshot_by_round ?? {}).length;
  const manualTotal =
    Object.keys(appState.work_state.manual_links).length +
    appState.work_state.ignored_tx_ids.length +
    roundManualLinksCount +
    roundIgnoredCount +
    roundRosterEditCount +
    Object.keys(appState.work_state.mc_manual_links).length +
    (appState.work_state.mc_ignored_tx_keys?.length ?? appState.work_state.mc_ignored_tx_ids.length) +
    Object.keys(appState.work_state.dues_member_overrides ?? {}).length +
    Object.keys(appState.work_state.mc_member_overrides ?? {}).length +
    Object.keys(appState.work_state.expense_cat_overrides ?? {}).length +
    Object.keys(appState.work_state.income_cat_overrides ?? {}).length;

  const sideNav = (
    <SideNav
      collapsible={{
        isCollapsed: isSideNavCollapsed,
        onCollapsedChange: setIsSideNavCollapsed,
        hasButton: true,
        buttonLabel: isSideNavCollapsed ? '사이드바 펼치기' : '사이드바 접기',
      }}
      resizable={{ defaultWidth: 264, minWidth: 236, maxWidth: 320 }}
      header={
        isSideNavCollapsed ? (
          <HStack align="center" justify="center" paddingBlock={2} width="100%">
            <InteractiveEmblem size={30} />
          </HStack>
        ) : (
          <HStack gap={2} align="center" padding={2}>
            <InteractiveEmblem size={36} />
            <VStack gap={0}>
              <Text type="large" size="xl" weight="bold" style={SERIF_STYLE}>
                SKKUO
              </Text>
              <Text type="supporting" color="secondary" size="xsm">
                회계 장부 · Sungkyunkwan Univ. Orchestra
              </Text>
            </VStack>
          </HStack>
        )
      }
      footer={
        isSideNavCollapsed ? (
          <VStack gap={1} align="center" paddingBlock={2}>
            <IconButton
              label="데이터 관리 열기"
              tooltip="사이드바를 열어 초기화·데이터 관리 메뉴를 봅니다."
              icon={<Lock size={15} />}
              variant="ghost"
              size="sm"
              onClick={() => setIsSideNavCollapsed(false)}
            />
          </VStack>
        ) : (
          <VStack gap={2} padding={2}>
            <Collapsible
              defaultIsOpen={false}
              trigger={
                <HStack gap={1.5} align="center">
                  <RotateCcw size={12} />
                  <Text type="supporting" color="secondary" size="xsm">
                    새 연주회 초기화 · 데이터 관리
                  </Text>
                </HStack>
              }
            >
              <VStack gap={2} paddingBlockStart={2}>
                <VStack gap={1}>
                  <Text type="supporting" color="secondary" size="xsm">
                    연주회가 끝나고 새 연주회를 시작할 때 한 번 눌러주세요. (구글 시트 연결은 유지)
                  </Text>
                  <Button
                    label="새 연주회 시작 · 수동 기록 초기화"
                    variant="secondary"
                    size="sm"
                    width="100%"
                    icon={<RotateCcw size={13} />}
                    isDisabled={manualTotal === 0 && !(appState.data_mode === 'real' && isSheetsReady(sheetsConfig))}
                    onClick={handleResetWork}
                  />
                </VStack>
                <Divider />
                <VStack gap={1}>
                  <Text type="supporting" color="secondary" size="xsm">
                    공용 PC 사용 후 파일·기록·구글 시트 연결을 완전히 지웁니다.
                  </Text>
                  <button
                    type="button"
                    onPointerDown={startWipeHold}
                    onPointerUp={cancelWipeHold}
                    onPointerLeave={cancelWipeHold}
                    onPointerCancel={cancelWipeHold}
                    style={{
                      position: 'relative',
                      overflow: 'hidden',
                      width: '100%',
                      height: 32,
                      borderRadius: 8,
                      border: '1px solid var(--color-border)',
                      background: 'var(--color-background-surface)',
                      color: wipeProgress > 0 ? '#b91c1c' : 'var(--color-text-secondary)',
                      fontSize: '0.78rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                      userSelect: 'none',
                      WebkitUserSelect: 'none',
                      touchAction: 'none',
                    }}
                  >
                    <span
                      style={{
                        position: 'absolute',
                        inset: 0,
                        width: `${wipeProgress}%`,
                        background: 'rgba(220, 38, 38, 0.18)',
                        transition: wipeProgress === 0 ? 'width 120ms ease-out' : 'none',
                        pointerEvents: 'none',
                      }}
                    />
                    <span style={{ position: 'relative', zIndex: 1 }}>
                      {wipeProgress > 0 ? `계속 누르세요... (${wipeProgress}%)` : '2초 길게 눌러 전체 삭제'}
                    </span>
                  </button>
                </VStack>
                <Divider />
                <VStack gap={0.5} align="center" paddingBlockStart={0.5}>
                  <Text type="supporting" color="secondary" size="xsm">
                    Contact · 39기 김건훈
                  </Text>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText('geonhoon2@naver.com');
                        toast.success('이메일(geonhoon2@naver.com)을 복사했습니다.');
                      } catch {
                        window.location.href = 'mailto:geonhoon2@naver.com';
                      }
                    }}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      padding: 0,
                      color: 'var(--color-text-secondary)',
                      fontSize: '0.72rem',
                      textDecoration: 'underline',
                      textUnderlineOffset: '2px',
                      cursor: 'pointer',
                    }}
                    title="클릭하여 이메일 주소 복사"
                  >
                    geonhoon2@naver.com
                  </button>
                </VStack>
              </VStack>
            </Collapsible>
            <HStack gap={1.5} align="center" justify="center">
              <Lock size={12} />
              <Text type="supporting" color="secondary" size="xsm">
                로컬 메모리 전용 · 외부 전송 없음
              </Text>
            </HStack>
          </VStack>
        )
      }
    >
      <SideNavSection title="정산 업무">
        <SideNavItem
          label="연주회비 대조"
          icon={<ClipboardCheck size={16} />}
          isSelected={activeTab === 'dues'}
          endContent={
            reviewBadgeCount > 0 ? <Badge label={String(reviewBadgeCount)} variant="warning" /> : undefined
          }
          onClick={() => setActiveTab('dues')}
        />
        <SideNavItem
          label="뮤직캠프 차등정산"
          icon={<Tent size={16} />}
          isSelected={activeTab === 'music_camp'}
          endContent={
            appState.music_camp.loaded ? <Badge label={`${appState.music_camp.count}`} variant="success" /> : undefined
          }
          onClick={() => setActiveTab('music_camp')}
        />
        <SideNavItem
          label="수입·지출 결산"
          icon={<BarChart3 size={16} />}
          isSelected={activeTab === 'ledger'}
          onClick={() => setActiveTab('ledger')}
        />
        <SideNavItem
          label="거래내역 원본 검색"
          icon={<Search size={16} />}
          isSelected={activeTab === 'search'}
          onClick={() => setActiveTab('search')}
        />
      </SideNavSection>

      <Divider />

      {isSideNavCollapsed ? (
        <SideNavSection title="도구">
          <SideNavItem
            label="데이터 소스 · 파일 업로드"
            icon={<Database size={16} />}
            onClick={() => setIsSideNavCollapsed(false)}
          />
          <SideNavItem
            label="구글 시트 연동"
            icon={<Cloud size={16} />}
            onClick={() => setIsSideNavCollapsed(false)}
          />
        </SideNavSection>
      ) : (
        <>
          <SideNavSection title="데이터 소스">
        <VStack gap={2} paddingInline={2} paddingBlock={1}>
          <SegmentedControl
            label="불러오기 방식"
            value={appState.data_mode}
            onChange={handleModeChange}
            layout="fill"
            size="sm"
          >
            <SegmentedControlItem value="real" label="실제 파일" />
            <SegmentedControlItem
              value="sample"
              label="샘플 체험"
              isDisabled={!appState.sample_available}
            />
          </SegmentedControl>

          {appState.data_mode === 'sample' ? (
            <VStack gap={1} paddingInline={1}>
              <HStack gap={1.5} align="center">
                <StatusDot variant="success" label="샘플 활성" />
                <Text type="label" weight="semibold">익명 가명 샘플 활성</Text>
              </HStack>
              <Text type="supporting" color="secondary" hasTabularNumbers>
                거래 {appState.bank.count.toLocaleString('ko-KR')}건 · 단원 {appState.roster.count}명
              </Text>
            </VStack>
          ) : (
            <Collapsible
              key={`ds-${appState.bank.loaded && appState.roster.loaded ? 'ready' : 'setup'}`}
              defaultIsOpen={!(appState.bank.loaded && appState.roster.loaded)}
              trigger={
                <HStack gap={1.5} align="center" justify="between" width="100%">
                  <HStack gap={1.5} align="center">
                    <Database size={14} />
                    <Text type="label" weight="semibold">
                      {appState.bank.loaded && appState.roster.loaded
                        ? `파일 준비됨 (${appState.roster.count}명)`
                        : '거래내역 · 명단 업로드'}
                    </Text>
                  </HStack>
                  <StatusDot
                    variant={appState.bank.loaded && appState.roster.loaded ? 'success' : 'warning'}
                    label={appState.bank.loaded && appState.roster.loaded ? '로드 완료' : '업로드 필요'}
                  />
                </HStack>
              }
            >
              <VStack
                gap={2}
                padding={2}
                style={{
                  marginTop: 6,
                  borderRadius: 10,
                  border: '1px solid var(--color-border)',
                  background: 'var(--color-background-muted)',
                }}
              >
                {/* 1. Bank Excel Slot */}
                <VStack gap={1}>
                  <HStack justify="between" align="center">
                    <Text type="label" color="secondary" weight="semibold">우리은행 거래내역</Text>
                    <HStack gap={0.5} align="center">
                      <IconButton
                        label="우리은행 기업뱅킹 열기"
                        tooltip="우리은행 기업뱅킹 열기 (새 탭)"
                        icon={<ExternalLink size={13} />}
                        variant="ghost"
                        size="sm"
                        onClick={() => window.open('https://nbi.wooribank.com/nbi/Dream?withyou=BILGN0008', '_blank', 'noopener,noreferrer')}
                      />
                      {appState.bank.loaded && (
                        <IconButton
                          label="거래내역 지우기"
                          icon={<Trash2 size={13} />}
                          variant="ghost"
                          size="sm"
                          onClick={async () => {
                            setAppState(await api.deleteBank());
                            toast.info('거래내역 파일을 제거했습니다.');
                          }}
                        />
                      )}
                    </HStack>
                  </HStack>

                  {appState.bank.loaded && (
                    <Text type="supporting" color="secondary" maxLines={1} hasTabularNumbers>
                      {appState.bank.filename} ({appState.bank.count.toLocaleString('ko-KR')}건)
                    </Text>
                  )}

                  <Button
                    label={appState.bank.loaded ? '거래내역 변경' : '거래내역 업로드 (.xlsx)'}
                    variant={appState.bank.loaded ? 'secondary' : 'primary'}
                    size="sm"
                    width="100%"
                    icon={<Upload size={14} />}
                    isLoading={uploadingBank}
                    onClick={() => bankInputRef.current?.click()}
                  />
                </VStack>

                <Divider />

                {/* 2. Roster Slot */}
                <VStack gap={1.5}>
                  <HStack justify="between" align="center">
                    <HStack gap={1.5} align="center">
                      <Users size={13} />
                      <Text type="label" color="secondary" weight="semibold">단원 명단</Text>
                    </HStack>
                    {appState.roster.loaded && (
                      <IconButton
                        label="단원 명단 지우기"
                        icon={<Trash2 size={13} />}
                        variant="ghost"
                        size="sm"
                        onClick={async () => {
                          setAppState(await api.deleteRoster());
                          setRosterDraft('');
                          toast.info('단원 명단을 제거했습니다.');
                        }}
                      />
                    )}
                  </HStack>

                  <SegmentedControl
                    label="명단 입력 방식"
                    value={appState.roster_input_mode}
                    onChange={async (v) => setAppState(await api.setRosterMode(v as 'excel' | 'text'))}
                    layout="fill"
                    size="sm"
                  >
                    <SegmentedControlItem value="excel" label="엑셀" />
                    <SegmentedControlItem value="text" label="붙여넣기" />
                  </SegmentedControl>

                  {appState.roster_input_mode === 'excel' ? (
                    <VStack gap={1.5}>
                      {appState.roster.loaded && appState.roster.source === 'excel' && (
                        <Text type="supporting" color="secondary" maxLines={1} hasTabularNumbers>
                          {appState.roster.filename} ({appState.roster.count}명)
                        </Text>
                      )}

                      {appState.roster.sheets.length > 1 && (
                        <Selector
                          label="명단 시트"
                          options={appState.roster.sheets.map((s) => ({ value: s, label: s }))}
                          value={appState.roster.selected_sheet ?? undefined}
                          onChange={async (v) => {
                            if (v) setAppState(await api.setRosterSheet(v));
                          }}
                          size="sm"
                        />
                      )}

                      <Button
                        label={
                          appState.roster.loaded && appState.roster.source === 'excel'
                            ? '명단 파일 변경'
                            : '명단 엑셀 업로드 (.xlsx)'
                        }
                        variant="secondary"
                        size="sm"
                        width="100%"
                        icon={<FileSpreadsheet size={14} />}
                        isLoading={uploadingRoster}
                        onClick={() => rosterInputRef.current?.click()}
                      />
                    </VStack>
                  ) : (
                    <VStack gap={1.5}>
                      <TextArea
                        label="단원 이름 (줄바꿈·쉼표 구분)"
                        isLabelHidden
                        placeholder={'홍길동\n김철수\n이영희'}
                        value={rosterDraft}
                        onChange={(v) => setRosterDraft(v)}
                        rows={4}
                        size="sm"
                      />
                      <Button
                        label={`명단 적용${appState.roster.source === 'text' && appState.roster.count > 0 ? ` (${appState.roster.count}명)` : ''}`}
                        variant="secondary"
                        size="sm"
                        width="100%"
                        onClick={handleRosterTextApply}
                      />
                    </VStack>
                  )}
                </VStack>
              </VStack>
            </Collapsible>
          )}
        </VStack>
      </SideNavSection>

      <div style={{ padding: '6px 8px' }}>
        <Divider />
      </div>

          <SideNavSection title="협업 동기화">
            <SheetsSyncPanel
              config={sheetsConfig}
              onConfigChange={setSheetsConfig}
              onAppStateChange={(next) => {
                setAppState(next);
                setRosterDraft(next.roster_text_raw || '');
                markSheetsSynced(next);
              }}
            />
          </SideNavSection>
        </>
      )}
    </SideNav>
  );

  const meta = TAB_META[activeTab];

  const topNav = (
    <TopNav
      label="상단 상태 바"
      heading={
        isCompactNav ? (
          <HStack gap={1.5} align="center">
            <img src={skkuoEmblem} alt="SKKUO" width={24} height={24} style={{ display: 'block' }} />
            <Text type="label" weight="bold" style={SERIF_STYLE}>
              SKKUO
            </Text>
          </HStack>
        ) : undefined
      }
      startContent={
        <HStack gap={3} align="center" wrap="wrap">
          {appState.bank.loaded && (
            <HStack gap={2} align="center">
              <Divider orientation="vertical" />
              <Text type="supporting" color="secondary" hasTabularNumbers>
                거래 <strong>{appState.bank.count.toLocaleString('ko-KR')}건</strong>
              </Text>
              <Text type="supporting" color="secondary" hasTabularNumbers>
                · {appState.bank.min_date} ~ {appState.bank.max_date}
              </Text>
              {appState.roster.loaded && (
                <Text type="supporting" color="secondary" hasTabularNumbers>
                  · 단원 <strong>{appState.roster.count}명</strong>
                </Text>
              )}
            </HStack>
          )}
        </HStack>
      }
      endContent={
        <HStack gap={1.5} align="center">
          {manualTotal > 0 && (
            <Button
              label={`수동 ${manualTotal}`}
              variant="secondary"
              size="sm"
              icon={<History size={13} />}
              onClick={() => setManualModalOpen(true)}
              tooltip="수동으로 변경한 내역을 한눈에 모아보고 개별 되돌리기"
            />
          )}
          <Button
            label={isCompactNav ? '검색' : 'Ctrl+K'}
            variant="ghost"
            size="sm"
            icon={<CommandIcon size={13} />}
            onClick={() => setCmdOpen(true)}
            tooltip="단원·금액 빠른 검색 및 메뉴 이동 (Ctrl+K / ⌘K)"
          />
          <motion.div
            key={colorMode}
            initial={{ rotate: -25, opacity: 0.6 }}
            animate={{ rotate: 0, opacity: 1 }}
            transition={{ type: 'spring', stiffness: 420, damping: 24 }}
          >
            <IconButton
              label={colorMode === 'light' ? '다크 모드로 전환' : '라이트 모드로 전환'}
              tooltip={colorMode === 'light' ? '다크 모드' : '라이트 모드'}
              icon={colorMode === 'light' ? <Moon size={16} /> : <Sun size={16} />}
              variant="ghost"
              size="sm"
              onClick={onToggleColorMode}
            />
          </motion.div>
        </HStack>
      }
    />
  );

  return (
    <>
      <input
        ref={bankInputRef}
        type="file"
        accept=".xlsx,.xls,.csv"
        style={{ display: 'none' }}
        onChange={handleBankFileSelect}
      />
      <input
        ref={rosterInputRef}
        type="file"
        accept=".xlsx"
        style={{ display: 'none' }}
        onChange={handleRosterFileSelect}
      />

      <CommandPalette
        open={cmdOpen}
        onOpenChange={setCmdOpen}
        appState={appState}
        colorMode={colorMode}
        manualTotal={manualTotal}
        onNavigate={(tab) => setActiveTab(tab)}
        onJumpToSearch={(q) => {
          setSearchSeed(q);
          setActiveTab('search');
        }}
        onToggleColorMode={onToggleColorMode}
        onModeChange={(m) => void handleModeChange(m)}
        onTriggerBankUpload={() => bankInputRef.current?.click()}
        onTriggerRosterUpload={() => rosterInputRef.current?.click()}
        onResetWork={() => void handleResetWork()}
      />

      <AppShell variant="surface" topNav={topNav} sideNav={sideNav} contentPadding={4}>
        <VStack gap={4} width="100%" maxWidth={1360} style={{ marginInline: 'auto' }}>
          {!appState.bank.loaded ? (
            <OnboardingView
              sampleAvailable={appState.sample_available}
              onUseSample={() => handleModeChange('sample')}
              onTriggerBankUpload={() => bankInputRef.current?.click()}
              onDropBankFile={(file) => void uploadBankFile(file)}
            />
          ) : (
            <AnimatePresence mode="wait">
              <motion.div
                key={activeTab}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.16, ease: 'easeOut' }}
              >
                <VStack gap={5} width="100%">
                  <VStack
                    gap={1.5}
                    paddingBlockEnd={3}
                    style={{ borderBottom: '1px solid var(--color-border)' }}
                  >
                    <HStack gap={2} align="center">
                      <span
                        aria-hidden="true"
                        style={{
                          width: '10px',
                          height: '10px',
                          borderRadius: '3px',
                          backgroundColor: 'var(--color-accent)',
                          flexShrink: 0,
                        }}
                      />
                      <Heading
                        level={1}
                        style={{
                          fontSize: '1.875rem',
                          fontWeight: 800,
                          lineHeight: 1.15,
                          letterSpacing: '-0.028em',
                        }}
                      >
                        {meta.title}
                      </Heading>
                    </HStack>
                    <Text
                      type="supporting"
                      color="secondary"
                      style={{ fontSize: '0.875rem', lineHeight: 1.45, paddingInlineStart: '18px' }}
                    >
                      {meta.subtitle}
                    </Text>
                  </VStack>

                  {activeTab === 'dues' && (
                    <DuesPage
                      appState={appState}
                      onStateChange={setAppState}
                      onReviewCountChange={setReviewBadgeCount}
                      sheetsConfig={sheetsConfig}
                      onSheetsConfigChange={setSheetsConfig}
                      hasUnsyncedChanges={hasUnsyncedChanges}
                      onSheetsSynced={() => markSheetsSynced()}
                    />
                  )}
                  {activeTab === 'music_camp' && (
                    <MusicCampPage
                      appState={appState}
                      onStateChange={setAppState}
                      sheetsConfig={sheetsConfig}
                      onSheetsConfigChange={setSheetsConfig}
                      hasUnsyncedChanges={hasUnsyncedChanges}
                      onSheetsSynced={() => markSheetsSynced()}
                    />
                  )}
                  {activeTab === 'ledger' && (
                    <LedgerPage
                      appState={appState}
                      onStateChange={setAppState}
                      sheetsConfig={sheetsConfig}
                      onSheetsConfigChange={setSheetsConfig}
                      hasUnsyncedChanges={hasUnsyncedChanges}
                      onSheetsSynced={() => markSheetsSynced()}
                    />
                  )}
                  {activeTab === 'search' && (
                    <SearchPage appState={appState} initialQuery={searchSeed} />
                  )}
                </VStack>
              </motion.div>
            </AnimatePresence>
          )}
        </VStack>
      </AppShell>

      <ManualHistoryModal
        open={manualModalOpen}
        colorMode={colorMode}
        appState={appState}
        onClose={() => setManualModalOpen(false)}
        onStateChange={setAppState}
      />
    </>
  );
}

export default function App() {
  const [colorMode, setColorMode] = useState<'light' | 'dark'>(() => {
    try {
      return (localStorage.getItem('skkuo_theme_mode') as 'light' | 'dark') || 'light';
    } catch {
      return 'light';
    }
  });

  const toggleMode = () => {
    setColorMode((prev) => {
      const next = prev === 'light' ? 'dark' : 'light';
      try {
        localStorage.setItem('skkuo_theme_mode', next);
      } catch {
        // ignore
      }
      return next;
    });
  };

  return (
    <MotionConfig reducedMotion="user">
      <Theme theme={skkuoBrandTheme} mode={colorMode}>
        <Toaster position="bottom-right" richColors closeButton theme={colorMode} />
        <LedgerWorkspace colorMode={colorMode} onToggleColorMode={toggleMode} />
      </Theme>
    </MotionConfig>
  );
}

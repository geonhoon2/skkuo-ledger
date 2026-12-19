import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { HStack } from '@astryxdesign/core/HStack';
import { Selector } from '@astryxdesign/core/Selector';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VStack } from '@astryxdesign/core/VStack';
import { Check, Cloud, CloudDownload, Copy, Link2, Unlink } from 'lucide-react';
import { api } from '../api';
import {
  buildAutoConnectLink,
  clearSheetsConfig,
  defaultSheetsConfig,
  isSheetsReady,
  saveSheetsConfig,
  type SheetsConfig,
  sheetsSync,
} from '../engine/sheetsSync';
import type { AppStatePayload } from '../types';

interface SheetsSyncPanelProps {
  config: SheetsConfig;
  onConfigChange: (next: SheetsConfig) => void;
  onAppStateChange: (next: AppStatePayload) => void;
}

export function SheetsSyncPanel({
  config,
  onConfigChange,
  onAppStateChange,
}: SheetsSyncPanelProps) {
  const [testing, setTesting] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [selectedRosterSheet, setSelectedRosterSheet] = useState<string>(
    config.sheetNames[0] ?? '',
  );

  const ready = isSheetsReady(config);

  const updateField = (patch: Partial<SheetsConfig>) => {
    const next = { ...config, ...patch };
    saveSheetsConfig(next);
    onConfigChange(next);
  };

  const handleTest = async () => {
    setTesting(true);
    try {
      const res = await sheetsSync.ping(config);
      const next: SheetsConfig = {
        ...config,
        connected: true,
        spreadsheetTitle: res.spreadsheetTitle,
        sheetNames: res.sheetNames,
      };
      saveSheetsConfig(next);
      onConfigChange(next);
      if (res.sheetNames.length > 0 && !res.sheetNames.includes(selectedRosterSheet)) {
        setSelectedRosterSheet(res.sheetNames[0]);
      }
      toast.success(`'${res.spreadsheetTitle}' 연결 완료 (시트 ${res.sheetNames.length}개)`);
    } catch (err) {
      updateField({ connected: false });
      toast.error((err as Error).message);
    } finally {
      setTesting(false);
    }
  };

  const handlePull = async () => {
    setPulling(true);
    try {
      const targetSheet = selectedRosterSheet || config.sheetNames[0] || '';
      const [rosterRes, syncRes] = await Promise.all([
        targetSheet ? sheetsSync.readRoster(config, targetSheet, 'dues') : Promise.resolve(null),
        sheetsSync.pullWorkState(config),
      ]);

      const nextState = await api.importFromSheet({
        members: rosterRes?.members,
        workState: syncRes.hasSyncData ? syncRes.workState : null,
      });
      onAppStateChange(nextState);

      if (syncRes.hasSyncData && syncRes.updatedAt) {
        updateField({ lastSyncedAt: syncRes.updatedAt });
      }

      const parts: string[] = [];
      if (rosterRes?.members?.length) {
        parts.push(`명단 ${rosterRes.members.length}명('${rosterRes.sheetName}')`);
      }
      if (syncRes.hasSyncData) {
        parts.push('공유 작업상태');
      }
      if (parts.length > 0) {
        toast.success(`구글 시트에서 ${parts.join(' · ')} 불러오기 완료`);
      } else {
        toast.info('시트 연결은 정상이나 불러올 명단·동기화 기록이 아직 없습니다.');
      }
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setPulling(false);
    }
  };

  const handleDisconnect = () => {
    clearSheetsConfig();
    onConfigChange(defaultSheetsConfig());
    toast.info('구글 시트 연동을 해제했습니다. (로컬 전용 모드)');
  };

  const handleCopyAutoConnectLink = async () => {
    if (!config.webAppUrl.trim()) return;
    const link = buildAutoConnectLink(config.webAppUrl);
    try {
      await navigator.clipboard.writeText(link);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
      toast.success('회계 전용 원클릭 접속 링크를 복사했습니다.', {
        description: '비공개 인수인계서에 붙여넣어 공유하세요.',
      });
    } catch {
      toast.error('클립보드 복사에 실패했습니다. 브라우저 권한을 확인해 주세요.');
    }
  };

  return (
    <VStack
      gap={2}
      padding={2}
      style={{
        marginInline: 8,
        borderRadius: 10,
        border: '1px solid var(--color-border)',
        background: 'var(--color-background-surface)',
      }}
    >
      <Collapsible
        defaultIsOpen={false}
        trigger={
          <HStack gap={1.5} align="center" justify="between" width="100%">
            <HStack gap={1.5} align="center">
              <Cloud size={14} />
              <Text type="label" weight="semibold">
                구글 시트 연동
              </Text>
            </HStack>
            <StatusDot
              variant={ready ? 'success' : 'neutral'}
              label={ready ? '연결됨' : '미연결'}
            />
          </HStack>
        }
      >
        <VStack gap={2} paddingBlockStart={2}>
          {ready && (
            <Card padding={2} variant="muted">
              <VStack gap={0.5}>
                <Text type="label" weight="semibold" maxLines={1}>
                  {config.spreadsheetTitle || '연결된 스프레드시트'}
                </Text>
                {config.lastSyncedAt && (
                  <Text type="supporting" color="secondary" hasTabularNumbers>
                    최근 반영: {config.lastSyncedAt.slice(5, 16)}
                  </Text>
                )}
              </VStack>
            </Card>
          )}

          <TextInput
            label="구글 시트 연동 링크"
            placeholder="https://script.google.com/macros/s/.../exec"
            value={config.webAppUrl}
            onChange={(v) => updateField({ webAppUrl: v, connected: false })}
            size="sm"
          />

          <HStack gap={1.5}>
            <Button
              label={ready ? '재연결' : '연결하기'}
              variant={ready ? 'secondary' : 'primary'}
              size="sm"
              width={ready ? '60%' : '100%'}
              icon={<Link2 size={13} />}
              isLoading={testing}
              onClick={handleTest}
            />
            {ready && (
              <Button
                label="해제"
                variant="ghost"
                size="sm"
                width="40%"
                icon={<Unlink size={13} />}
                onClick={handleDisconnect}
              />
            )}
          </HStack>

          {ready && (
            <VStack gap={1.5} paddingBlockStart={1}>
              {config.sheetNames.length > 0 && (
                <Selector
                  label="명단 불러올 시트"
                  size="sm"
                  value={selectedRosterSheet || config.sheetNames[0]}
                  options={config.sheetNames.map((n) => ({ value: n, label: n }))}
                  onChange={(v) => v && setSelectedRosterSheet(v)}
                />
              )}
              <Button
                label="시트에서 명단·작업상태 불러오기"
                variant="secondary"
                size="sm"
                width="100%"
                icon={<CloudDownload size={14} />}
                isLoading={pulling}
                onClick={handlePull}
              />
              <Button
                label={copiedLink ? '원클릭 링크 복사됨 ✓' : '회계 전용 원클릭 링크 복사'}
                variant="ghost"
                size="sm"
                width="100%"
                icon={copiedLink ? <Check size={13} /> : <Copy size={13} />}
                onClick={handleCopyAutoConnectLink}
                tooltip="이 링크를 클릭하면 별도 설정 없이 구글 시트가 자동 연결됩니다. 비공개 인수인계서에만 보관하세요."
              />
            </VStack>
          )}
        </VStack>
      </Collapsible>
    </VStack>
  );
}

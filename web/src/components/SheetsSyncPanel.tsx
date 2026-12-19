import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { HStack } from '@astryxdesign/core/HStack';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VStack } from '@astryxdesign/core/VStack';
import { Cloud, CloudDownload, Link2, Unlink } from 'lucide-react';
import { api } from '../api';
import {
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
      const syncRes = await sheetsSync.pullWorkState(config);
      if (syncRes.hasSyncData && syncRes.workState) {
        const nextState = await api.importFromSheet({
          workState: syncRes.workState,
        });
        onAppStateChange(nextState);
        if (syncRes.updatedAt) {
          updateField({ lastSyncedAt: syncRes.updatedAt });
        }
        toast.success('구글 시트에서 최신 공유 작업상태를 불러왔습니다.');
      } else {
        toast.info('시트 연결은 정상이나 불러올 공유 작업 기록이 아직 없습니다.');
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
            <Button
              label="공유 작업상태 지금 불러오기"
              variant="secondary"
              size="sm"
              width="100%"
              icon={<CloudDownload size={14} />}
              isLoading={pulling}
              onClick={handlePull}
            />
          )}
        </VStack>
      </Collapsible>
    </VStack>
  );
}

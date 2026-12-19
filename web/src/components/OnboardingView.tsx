import { useState, type DragEvent } from 'react';
import { motion } from 'motion/react';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Grid } from '@astryxdesign/core/Grid';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import { ExternalLink, ShieldCheck, Sparkles, Upload } from 'lucide-react';
import skkuoEmblem from '../assets/skkuo_emblem.png';

const WOORI_BIZ_URL = 'https://nbi.wooribank.com/nbi/Dream?withyou=BILGN0008';

interface OnboardingViewProps {
  sampleAvailable: boolean;
  onUseSample: () => void;
  onTriggerBankUpload: () => void;
  onDropBankFile?: (file: File) => void;
}

const STEPS = [
  {
    token: '01',
    title: '거래내역 불러오기',
    desc: '우리WON기업에서 내려받은 거래내역 엑셀(.xlsx/.xls/.csv)을 올리면 비표준 스타일 XML 오류까지 자동 보정해 파싱합니다.',
  },
  {
    token: '02',
    title: '회비·뮤직캠프 정산 대조',
    desc: '연주회비 차수별 정산과 뮤직캠프 개인별 차등 정산을 지원하며, 입금 집중 기간과 분할·할증 입금을 자동 탐지합니다.',
  },
  {
    token: '03',
    title: '예외 확인 후 엑셀 저장',
    desc: '합산 입금이나 메모 충돌만 우선순위 검토함으로 분리해 확인하고, SUM·COUNTIF 수식이 살아있는 결산 엑셀을 내려받습니다.',
  },
];

export function OnboardingView({
  sampleAvailable,
  onUseSample,
  onTriggerBankUpload,
  onDropBankFile,
}: OnboardingViewProps) {
  const [dragging, setDragging] = useState(false);

  const handleDragOver = (e: DragEvent) => {
    e.preventDefault();
    if (!dragging) setDragging(true);
  };

  const handleDragLeave = (e: DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDragging(false);
  };

  const handleDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file && onDropBankFile) {
      onDropBankFile(file);
    }
  };

  return (
    <VStack gap={5} width="100%" maxWidth={980} style={{ marginInline: 'auto' }} paddingBlock={4}>
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.28, ease: 'easeOut' }}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <Card
          padding={6}
          elevation="low"
          style={{
            position: 'relative',
            overflow: 'hidden',
            outline: dragging ? '2px dashed var(--color-icon-accent)' : '2px dashed transparent',
            outlineOffset: '-6px',
            transition: 'outline-color 160ms ease, transform 160ms ease',
            transform: dragging ? 'scale(1.005)' : 'scale(1)',
          }}
        >
          <img
            src={skkuoEmblem}
            alt=""
            aria-hidden="true"
            style={{
              position: 'absolute',
              right: '-28px',
              bottom: '-36px',
              width: '220px',
              height: '220px',
              opacity: 0.06,
              pointerEvents: 'none',
              userSelect: 'none',
            }}
          />
          <VStack gap={4} align="center" style={{ position: 'relative' }}>
            <VStack gap={2} align="center">
              <motion.img
                src={skkuoEmblem}
                alt="SKKUO 공식 심볼"
                width={60}
                height={60}
                style={{ display: 'block', objectFit: 'contain' }}
                whileHover={{ scale: 1.06, rotate: -2 }}
                transition={{ type: 'spring', stiffness: 360, damping: 20 }}
              />
              <VStack gap={0.5} align="center">
                <Text
                  weight="bold"
                  style={{
                    fontFamily: '"Cormorant Garamond", Georgia, serif',
                    fontSize: '1.75rem',
                    letterSpacing: '0.14em',
                    lineHeight: 1.1,
                  }}
                >
                  SKKUO
                </Text>
                <Text
                  type="supporting"
                  color="secondary"
                  style={{
                    fontFamily: '"Cormorant Garamond", Georgia, serif',
                    fontSize: '0.95rem',
                    letterSpacing: '0.04em',
                  }}
                >
                  Sungkyunkwan University Orchestra · Official Ledger
                </Text>
              </VStack>
            </VStack>

            <VStack gap={1.5} align="center" maxWidth={580} style={{ textAlign: 'center' }}>
              <Heading
                level={2}
                style={{ fontSize: '1.5rem', fontWeight: 800, letterSpacing: '-0.025em', lineHeight: 1.25 }}
              >
                {dragging ? '여기에 놓으면 바로 불러옵니다' : '거래내역 엑셀을 올려 정산을 시작하세요'}
              </Heading>
              <Text type="supporting" color="secondary">
                업로드한 파일은 외부 서버로 전송되지 않고 내 PC 메모리와 로컬 캐시에서만 처리됩니다. 파일을 이 카드에 끌어다 놓거나 익명 샘플로 바로 체험해 보세요.
              </Text>
            </VStack>

            <HStack gap={2} wrap="wrap" justify="center">
              <Button
                label="우리은행 거래내역 업로드"
                variant="primary"
                icon={<Upload size={16} />}
                onClick={onTriggerBankUpload}
              />
              {sampleAvailable && (
                <Button
                  label="익명 샘플 데이터로 바로 체험"
                  variant="secondary"
                  icon={<Sparkles size={16} />}
                  onClick={onUseSample}
                />
              )}
              <Button
                label="우리은행 기업뱅킹 열기"
                variant="ghost"
                icon={<ExternalLink size={15} />}
                onClick={() => window.open(WOORI_BIZ_URL, '_blank', 'noopener,noreferrer')}
              />
            </HStack>
          </VStack>
        </Card>
      </motion.div>

      <Grid columns={{ minWidth: 190, max: 3 }} gap={5}>
        {STEPS.map((step, i) => (
          <motion.div
            key={step.token}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22, delay: 0.05 + i * 0.05, ease: 'easeOut' }}
          >
            <VStack gap={1.5} paddingInline={2}>
              <Text
                weight="bold"
                hasTabularNumbers
                style={{
                  fontSize: '1.5rem',
                  fontWeight: 800,
                  lineHeight: 1,
                  letterSpacing: '-0.03em',
                  color: 'var(--color-accent)',
                }}
              >
                {step.token}
              </Text>
              <Heading level={3} style={{ letterSpacing: '-0.015em' }}>{step.title}</Heading>
              <Text type="supporting" color="secondary" style={{ lineHeight: 1.55 }}>
                {step.desc}
              </Text>
            </VStack>
          </motion.div>
        ))}
      </Grid>

      <HStack gap={2} align="center" justify="center">
        <ShieldCheck size={15} />
        <Text type="supporting" color="secondary">
          100% 로컬 처리 · 모든 단원 실명 및 계좌 거래내역은 외부 네트워크로 전송되지 않습니다.
        </Text>
      </HStack>
    </VStack>
  );
}

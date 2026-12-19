import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import skkuoEmblem from '../assets/skkuo_emblem.png';

interface InteractiveEmblemProps {
  size?: number;
}

interface RippleWave {
  id: number;
  strong: boolean;
}

export function InteractiveEmblem({ size = 36 }: InteractiveEmblemProps) {
  const [vibCount, setVibCount] = useState(0);
  const [ripples, setRipples] = useState<RippleWave[]>([]);
  const [showClef, setShowClef] = useState(false);

  const streakRef = useRef(0);
  const streakTimerRef = useRef<number | null>(null);
  const flipTimerRef = useRef<number | null>(null);
  const rippleIdRef = useRef(0);

  useEffect(() => {
    return () => {
      if (streakTimerRef.current !== null) window.clearTimeout(streakTimerRef.current);
      if (flipTimerRef.current !== null) window.clearTimeout(flipTimerRef.current);
    };
  }, []);

  const handleClick = () => {
    setVibCount((c) => c + 1);

    // 2.2초 이내 연속 클릭 카운트
    if (streakTimerRef.current !== null) window.clearTimeout(streakTimerRef.current);
    streakRef.current += 1;
    const isFifth = streakRef.current >= 5;
    if (isFifth) {
      streakRef.current = 0;
      setShowClef(true);
      if (flipTimerRef.current !== null) window.clearTimeout(flipTimerRef.current);
      flipTimerRef.current = window.setTimeout(() => {
        setShowClef(false);
      }, 1750);
    } else {
      streakTimerRef.current = window.setTimeout(() => {
        streakRef.current = 0;
      }, 2200);
    }

    // 동심원 파동(ripple) 생성
    const id = ++rippleIdRef.current;
    setRipples((prev) => [...prev.slice(-4), { id, strong: isFifth }]);
    window.setTimeout(() => {
      setRipples((prev) => prev.filter((r) => r.id !== id));
    }, 780);
  };

  return (
    <motion.button
      type="button"
      onClick={handleClick}
      aria-label="SKKUO 공식 심볼"
      whileHover={{ scale: 1.05 }}
      whileTap={{ scale: 0.9 }}
      style={{
        position: 'relative',
        width: size,
        height: size,
        padding: 0,
        border: 'none',
        background: 'transparent',
        cursor: 'pointer',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        perspective: 320,
        WebkitTapHighlightColor: 'transparent',
      }}
    >
      {/* SKKUO 틸/라임 현 울림 리플 */}
      <AnimatePresence>
        {ripples.map((r) => (
          <motion.span
            key={r.id}
            initial={{ scale: 0.85, opacity: r.strong ? 0.78 : 0.55 }}
            animate={{ scale: r.strong ? 2.15 : 1.72, opacity: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: r.strong ? 0.72 : 0.56, ease: 'easeOut' }}
            style={{
              position: 'absolute',
              inset: 0,
              borderRadius: '9999px',
              border: r.strong ? '2px solid #D7DF23' : '1.5px solid #00A79D',
              boxShadow: r.strong ? '0 0 10px rgba(0, 167, 157, 0.35)' : undefined,
              pointerEvents: 'none',
            }}
          />
        ))}
      </AnimatePresence>

      {/* 비브라토 + 3D 플립 컨테이너 */}
      <motion.span
        key={vibCount}
        initial={false}
        animate={
          vibCount > 0 && !showClef
            ? {
                x: [0, -2.2, 2.2, -1.4, 1.4, -0.6, 0],
                rotate: [0, -4.5, 4.5, -2.5, 2.5, -1, 0],
              }
            : { x: 0, rotate: 0 }
        }
        transition={{ duration: 0.42, ease: 'easeInOut' }}
        style={{
          width: size,
          height: size,
          position: 'relative',
          display: 'block',
          transformStyle: 'preserve-3d',
        }}
      >
        <motion.span
          animate={{ rotateY: showClef ? 180 : 0 }}
          transition={{ type: 'spring', stiffness: 260, damping: 20 }}
          style={{
            width: size,
            height: size,
            position: 'relative',
            display: 'block',
            transformStyle: 'preserve-3d',
          }}
        >
          {/* 앞면: SKKUO 공식 심볼 */}
          <img
            src={skkuoEmblem}
            alt="SKKUO 공식 심볼"
            width={size}
            height={size}
            draggable={false}
            style={{
              position: 'absolute',
              inset: 0,
              width: size,
              height: size,
              display: 'block',
              objectFit: 'contain',
              backfaceVisibility: 'hidden',
              WebkitBackfaceVisibility: 'hidden',
              userSelect: 'none',
            }}
          />
          {/* 뒷면: 첼로 낮은음자리표 (5연타 이스터에그) */}
          <span
            aria-hidden={!showClef}
            style={{
              position: 'absolute',
              inset: 0,
              borderRadius: '9999px',
              background: 'linear-gradient(135deg, #00A79D 0%, #007A73 100%)',
              border: '1.5px solid #D7DF23',
              color: '#FFFFFF',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontFamily: '"Cormorant Garamond", "Noto Serif KR", Georgia, serif',
              fontSize: Math.round(size * 0.62),
              lineHeight: 1,
              transform: 'rotateY(180deg)',
              backfaceVisibility: 'hidden',
              WebkitBackfaceVisibility: 'hidden',
              userSelect: 'none',
            }}
          >
            𝄢
          </span>
        </motion.span>
      </motion.span>
    </motion.button>
  );
}
